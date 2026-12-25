# -*- coding: utf-8 -*-
"""Structured output parser & validator for Collab V2 (M1).

Agents communicate using clean Markdown prose plus a trailing fenced JSON block:
  - ```json:collab-plan    (Planner decomposition)
  - ```json:collab-result  (Executor / Reviser deliverable metadata)
  - ```json:collab-verdict (Reviewer structured verdict)

All parsing is deterministic and fails closed with clear error messages so the
orchestrator can issue one automatic format-repair nudge before escalating to
Gate 2 (human intervention).
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple


VALID_VERDICTS = {"PASS", "NEEDS_REVISION", "ESCALATE_CONFLICT"}
VALID_CRITERION_STATUSES = {"pass", "fail", "unverified"}
VALID_TRUTH_KINDS = {"goal", "constraint", "decision", "glossary", "style_guide"}


def extract_fenced_json(
    content: str,
    tag: str,
) -> Tuple[str, Optional[Dict[str, Any]], Optional[str]]:
    """Extract the last ```json:<tag> ... ``` (or ```<tag> ... ```) block.

    Returns ``(clean_body, parsed_dict, error_message)``.
    ``clean_body`` has the matched fence stripped cleanly.
    """
    text = content or ""
    pattern = re.compile(
        rf"```(?:json:)?{re.escape(tag)}\s*\n(.*?)\n?```",
        re.IGNORECASE | re.DOTALL,
    )
    matches = list(pattern.finditer(text))
    if not matches:
        return text.strip(), None, f"Missing required ```json:{tag} fenced JSON block"

    match = matches[-1]
    raw_json = match.group(1).strip()
    clean_body = (text[: match.start()] + text[match.end() :]).strip()
    try:
        parsed = json.loads(raw_json)
    except json.JSONDecodeError as exc:
        return clean_body, None, f"Invalid JSON inside ```json:{tag} block: {exc.msg}"

    if not isinstance(parsed, dict):
        return clean_body, None, f"```json:{tag} block must decode to a JSON object"
    return clean_body, parsed, None


@dataclass
class ParsedPlanOutput:
    ok: bool
    work_items: List[Dict[str, Any]] = field(default_factory=list)
    error: Optional[str] = None


def parse_plan_output(content: str) -> ParsedPlanOutput:
    _, data, err = extract_fenced_json(content, "collab-plan")
    if err or data is None:
        return ParsedPlanOutput(ok=False, error=err or "Missing plan payload")

    raw_items = data.get("work_items")
    if not isinstance(raw_items, list) or not raw_items:
        return ParsedPlanOutput(ok=False, error="work_items must be a non-empty array")

    normalized: List[Dict[str, Any]] = []
    for idx, item in enumerate(raw_items):
        if not isinstance(item, dict):
            return ParsedPlanOutput(ok=False, error=f"work_items[{idx}] must be an object")
        title = str(item.get("title") or "").strip()
        objective = str(item.get("objective") or "").strip()
        if not title or not objective:
            return ParsedPlanOutput(
                ok=False,
                error=f"work_items[{idx}] requires non-empty title and objective",
            )
        raw_criteria = item.get("acceptance_criteria")
        if not isinstance(raw_criteria, list) or not raw_criteria:
            return ParsedPlanOutput(
                ok=False,
                error=f"work_items[{idx}] requires at least one acceptance criterion",
            )
        criteria: List[Dict[str, Any]] = []
        for c_idx, c in enumerate(raw_criteria, start=1):
            if isinstance(c, str) and c.strip():
                criteria.append({"id": f"ac_{c_idx}", "text": c.strip(), "required": True})
            elif isinstance(c, dict) and str(c.get("text") or "").strip():
                criteria.append(
                    {
                        "id": str(c.get("id") or f"ac_{c_idx}").strip(),
                        "text": str(c["text"]).strip(),
                        "required": bool(c.get("required", True)),
                    }
                )
        if not criteria:
            return ParsedPlanOutput(
                ok=False,
                error=f"work_items[{idx}] has no valid acceptance criteria",
            )
        normalized.append(
            {
                "title": title[:200],
                "objective": objective[:4000],
                "role": str(item.get("role") or "execute").strip() or "execute",
                "executor_agent": str(item.get("executor_agent") or "").strip() or None,
                "reviewer_agent": str(item.get("reviewer_agent") or "").strip() or None,
                "input_paths": [str(p).strip() for p in (item.get("input_paths") or []) if str(p).strip()],
                "input_file_ids": [str(f).strip() for f in (item.get("input_file_ids") or []) if str(f).strip()],
                "acceptance_criteria": criteria,
            }
        )
    return ParsedPlanOutput(ok=True, work_items=normalized)


@dataclass
class ParsedExecutionOutput:
    ok: bool
    draft_markdown: str = ""
    summary: str = ""
    assumptions: List[str] = field(default_factory=list)
    truth_candidates: List[Dict[str, str]] = field(default_factory=list)
    permission_request: Optional[Dict[str, Any]] = None
    error: Optional[str] = None


def parse_execution_output(
    content: str,
    *,
    fallback_body: Optional[str] = None,
) -> ParsedExecutionOutput:
    clean_body, data, err = extract_fenced_json(content, "collab-result")
    if err or data is None:
        return ParsedExecutionOutput(ok=False, draft_markdown=clean_body, error=err or "Missing collab-result")

    perm_req = data.get("permission_request")
    if perm_req is not None and not isinstance(perm_req, dict):
        return ParsedExecutionOutput(ok=False, error="permission_request must be an object or null")

    body = clean_body or (fallback_body or "").strip()
    if not body and not perm_req:
        return ParsedExecutionOutput(
            ok=False,
            error="Draft body is empty; provide Markdown content before ```json:collab-result",
        )

    summary = str(data.get("summary") or "").strip()
    if not summary and not perm_req:
        summary = "Draft submitted"

    assumptions = [
        str(a).strip()[:500]
        for a in (data.get("assumptions") or [])
        if isinstance(a, str) and a.strip()
    ]

    truth_candidates: List[Dict[str, str]] = []
    for cand in (data.get("truth_candidates") or []):
        if not isinstance(cand, dict):
            continue
        title = str(cand.get("title") or "").strip()
        cand_content = str(cand.get("content") or "").strip()
        kind = str(cand.get("kind") or "decision").strip()
        if kind not in VALID_TRUTH_KINDS:
            kind = "decision"
        if title and cand_content:
            truth_candidates.append(
                {"kind": kind, "title": title[:120], "content": cand_content[:4000]}
            )

    return ParsedExecutionOutput(
        ok=True,
        draft_markdown=body,
        summary=summary[:1000],
        assumptions=assumptions,
        truth_candidates=truth_candidates,
        permission_request=perm_req,
    )


@dataclass
class ParsedReviewVerdict:
    ok: bool
    verdict: str = "NEEDS_REVISION"
    criteria_results: List[Dict[str, Any]] = field(default_factory=list)
    blocking_issues: List[Dict[str, Any]] = field(default_factory=list)
    non_blocking_suggestions: List[str] = field(default_factory=list)
    conflict_points: List[Dict[str, Any]] = field(default_factory=list)
    error: Optional[str] = None


def parse_review_verdict(
    content: str,
    acceptance_criteria: Optional[List[Dict[str, Any]]] = None,
) -> ParsedReviewVerdict:
    _, data, err = extract_fenced_json(content, "collab-verdict")
    if err or data is None:
        return ParsedReviewVerdict(ok=False, error=err or "Missing collab-verdict")

    verdict = str(data.get("verdict") or "").strip().upper()
    if verdict not in VALID_VERDICTS:
        return ParsedReviewVerdict(
            ok=False,
            error=f"verdict must be one of {sorted(VALID_VERDICTS)}, got {verdict!r}",
        )

    raw_results = data.get("criteria_results")
    if not isinstance(raw_results, list):
        return ParsedReviewVerdict(ok=False, error="criteria_results must be a list")

    criteria_results: List[Dict[str, Any]] = []
    for idx, entry in enumerate(raw_results):
        if not isinstance(entry, dict):
            return ParsedReviewVerdict(ok=False, error=f"criteria_results[{idx}] must be an object")
        cid = str(entry.get("criterion_id") or "").strip()
        status = str(entry.get("status") or "").strip().lower()
        if not cid or status not in VALID_CRITERION_STATUSES:
            return ParsedReviewVerdict(
                ok=False,
                error=f"criteria_results[{idx}] requires valid criterion_id and status (pass|fail|unverified)",
            )
        criteria_results.append(
            {
                "criterion_id": cid,
                "status": status,
                "evidence_ref": str(entry.get("evidence_ref") or "").strip() or None,
                "note": str(entry.get("note") or "").strip()[:1000],
            }
        )

    blocking_issues: List[Dict[str, Any]] = []
    for idx, issue in enumerate(data.get("blocking_issues") or [], start=1):
        if isinstance(issue, str) and issue.strip():
            blocking_issues.append(
                {
                    "issue_id": f"iss_{idx:02d}",
                    "type": "defect",
                    "location": None,
                    "action_required": issue.strip()[:1000],
                }
            )
        elif isinstance(issue, dict) and str(issue.get("action_required") or issue.get("note") or "").strip():
            blocking_issues.append(
                {
                    "issue_id": str(issue.get("issue_id") or f"iss_{idx:02d}").strip(),
                    "type": str(issue.get("type") or "defect").strip(),
                    "location": str(issue.get("location") or "").strip() or None,
                    "action_required": str(issue.get("action_required") or issue.get("note")).strip()[:1000],
                }
            )

    non_blocking = [
        str(s).strip()[:500]
        for s in (data.get("non_blocking_suggestions") or [])
        if isinstance(s, str) and s.strip()
    ]

    conflict_points: List[Dict[str, Any]] = []
    for cp in (data.get("conflict_points") or []):
        if isinstance(cp, dict) and str(cp.get("topic") or "").strip():
            conflict_points.append(
                {
                    "topic": str(cp["topic"]).strip()[:300],
                    "executor_view": str(cp.get("executor_view") or "").strip()[:1000],
                    "reviewer_view": str(cp.get("reviewer_view") or "").strip()[:1000],
                    "evidence_refs": [str(r) for r in (cp.get("evidence_refs") or []) if r],
                }
            )

    # Hard V2 contract enforcement: never accept PASS if any required criterion
    # failed or any blocking issue remains open.
    required_ids = {
        str(c.get("id"))
        for c in (acceptance_criteria or [])
        if isinstance(c, dict) and c.get("id") and c.get("required", True)
    }
    status_by_id = {r["criterion_id"]: r["status"] for r in criteria_results}
    has_required_failure = any(
        status_by_id.get(cid) == "fail" for cid in required_ids
    ) or any(r["status"] == "fail" for r in criteria_results if not required_ids)

    if verdict == "PASS" and (has_required_failure or blocking_issues):
        verdict = "NEEDS_REVISION"

    return ParsedReviewVerdict(
        ok=True,
        verdict=verdict,
        criteria_results=criteria_results,
        blocking_issues=blocking_issues,
        non_blocking_suggestions=non_blocking,
        conflict_points=conflict_points,
    )
