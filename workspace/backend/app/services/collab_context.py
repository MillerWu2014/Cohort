# -*- coding: utf-8 -*-
"""Deterministic 4-Layer Context Pack builder for Collab V2 (M1).

Standard 3 assembly order:
  [L1] Project Truth (active goals, constraints, confirmed decisions, glossary, style)
  [L2] Work Item Spec & Acceptance Criteria (boundaries + DoD)
  [L3] Bound Input Artifacts & Locked Draft Version (with line numbers for review)
  [L4] Scoped Delta (prior blocking issues, human feedback, or Gate 2 resolution)
"""

from __future__ import annotations

import json
import logging
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    CollabPlan,
    CollabReview,
    CollabRun,
    CollabWorkItem,
    FileRecord,
    ProjectTruthEntry,
    Workspace,
    WorkspaceMember,
)
from app.storage import get_file_store

logger = logging.getLogger(__name__)

MAX_INPUT_FILE_CHARS = 12_000
MAX_DRAFT_CHARS = 40_000


def _read_text_file(db: Session, file_id: str, max_chars: int) -> Tuple[Optional[str], Optional[str]]:
    rec = db.execute(select(FileRecord).where(FileRecord.id == file_id)).scalar_one_or_none()
    if not rec:
        return None, None
    try:
        raw = get_file_store().read(rec.storage_key)
        text = raw.decode("utf-8", errors="replace")
        if len(text) > max_chars:
            text = text[:max_chars] + "\n...[truncated]..."
        return rec.filename, text
    except Exception as exc:
        logger.warning("collab_context: could not read file %s: %s", file_id, exc)
        return rec.filename, None


def _number_lines(text: str) -> str:
    return "\n".join(f"L{idx}: {line}" for idx, line in enumerate(text.splitlines(), start=1))


def _format_truth_layer(entries: List[ProjectTruthEntry], truth_version: int) -> str:
    if not entries:
        return f"## [L1] 项目真相（Project Truth · v{truth_version}）\n（暂无已确认条目）"
    lines = [f"## [L1] 项目真相（Project Truth · v{truth_version}，所有工作必须严格遵守）"]
    for entry in entries:
        lines.append(f"- [{entry.kind}] **{entry.title}** (`{entry.id}`): {entry.content}")
    return "\n".join(lines)


def _format_criteria(criteria: List[Dict[str, Any]]) -> str:
    if not criteria:
        return "（无显式验收标准）"
    lines = []
    for c in criteria:
        req = "必选" if c.get("required", True) else "可选"
        lines.append(f"- [{c.get('id')}] ({req}) {c.get('text')}")
    return "\n".join(lines)


def build_format_repair_prompt(
    run_kind: str,
    parse_error: str,
) -> str:
    if run_kind == "plan":
        tag = "collab-plan"
        example = '{"work_items":[{"title":"...","objective":"...","acceptance_criteria":[{"id":"ac_1","text":"...","required":true}]}]}'
    elif run_kind == "review":
        tag = "collab-verdict"
        example = '{"verdict":"PASS","criteria_results":[{"criterion_id":"ac_1","status":"pass","evidence_ref":"v1#L1-L10","note":"..."}],"blocking_issues":[],"non_blocking_suggestions":[],"conflict_points":[]}'
    else:
        tag = "collab-result"
        example = '{"summary":"...","assumptions":[],"truth_candidates":[],"permission_request":null}'

    return (
        "【格式纠偏 · Format Repair】\n"
        f"你上一条回复的结构化结果未能通过校验：{parse_error}\n"
        f"请不要重写完整正文，仅补发合法的 ```json:{tag} 栅栏块（严格合法 JSON）：\n\n"
        f"```json:{tag}\n{example}\n```"
    )


def build_context_pack(
    db: Session,
    workspace: Workspace,
    plan: CollabPlan,
    work_item: Optional[CollabWorkItem],
    run: CollabRun,
) -> Tuple[str, Dict[str, Any]]:
    """Assemble the deterministic 4-layer Context Pack prompt & audit metadata."""
    ws_id = str(workspace.id)
    truths = db.execute(
        select(ProjectTruthEntry)
        .where(
            ProjectTruthEntry.workspace_id == ws_id,
            ProjectTruthEntry.status == "active",
        )
        .order_by(ProjectTruthEntry.created_at.asc())
    ).scalars().all()
    truth_ver = max((t.version for t in truths), default=0)

    sections: List[str] = [
        f"# AgentTeams Collab V2 任务派发（{run.run_kind.upper()}）",
        f"计划：{plan.title} (`{plan.id}`)\n总目标：{plan.goal_text}",
        "【协作硬规则】不要通过正文 `@某成员` 尝试唤醒其他 Agent；所有流转由编排器按下方结构化输出协议处理。关键论断须区分「已引用来源 / 推演 / 待核实假设」。",
        _format_truth_layer(truths, truth_ver),
    ]

    meta: Dict[str, Any] = {
        "truth_version": truth_ver,
        "truth_count": len(truths),
        "run_kind": run.run_kind,
        "input_refs": [],
    }

    # ── PLANNER DECOMPOSITION ────────────────────────────────────────────
    if run.run_kind == "plan":
        members = db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.workspace_id == ws_id,
                WorkspaceMember.status != "removed",
            )
        ).scalars().all()
        roster_lines = [
            f"- `{m.agent_name}` ({m.display_name or m.agent_name}, type={m.agent_type or 'local'}, status={m.status})"
            for m in members
        ]
        sections.append("## [L2] 可用项目成员\n" + ("\n".join(roster_lines) or "（无可用成员）"))
        sections.append(
            "## 输出协议\n"
            "请将总目标拆解为清晰的工作项与可核查的验收标准（M1 优先 1–3 个聚焦工作项，执行者与复核者应尽量为不同成员）。\n"
            "在回复末尾输出严格合法的 JSON 块：\n"
            "```json:collab-plan\n"
            "{\n"
            '  "work_items": [\n'
            "    {\n"
            '      "title": "工作项标题",\n'
            '      "objective": "交付内容、范围与禁止事项",\n'
            '      "executor_agent": "成员 agent_name",\n'
            '      "reviewer_agent": "独立复核 agent_name 或 null",\n'
            '      "acceptance_criteria": [\n'
            '        {"id": "ac_1", "text": "可核查的验收条件", "required": true}\n'
            "      ]\n"
            "    }\n"
            "  ]\n"
            "}\n"
            "```"
        )
        return "\n\n".join(sections), meta

    assert work_item is not None, "work_item is required for execute/review/revise runs"

    # ── [L2] WORK ITEM CONTRACT ──────────────────────────────────────────
    sections.append(
        "\n".join(
            [
                f"## [L2] 当前工作项契约（`{work_item.id}`）",
                f"- 标题：{work_item.title}",
                f"- 交付要求：{work_item.objective}",
                f"- 当前角色：{run.run_kind}（返工进度 {work_item.rework_count}/{work_item.rework_limit}）",
                "- 验收标准：",
                _format_criteria(list(work_item.acceptance_criteria or [])),
            ]
        )
    )

    # ── [L3] BOUND INPUTS & DRAFT ────────────────────────────────────────
    l3_lines: List[str] = ["## [L3] 绑定输入资料与锁定版本"]
    for fid in (work_item.input_file_ids or []):
        fname, ftext = _read_text_file(db, fid, MAX_INPUT_FILE_CHARS)
        meta["input_refs"].append({"file_id": fid, "filename": fname})
        if ftext is not None:
            l3_lines.append(f"### 附件：{fname or fid} (`{fid}`)\n{ftext}")
        else:
            l3_lines.append(f"- 附件 `{fid}`（{fname or 'unknown'}，非纯文本或无法读取）")
    for rel_path in (work_item.input_paths or []):
        meta["input_refs"].append({"path": rel_path})
        l3_lines.append(f"- 本地只读参考路径（L0）：`{rel_path}`")

    if run.run_kind in ("review", "revise") and work_item.latest_draft_file_id:
        draft_name, draft_text = _read_text_file(db, work_item.latest_draft_file_id, MAX_DRAFT_CHARS)
        meta["draft_file_id"] = work_item.latest_draft_file_id
        meta["draft_version"] = work_item.latest_draft_version
        if draft_text is not None:
            formatted = _number_lines(draft_text) if run.run_kind == "review" else draft_text
            l3_lines.append(
                f"### 当前待处理草稿 v{work_item.latest_draft_version} (`{draft_name or work_item.latest_draft_file_id}`)\n"
                f"{formatted}"
            )
    if len(l3_lines) == 1:
        l3_lines.append("（无额外绑定输入）")
    sections.append("\n\n".join(l3_lines))

    # ── [L4] SCOPED DELTA ────────────────────────────────────────────────
    l4_lines: List[str] = []
    handoff = run.handoff_payload or {}
    if run.run_kind == "revise":
        if work_item.latest_verdict_id:
            rev = db.execute(
                select(CollabReview).where(CollabReview.id == work_item.latest_verdict_id)
            ).scalar_one_or_none()
            if rev and rev.blocking_issues:
                l4_lines.append("### 上一轮复核阻断项（必须逐条修复）")
                for iss in rev.blocking_issues:
                    loc = f" [{iss.get('location')}]" if iss.get("location") else ""
                    l4_lines.append(f"- ({iss.get('issue_id')}){loc} {iss.get('action_required')}")
        if handoff.get("human_feedback"):
            l4_lines.append(f"### 人类修订意见\n{handoff['human_feedback']}")
        if handoff.get("escalation_resolution"):
            l4_lines.append(
                "### 人类分歧/越权裁决（必须严格遵循）\n"
                + json.dumps(handoff["escalation_resolution"], ensure_ascii=False)
            )
    elif run.run_kind == "execute" and handoff.get("escalation_resolution"):
        l4_lines.append(
            "### 人类裁决（继续执行依据）\n"
            + json.dumps(handoff["escalation_resolution"], ensure_ascii=False)
        )
    if l4_lines:
        sections.append("## [L4] 本轮增量指示\n" + "\n".join(l4_lines))

    # ── OUTPUT PROTOCOL ──────────────────────────────────────────────────
    if run.run_kind in ("execute", "revise"):
        sections.append(
            "## 输出协议\n"
            "请直接输出完整的交付草稿（Markdown 正文），并在末尾附加严格合法的 `json:collab-result` 块。\n"
            "若发现需要访问授权范围之外的文件或执行外部/不可逆动作，请把 `permission_request` 填为 `{ \"action\": \"...\", \"reason\": \"...\", \"resource\": \"...\" }` 以暂停等待人类审批。\n"
            "```json:collab-result\n"
            "{\n"
            '  "summary": "一句话概括本版产出/修改",\n'
            '  "assumptions": ["尚未核实的假设列表"],\n'
            '  "truth_candidates": [{"kind": "decision", "title": "候选结论", "content": "..."}],\n'
            '  "permission_request": null\n'
            "}\n"
            "```"
        )
    elif run.run_kind == "review":
        sections.append(
            "## 独立复核输出协议\n"
            "你处于只读复核角色（L0）。请逐条对照 [L2] 验收标准与 [L1] 项目真相，核查 [L3] 草稿的事实依据、逻辑自洽与完整性。\n"
            "- 仅当所有必选验收条通过且无阻断性缺陷时输出 `PASS`（非阻断的文风建议放入 `non_blocking_suggestions`，不要因此打回）；\n"
            "- 存在明确缺失、无依据断言或逻辑硬伤时输出 `NEEDS_REVISION` 并在 `blocking_issues` 写清行号与修改动作；\n"
            "- 发现核心立意冲突、需求二义性或无法自行裁决的路线分歧时输出 `ESCALATE_CONFLICT` 并填写 `conflict_points`。\n"
            "请在回复末尾输出严格合法的 JSON 块：\n"
            "```json:collab-verdict\n"
            "{\n"
            '  "verdict": "PASS | NEEDS_REVISION | ESCALATE_CONFLICT",\n'
            '  "criteria_results": [\n'
            '    {"criterion_id": "ac_1", "status": "pass|fail|unverified", "evidence_ref": "v1#L1-L20", "note": "..."}\n'
            "  ],\n"
            '  "blocking_issues": [\n'
            '    {"issue_id": "iss_01", "type": "missing_evidence", "location": "v1#L12", "action_required": "..."}\n'
            "  ],\n"
            '  "non_blocking_suggestions": [],\n'
            '  "conflict_points": []\n'
            "}\n"
            "```"
        )

    return "\n\n".join(sections), meta
