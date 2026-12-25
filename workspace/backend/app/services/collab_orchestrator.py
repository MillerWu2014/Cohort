# -*- coding: utf-8 -*-
"""Collab V2 Semi-Automatic Orchestration Engine (M1-B2).

Drives the deterministic M1 lifecycle without relying on free-chat @mentions:
  Plan Draft (Planner) -> Gate 1 (Human Approve)
  -> Execute (isolated draft v1)
  -> Auto Review (independent Reviewer -> structured ReviewVerdict)
  -> Auto Rework (up to rework_limit, default 1)
  -> Gate 2 Escalation (conflict / permission / rework_exceeded / agent_error)
  -> Gate 3 Ready for Acceptance (human verifies evidence & commits Truth)
"""

from __future__ import annotations

import json as _json
import logging
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import cache
from app.database import SessionLocal
from app.models import (
    Channel,
    ChannelBrief,
    ChannelMember,
    CollabEscalation,
    CollabPlan,
    CollabReview,
    CollabRun,
    CollabWorkItem,
    EventRecord,
    FileRecord,
    Workspace,
    WorkspaceMember,
)
from app.services.collab_context import build_context_pack, build_format_repair_prompt
from app.services.collab_parser import (
    parse_execution_output,
    parse_plan_output,
    parse_review_verdict,
)
from app.storage import get_file_store

logger = logging.getLogger(__name__)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _emit_collab_updated(
    db: Session,
    workspace: Workspace,
    channel_name: str,
    payload: Dict[str, Any],
) -> None:
    ev_id = str(uuid.uuid4())
    ts = int(time.time() * 1000)
    target = f"channel/{channel_name}"
    meta = {"target_agents": ["__no_response__"], "collab_update": True}
    db.add(
        EventRecord(
            id=ev_id,
            network_id=str(workspace.id),
            type="workspace.collab.updated",
            source="system:collab",
            target=target,
            payload=payload,
            metadata_=meta,
            timestamp=ts,
            visibility="channel",
        )
    )
    db.flush()
    try:
        cache.publish_event(
            f"ws:{workspace.id}:events",
            _json.dumps(
                {
                    "id": ev_id,
                    "type": "workspace.collab.updated",
                    "source": "system:collab",
                    "target": target,
                    "payload": payload,
                    "metadata": meta,
                    "timestamp": ts,
                },
                default=str,
                separators=(",", ":"),
            ).encode(),
        )
    except Exception:
        pass


def _sync_brief(
    db: Session,
    workspace: Workspace,
    plan: CollabPlan,
    next_step: str,
    owner: Optional[str] = None,
    latest_result: Optional[str] = None,
) -> None:
    row = db.execute(
        select(ChannelBrief).where(
            ChannelBrief.workspace_id == str(workspace.id),
            ChannelBrief.channel_name == plan.channel_name,
        )
    ).scalar_one_or_none()
    objective = f"[{plan.title}] {plan.goal_text}"[:4000]
    if row is None:
        row = ChannelBrief(
            workspace_id=str(workspace.id),
            channel_name=plan.channel_name,
            objective=objective,
            owner=owner or plan.owner_email,
            latest_result=latest_result[:4000] if latest_result else None,
            next_step=next_step[:4000],
            updated_by="system:collab",
            updated_at=_now(),
        )
        db.add(row)
    else:
        row.objective = objective
        if owner:
            row.owner = owner
        if latest_result is not None:
            row.latest_result = latest_result[:4000]
        row.next_step = next_step[:4000]
        row.updated_by = "system:collab"
        row.updated_at = _now()
    db.flush()


def _ensure_channel_member(db: Session, workspace_id: str, channel_name: str, agent_name: str) -> None:
    ch = db.execute(
        select(Channel).where(
            Channel.workspace_id == workspace_id,
            Channel.name == channel_name,
        )
    ).scalar_one_or_none()
    if ch is None:
        return
    exists = db.execute(
        select(ChannelMember).where(
            ChannelMember.channel_id == ch.id,
            ChannelMember.agent_name == agent_name,
        )
    ).scalar_one_or_none()
    if exists is None:
        db.add(ChannelMember(channel_id=ch.id, agent_name=agent_name))
        db.flush()


def _publish_dispatch_event(
    db: Session,
    workspace: Workspace,
    plan: CollabPlan,
    run: CollabRun,
    content: str,
    *,
    handoff_id: Optional[str] = None,
) -> str:
    ev_id = str(uuid.uuid4())
    ts = int(time.time() * 1000)
    target = f"channel/{plan.channel_name}"
    collab_meta: Dict[str, Any] = {
        "plan_id": plan.id,
        "run_id": run.id,
        "run_kind": run.run_kind,
        "suppress_mention_routing": True,
        "isolate_session_context": True,
        "hidden_in_main_stream": True,
    }
    if run.work_item_id:
        collab_meta["work_item_id"] = run.work_item_id
    if handoff_id:
        collab_meta["handoff_id"] = handoff_id

    payload = {
        "content": content,
        "message_type": "collab_dispatch",
        "sender_type": "system",
        "sender_name": "Collab Orchestrator",
    }
    metadata = {
        "target_agents": [run.agent_name],
        "collab": collab_meta,
    }
    _ensure_channel_member(db, str(workspace.id), plan.channel_name, run.agent_name)
    db.add(
        EventRecord(
            id=ev_id,
            network_id=str(workspace.id),
            type="workspace.message.posted",
            source="system:collab",
            target=target,
            payload=payload,
            metadata_=metadata,
            timestamp=ts,
            visibility="channel",
        )
    )
    db.flush()

    try:
        from app.routers.events import _invalidate_poll_cache
        _invalidate_poll_cache(str(workspace.id), "workspace.message.posted")
    except Exception:
        pass
    try:
        cache.publish_event(
            f"ws:{workspace.id}:events",
            _json.dumps(
                {
                    "id": ev_id,
                    "type": "workspace.message.posted",
                    "source": "system:collab",
                    "target": target,
                    "payload": payload,
                    "metadata": metadata,
                    "timestamp": ts,
                },
                default=str,
                separators=(",", ":"),
            ).encode(),
        )
        cache.publish_event(
            f"ws:{workspace.id}:agent:{run.agent_name}",
            _json.dumps({"kind": "message", "id": ev_id}, separators=(",", ":")).encode(),
        )
    except Exception:
        pass
    return ev_id


def dispatch_run(
    db: Session,
    workspace: Workspace,
    plan: CollabPlan,
    run: CollabRun,
    work_item: Optional[CollabWorkItem] = None,
) -> str:
    """Assemble the 4-layer Context Pack and dispatch a queued CollabRun to its agent."""
    if work_item is None and run.work_item_id:
        work_item = db.execute(
            select(CollabWorkItem).where(CollabWorkItem.id == run.work_item_id)
        ).scalar_one_or_none()

    prompt, pack_meta = build_context_pack(db, workspace, plan, work_item, run)
    handoff_id = (run.handoff_payload or {}).get("handoff_id")
    ev_id = _publish_dispatch_event(db, workspace, plan, run, prompt, handoff_id=handoff_id)

    merged_meta = dict(run.context_pack_meta or {})
    merged_meta.update(pack_meta)
    run.context_pack_meta = merged_meta
    run.trigger_event_id = ev_id
    run.status = "working"
    run.started_at = run.started_at or _now()
    db.flush()
    return ev_id


def _save_draft_artifact(
    db: Session,
    workspace: Workspace,
    plan: CollabPlan,
    wi: CollabWorkItem,
    run: CollabRun,
    markdown_body: str,
) -> tuple[FileRecord, int]:
    next_version = int(wi.latest_draft_version or 0) + 1
    file_id = str(uuid.uuid4())
    # LocalFileStore.save requires a bare basename (no directory separators);
    # FileRecord.filename retains the logical isolated draft path.
    bare_name = f"v{next_version}.md"
    logical_path = f"drafts/{plan.id}/{wi.id}/{bare_name}"
    raw_bytes = markdown_body.encode("utf-8")
    storage_key = get_file_store().save(str(workspace.id), file_id, bare_name, raw_bytes)

    rec = FileRecord(
        id=file_id,
        workspace_id=str(workspace.id),
        filename=logical_path,
        content_type="text/markdown; charset=utf-8",
        size=len(raw_bytes),
        storage_key=storage_key,
        uploaded_by=f"openagents:{run.agent_name}",
        channel_name=plan.channel_name,
        visibility="channel",
    )
    db.add(rec)
    db.flush()
    return rec, next_version


def _open_escalation(
    db: Session,
    workspace: Workspace,
    plan: CollabPlan,
    wi: Optional[CollabWorkItem],
    run: Optional[CollabRun],
    *,
    kind: str,
    title: str,
    summary: str,
    positions: Optional[List[Dict[str, Any]]] = None,
    options: Optional[List[Dict[str, Any]]] = None,
) -> CollabEscalation:
    esc = CollabEscalation(
        workspace_id=str(workspace.id),
        plan_id=plan.id,
        work_item_id=wi.id if wi else None,
        run_id=run.id if run else None,
        kind=kind,
        status="open",
        title=title[:200],
        summary=summary[:4000],
        positions=positions or [],
        options=options or [],
    )
    db.add(esc)
    if wi is not None:
        wi.status = "needs_human"
        wi.updated_at = _now()
    if plan.status != "draft":
        plan.status = "needs_human"
    plan.updated_at = _now()
    db.flush()
    _sync_brief(db, workspace, plan, f"Needs human decision: {title}", owner=plan.owner_email)
    _emit_collab_updated(
        db,
        workspace,
        plan.channel_name,
        {
            "plan_id": plan.id,
            "work_item_id": wi.id if wi else None,
            "escalation_id": esc.id,
            "kind": f"escalation_{kind}",
            "status": plan.status,
        },
    )
    return esc


def _maybe_dispatch_format_repair(
    db: Session,
    workspace: Workspace,
    plan: CollabPlan,
    wi: Optional[CollabWorkItem],
    run: CollabRun,
    parse_error: str,
    raw_content: str,
    *,
    pending_draft_body: Optional[str] = None,
) -> bool:
    """Issue at most ONE automatic format-repair nudge; return True if sent."""
    meta = dict(run.context_pack_meta or {})
    if meta.get("repair_attempted"):
        return False
    meta["repair_attempted"] = True
    meta["first_parse_error"] = parse_error
    if pending_draft_body:
        meta["pending_draft_body"] = pending_draft_body
    meta["raw_reply_preview"] = (raw_content or "")[:2000]
    run.context_pack_meta = meta
    repair_prompt = build_format_repair_prompt(run.run_kind, parse_error)
    ev_id = _publish_dispatch_event(db, workspace, plan, run, repair_prompt)
    run.trigger_event_id = ev_id
    run.status = "working"
    db.flush()
    return True


def _advance_plan_after_verified(
    db: Session,
    workspace: Workspace,
    plan: CollabPlan,
    completed_wi: CollabWorkItem,
) -> None:
    """Mark item verified and either start the next queued item or move plan to Gate 3."""
    completed_wi.status = "verified"
    completed_wi.updated_at = _now()

    items = db.execute(
        select(CollabWorkItem)
        .where(CollabWorkItem.plan_id == plan.id)
        .order_by(CollabWorkItem.position.asc())
    ).scalars().all()

    verified_ids = {i.id for i in items if i.status in ("verified", "accepted")}
    next_item = next(
        (
            i
            for i in items
            if i.status == "queued"
            and all(dep in verified_ids for dep in (i.depends_on or []))
        ),
        None,
    )
    if next_item is not None:
        next_item.status = "working"
        next_item.updated_at = _now()
        next_run = CollabRun(
            plan_id=plan.id,
            work_item_id=next_item.id,
            workspace_id=str(workspace.id),
            run_kind="execute",
            attempt=1,
            agent_name=next_item.executor_agent,
            status="queued",
            handoff_payload={
                "handoff_id": f"hof_{uuid.uuid4().hex}",
                "plan_id": plan.id,
                "work_item_id": next_item.id,
                "intent": "execute",
                "from_principal": f"openagents:{completed_wi.reviewer_agent or completed_wi.executor_agent}",
                "to_principal": next_item.executor_agent,
                "acceptance_criteria": list(next_item.acceptance_criteria or []),
                "rework_count": next_item.rework_count,
                "rework_limit": next_item.rework_limit,
            },
        )
        db.add(next_run)
        db.flush()
        dispatch_run(db, workspace, plan, next_run, next_item)
        _sync_brief(
            db,
            workspace,
            plan,
            f"Executing next item '{next_item.title}' via @{next_item.executor_agent}",
            owner=next_item.executor_agent,
            latest_result=f"Verified '{completed_wi.title}' v{completed_wi.latest_draft_version}",
        )
        _emit_collab_updated(
            db,
            workspace,
            plan.channel_name,
            {"plan_id": plan.id, "work_item_id": next_item.id, "kind": "work_item_started", "status": "running"},
        )
        return

    all_done = all(i.status in ("verified", "accepted", "cancelled") for i in items)
    if all_done:
        plan.status = "ready_for_acceptance"
        plan.updated_at = _now()
        _sync_brief(
            db,
            workspace,
            plan,
            "Ready for final human acceptance (Gate 3)",
            owner=plan.owner_email,
            latest_result=f"All work items verified (latest: '{completed_wi.title}' v{completed_wi.latest_draft_version})",
        )
        _emit_collab_updated(
            db,
            workspace,
            plan.channel_name,
            {"plan_id": plan.id, "work_item_id": completed_wi.id, "kind": "ready_for_acceptance", "status": "ready_for_acceptance"},
        )


def _handle_plan_reply(
    db: Session,
    workspace: Workspace,
    plan: CollabPlan,
    run: CollabRun,
    event_id: str,
    content: str,
) -> None:
    parsed = parse_plan_output(content)
    if not parsed.ok:
        if _maybe_dispatch_format_repair(db, workspace, plan, None, run, parsed.error or "Invalid plan format", content):
            return
        run.status = "failed"
        run.reply_event_id = event_id
        run.error_message = parsed.error
        run.finished_at = _now()
        _open_escalation(
            db,
            workspace,
            plan,
            None,
            run,
            kind="agent_error",
            title="规划 Agent 输出格式未能解析",
            summary=f"自动纠偏一次后仍无法解析计划草案：{parsed.error}\n\n原始回复片段：\n{content[:1000]}",
            options=[
                {"id": "opt_manual", "label": "改为手动填写工作项", "action": "custom_directive"},
            ],
        )
        return

    # Populate draft work items and STOP at Gate 1 (never auto-approve).
    members = db.execute(
        select(WorkspaceMember).where(
            WorkspaceMember.workspace_id == str(workspace.id),
            WorkspaceMember.status != "removed",
        )
    ).scalars().all()
    member_names = [m.agent_name for m in members]
    member_set = set(member_names)
    default_exec = plan.planner_agent if plan.planner_agent in member_set else (member_names[0] if member_names else "unknown")
    default_rev = next((n for n in member_names if n != default_exec), None)

    existing = db.execute(select(CollabWorkItem).where(CollabWorkItem.plan_id == plan.id)).scalars().all()
    for old in existing:
        db.delete(old)
    db.flush()

    for idx, item in enumerate(parsed.work_items):
        exec_agent = item.get("executor_agent") if item.get("executor_agent") in member_set else default_exec
        rev_agent = item.get("reviewer_agent") if item.get("reviewer_agent") in member_set else default_rev
        if rev_agent == exec_agent:
            rev_agent = next((n for n in member_names if n != exec_agent), None)
        db.add(
            CollabWorkItem(
                plan_id=plan.id,
                workspace_id=str(workspace.id),
                position=idx,
                title=item["title"],
                objective=item["objective"],
                role=item["role"] if item["role"] in ("execute", "synthesize") else "execute",
                executor_agent=exec_agent,
                reviewer_agent=rev_agent,
                owner_email=plan.owner_email,
                input_file_ids=item.get("input_file_ids") or [],
                input_paths=item.get("input_paths") or [],
                acceptance_criteria=item["acceptance_criteria"],
                status="draft",
                rework_limit=plan.rework_limit,
            )
        )

    run.status = "completed"
    run.reply_event_id = event_id
    run.summary = f"Generated {len(parsed.work_items)} draft work item(s)"
    run.finished_at = _now()
    plan.status = "draft"
    plan.updated_at = _now()
    _sync_brief(db, workspace, plan, "Awaiting Gate 1 human plan approval", owner=plan.owner_email)
    _emit_collab_updated(
        db,
        workspace,
        plan.channel_name,
        {"plan_id": plan.id, "kind": "plan_draft_ready", "status": "draft"},
    )


def _handle_execute_or_revise_reply(
    db: Session,
    workspace: Workspace,
    plan: CollabPlan,
    wi: CollabWorkItem,
    run: CollabRun,
    event_id: str,
    content: str,
) -> None:
    pending_body = (run.context_pack_meta or {}).get("pending_draft_body")
    parsed = parse_execution_output(content, fallback_body=pending_body)
    if not parsed.ok:
        if _maybe_dispatch_format_repair(
            db,
            workspace,
            plan,
            wi,
            run,
            parsed.error or "Invalid execution result",
            content,
            pending_draft_body=parsed.draft_markdown or None,
        ):
            return
        run.status = "failed"
        run.reply_event_id = event_id
        run.error_message = parsed.error
        run.finished_at = _now()
        _open_escalation(
            db,
            workspace,
            plan,
            wi,
            run,
            kind="agent_error",
            title=f"「{wi.title}」输出缺少结构化交付块",
            summary=f"自动格式纠偏失败：{parsed.error}\n\n原始正文片段：\n{content[:1000]}",
            options=[
                {"id": "opt_retry", "label": "要求执行者重新提交", "action": "custom_directive"},
            ],
        )
        return

    # Permission / L3 escalation check before publishing draft.
    if parsed.permission_request:
        req = parsed.permission_request
        run.status = "completed"
        run.reply_event_id = event_id
        run.summary = str(req.get("reason") or "Permission requested")[:1000]
        run.finished_at = _now()
        _open_escalation(
            db,
            workspace,
            plan,
            wi,
            run,
            kind="permission",
            title=f"越权/额外权限申请：{req.get('action') or '受限操作'}",
            summary=f"成员 `{run.agent_name}` 请求额外权限：{req.get('reason') or ''}\n目标资源：{req.get('resource') or '未指定'}",
            positions=[{"actor": run.agent_name, "stance": str(req.get("reason") or ""), "evidence_ref": str(req.get("resource") or "")}],
            options=[
                {"id": "opt_grant", "label": "批准本次范围授权并继续", "action": "grant_once"},
                {"id": "opt_deny", "label": "拒绝并在原边界内降级完成", "action": "deny_and_fallback"},
            ],
        )
        return

    # Persist isolated draft version & mark any older reviews stale.
    file_rec, version = _save_draft_artifact(db, workspace, plan, wi, run, parsed.draft_markdown)
    prior_reviews = db.execute(
        select(CollabReview).where(CollabReview.work_item_id == wi.id, CollabReview.is_stale == False)  # noqa: E712
    ).scalars().all()
    for rev in prior_reviews:
        rev.is_stale = True

    run.status = "completed"
    run.reply_event_id = event_id
    run.output_file_id = file_rec.id
    run.output_version = version
    run.summary = parsed.summary
    run.assumptions = parsed.assumptions
    run.truth_candidates = parsed.truth_candidates
    run.finished_at = _now()

    wi.latest_draft_version = version
    wi.latest_draft_file_id = file_rec.id
    wi.updated_at = _now()

    # Auto-handoff to independent reviewer, or advance immediately if single-agent mode.
    if wi.reviewer_agent and wi.reviewer_agent != wi.executor_agent:
        wi.status = "in_review"
        prior_review_runs = db.execute(
            select(func.count(CollabRun.id)).where(
                CollabRun.work_item_id == wi.id,
                CollabRun.run_kind == "review",
            )
        ).scalar_one()
        review_run = CollabRun(
            plan_id=plan.id,
            work_item_id=wi.id,
            workspace_id=str(workspace.id),
            run_kind="review",
            attempt=int(prior_review_runs or 0) + 1,
            agent_name=wi.reviewer_agent,
            status="queued",
            handoff_payload={
                "handoff_id": f"hof_{uuid.uuid4().hex}",
                "plan_id": plan.id,
                "work_item_id": wi.id,
                "intent": "review",
                "from_principal": f"openagents:{run.agent_name}",
                "to_principal": wi.reviewer_agent,
                "output_artifacts": [{"artifact_id": file_rec.id, "version": version}],
                "acceptance_criteria": list(wi.acceptance_criteria or []),
                "summary": parsed.summary,
                "assumptions": parsed.assumptions,
                "rework_count": wi.rework_count,
                "rework_limit": wi.rework_limit,
            },
        )
        db.add(review_run)
        db.flush()
        dispatch_run(db, workspace, plan, review_run, wi)
        _sync_brief(
            db,
            workspace,
            plan,
            f"Reviewing '{wi.title}' v{version} via @{wi.reviewer_agent}",
            owner=wi.reviewer_agent,
            latest_result=f"Draft v{version} submitted by @{run.agent_name}: {parsed.summary}",
        )
        _emit_collab_updated(
            db,
            workspace,
            plan.channel_name,
            {"plan_id": plan.id, "work_item_id": wi.id, "kind": "review_dispatched", "status": "in_review", "version": version},
        )
    else:
        _advance_plan_after_verified(db, workspace, plan, wi)


def _handle_review_reply(
    db: Session,
    workspace: Workspace,
    plan: CollabPlan,
    wi: CollabWorkItem,
    run: CollabRun,
    event_id: str,
    content: str,
) -> None:
    parsed = parse_review_verdict(content, acceptance_criteria=list(wi.acceptance_criteria or []))
    if not parsed.ok:
        if _maybe_dispatch_format_repair(db, workspace, plan, wi, run, parsed.error or "Invalid review verdict", content):
            return
        run.status = "failed"
        run.reply_event_id = event_id
        run.error_message = parsed.error
        run.finished_at = _now()
        _open_escalation(
            db,
            workspace,
            plan,
            wi,
            run,
            kind="agent_error",
            title=f"复核 Agent 未返回合法评审结论（{wi.title}）",
            summary=f"自动格式纠偏失败：{parsed.error}\n\n原始回复片段：\n{content[:1000]}",
            options=[
                {"id": "opt_recheck", "label": "重新发起复核", "action": "custom_directive"},
            ],
        )
        return

    review = CollabReview(
        plan_id=plan.id,
        work_item_id=wi.id,
        run_id=run.id,
        reviewed_file_id=wi.latest_draft_file_id or "",
        reviewed_version=int(wi.latest_draft_version or 1),
        reviewer_agent=run.agent_name,
        verdict=parsed.verdict,
        criteria_results=parsed.criteria_results,
        blocking_issues=parsed.blocking_issues,
        non_blocking_suggestions=parsed.non_blocking_suggestions,
        conflict_points=parsed.conflict_points,
        is_stale=False,
    )
    db.add(review)
    db.flush()

    run.status = "completed"
    run.reply_event_id = event_id
    run.summary = f"Verdict: {parsed.verdict} ({len(parsed.blocking_issues)} blocking issue(s))"
    run.finished_at = _now()

    wi.latest_verdict_id = review.id
    wi.updated_at = _now()

    if parsed.verdict == "ESCALATE_CONFLICT":
        positions = []
        for cp in parsed.conflict_points:
            positions.append({"actor": wi.executor_agent, "stance": f"[{cp['topic']}] {cp['executor_view']}", "evidence_ref": ", ".join(cp.get("evidence_refs") or [])})
            positions.append({"actor": run.agent_name, "stance": f"[{cp['topic']}] {cp['reviewer_view']}", "evidence_ref": ", ".join(cp.get("evidence_refs") or [])})
        _open_escalation(
            db,
            workspace,
            plan,
            wi,
            run,
            kind="conflict",
            title=f"方案分歧待裁决：{wi.title}",
            summary=f"复核者 `{run.agent_name}` 在审查 v{wi.latest_draft_version} 时发现需要人类拍板的路线/口径分歧。",
            positions=positions,
            options=[
                {"id": "opt_executor", "label": f"采纳执行者（{wi.executor_agent}）观点", "action": "adopt_option"},
                {"id": "opt_reviewer", "label": f"采纳复核者（{run.agent_name}）意见并修订", "action": "adopt_option"},
            ],
        )
        return

    if parsed.verdict == "PASS":
        _advance_plan_after_verified(db, workspace, plan, wi)
        return

    # NEEDS_REVISION -> bounded automatic rework OR Gate 2 rework_exceeded escalation.
    if int(wi.rework_count or 0) < int(wi.rework_limit or 0):
        wi.rework_count = int(wi.rework_count or 0) + 1
        wi.status = "revising"
        wi.updated_at = _now()
        prior_exec_runs = db.execute(
            select(func.count(CollabRun.id)).where(
                CollabRun.work_item_id == wi.id,
                CollabRun.run_kind.in_(["execute", "revise"]),
            )
        ).scalar_one()
        revise_run = CollabRun(
            plan_id=plan.id,
            work_item_id=wi.id,
            workspace_id=str(workspace.id),
            run_kind="revise",
            attempt=int(prior_exec_runs or 0) + 1,
            agent_name=wi.executor_agent,
            status="queued",
            handoff_payload={
                "handoff_id": f"hof_{uuid.uuid4().hex}",
                "plan_id": plan.id,
                "work_item_id": wi.id,
                "intent": "revise",
                "from_principal": f"openagents:{run.agent_name}",
                "to_principal": wi.executor_agent,
                "review_id": review.id,
                "blocking_issues": parsed.blocking_issues,
                "rework_count": wi.rework_count,
                "rework_limit": wi.rework_limit,
            },
        )
        db.add(revise_run)
        db.flush()
        dispatch_run(db, workspace, plan, revise_run, wi)
        _sync_brief(
            db,
            workspace,
            plan,
            f"Auto-revising '{wi.title}' ({wi.rework_count}/{wi.rework_limit}) via @{wi.executor_agent}",
            owner=wi.executor_agent,
            latest_result=f"Reviewer found {len(parsed.blocking_issues)} blocking issue(s) on v{wi.latest_draft_version}",
        )
        _emit_collab_updated(
            db,
            workspace,
            plan.channel_name,
            {"plan_id": plan.id, "work_item_id": wi.id, "kind": "auto_rework_dispatched", "status": "revising", "rework_count": wi.rework_count},
        )
        return

    # Rework budget exhausted -> escalate to Gate 2.
    issue_lines = "\n".join(
        f"- {iss.get('action_required')}" for iss in parsed.blocking_issues
    ) or "仍有未满足的必选验收条。"
    _open_escalation(
        db,
        workspace,
        plan,
        wi,
        run,
        kind="rework_exceeded",
        title=f"自动返工已达上限（{wi.rework_count}/{wi.rework_limit}）：{wi.title}",
        summary=f"v{wi.latest_draft_version} 复验仍未通过：\n{issue_lines}",
        positions=[{"actor": run.agent_name, "stance": issue_lines, "evidence_ref": f"v{wi.latest_draft_version}"}],
        options=[
            {"id": "opt_directive", "label": "补充指示后继续修订", "action": "custom_directive"},
            {"id": "opt_reassign", "label": "改派给其他成员", "action": "reassign"},
        ],
    )


def handle_collab_event(
    db: Session,
    workspace_id: str,
    event_snapshot: Dict[str, Any],
) -> bool:
    """Process one persisted workspace.message.posted event for active Collab runs.

    Returns True when the event matched and updated a CollabRun.
    """
    source = str(event_snapshot.get("source") or "")
    if not source.startswith("openagents:"):
        return False

    agent_name = source.removeprefix("openagents:")
    payload = event_snapshot.get("payload") or {}
    meta = event_snapshot.get("metadata") or {}
    collab_meta = meta.get("collab") if isinstance(meta.get("collab"), dict) else {}
    run_id = collab_meta.get("run_id")
    in_reply_to = meta.get("in_reply_to")

    run: Optional[CollabRun] = None
    if isinstance(run_id, str) and run_id:
        run = db.execute(
            select(CollabRun).where(
                CollabRun.id == run_id,
                CollabRun.workspace_id == workspace_id,
            )
        ).scalar_one_or_none()
    if run is None and isinstance(in_reply_to, str) and in_reply_to:
        run = db.execute(
            select(CollabRun).where(
                CollabRun.trigger_event_id == in_reply_to,
                CollabRun.workspace_id == workspace_id,
                CollabRun.agent_name == agent_name,
            )
        ).scalar_one_or_none()
    if run is None:
        return False

    workspace = db.execute(select(Workspace).where(Workspace.id == workspace_id)).scalar_one_or_none()
    plan = db.execute(select(CollabPlan).where(CollabPlan.id == run.plan_id)).scalar_one_or_none()
    if workspace is None or plan is None:
        return False

    # ── Structured Stop Notice from Connector ────────────────────────────
    if meta.get("stop_notice") is True:
        outcome = str(meta.get("stop_outcome") or "stopped").lower()
        if outcome == "failed":
            run.error_message = "Agent process failed to stop cleanly"
            _emit_collab_updated(
                db,
                workspace,
                plan.channel_name,
                {"plan_id": plan.id, "work_item_id": run.work_item_id, "run_id": run.id, "kind": "stop_failed", "status": run.status},
            )
        else:
            run.status = "cancelled"
            run.finished_at = _now()
            _emit_collab_updated(
                db,
                workspace,
                plan.channel_name,
                {"plan_id": plan.id, "work_item_id": run.work_item_id, "run_id": run.id, "kind": "run_stopped", "status": "cancelled"},
            )
        db.flush()
        return True

    # Ignore intermediate status/thinking/tool traces; only advance on final chat replies.
    msg_type = str(payload.get("message_type") or "chat")
    if msg_type != "chat":
        return False
    if run.status not in ("working", "queued"):
        return False

    wi = (
        db.execute(select(CollabWorkItem).where(CollabWorkItem.id == run.work_item_id)).scalar_one_or_none()
        if run.work_item_id
        else None
    )
    event_id = str(event_snapshot.get("id") or "")
    content = str(payload.get("content") or "")

    # Explicit execution failure reported by agent/cloud runtime.
    if meta.get("status_kind") == "failed":
        run.status = "failed"
        run.reply_event_id = event_id
        run.error_message = content[:1000] or "Agent execution failed"
        run.finished_at = _now()
        _open_escalation(
            db,
            workspace,
            plan,
            wi,
            run,
            kind="agent_error",
            title=f"成员 `{agent_name}` 执行失败",
            summary=content[:2000] or "执行端返回失败状态。",
            options=[
                {"id": "opt_retry", "label": "重试当前阶段", "action": "custom_directive"},
                {"id": "opt_reassign", "label": "改派给其他成员", "action": "reassign"},
            ],
        )
        return True

    if run.run_kind == "plan":
        _handle_plan_reply(db, workspace, plan, run, event_id, content)
    elif run.run_kind in ("execute", "revise") and wi is not None:
        _handle_execute_or_revise_reply(db, workspace, plan, wi, run, event_id, content)
    elif run.run_kind == "review" and wi is not None:
        _handle_review_reply(db, workspace, plan, wi, run, event_id, content)
    else:
        return False
    return True


def advance_collab_from_event(workspace_id: str, event_snapshot: Dict[str, Any]) -> None:
    """FastAPI BackgroundTasks entrypoint invoked after an event commits in events.py."""
    if not str(event_snapshot.get("source") or "").startswith("openagents:"):
        return
    meta = event_snapshot.get("metadata") or {}
    if not (isinstance(meta.get("collab"), dict) or meta.get("in_reply_to") or meta.get("stop_notice")):
        return
    db = SessionLocal()
    try:
        handled = handle_collab_event(db, workspace_id, event_snapshot)
        if handled:
            db.commit()
    except Exception:
        db.rollback()
        logger.exception("collab_orchestrator: failed advancing collab for event %s", event_snapshot.get("id"))
    finally:
        db.close()
