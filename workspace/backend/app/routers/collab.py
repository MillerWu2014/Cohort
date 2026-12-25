# -*- coding: utf-8 -*-
"""Multi-Agent Collaboration V2 API (M1) — /v1/collab/*

Implements:
- Project Truth CRUD (Single Source of Truth per workspace)
- Collab Plan CRUD, aggregated workbench read, Gate 1 approval, cancellation
- Work Item draft version history, retry, real stop control
- Gate 2 Escalation listing & 5-action human resolution (with optional truth sync)
- Gate 3 Final acceptance (with truth writeback + export path guard) & revision request
"""

from __future__ import annotations

import json as _json
import logging
import posixpath
import re
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, Header, Path, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import cache
from app.database import get_db
from app.models import (
    Channel,
    ChannelBrief,
    CollabEscalation,
    CollabPlan,
    CollabReview,
    CollabRun,
    CollabWorkItem,
    EventRecord,
    FileRecord,
    ProjectTruthEntry,
    Workspace,
    WorkspaceMember,
)
from app.mods.workspace_mod import _member_is_online
from app.response import ResponseCode, json_response, success_response
from app.routers.network import _resolve_workspace, _verify_workspace_access
from app.services.collab_orchestrator import dispatch_run
from app.services.visibility import Viewer, resolve_viewer

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1/collab", tags=["collab"])

TRUTH_KINDS = {"goal", "constraint", "decision", "glossary", "style_guide"}
TRUTH_STATUSES = {"active", "superseded", "archived"}
PLAN_ACTIVE_STATUSES = {"draft", "approved", "running", "needs_human", "ready_for_acceptance"}
WORK_ITEM_ROLES = {"execute", "synthesize"}
ESCALATION_ACTIONS = {
    "adopt_option",
    "custom_directive",
    "grant_once",
    "deny_and_fallback",
    "reassign",
}

_DRIVE_RE = re.compile(r"^[A-Za-z]:")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _now() -> datetime:
    return datetime.now(timezone.utc)


def _norm_channel(name: str) -> str:
    return (name or "").strip().removeprefix("channel/")


def _actor_id(viewer: Viewer) -> str:
    if viewer.email:
        return f"human:{viewer.email}"
    return "human:local@localhost"


def _owner_email(viewer: Viewer) -> str:
    return viewer.email or "local@localhost"


def _resolve_ws(
    db: Session,
    network: str,
    x_workspace_token: Optional[str],
    authorization: Optional[str],
) -> Tuple[Optional[Workspace], Optional[Viewer], Optional[Any]]:
    workspace = _resolve_workspace(db, network)
    if not workspace:
        return None, None, json_response(ResponseCode.NOT_FOUND, "Workspace not found")
    if not _verify_workspace_access(workspace, x_workspace_token, authorization):
        return None, None, json_response(ResponseCode.UNAUTHORIZED, "Unauthorized")
    viewer = resolve_viewer(db, workspace, x_workspace_token, authorization)
    return workspace, viewer, None


def _current_truth_version(db: Session, workspace_id: str) -> int:
    val = db.execute(
        select(func.coalesce(func.max(ProjectTruthEntry.version), 0)).where(
            ProjectTruthEntry.workspace_id == workspace_id
        )
    ).scalar_one()
    return int(val or 0)


def _active_members_by_name(db: Session, workspace_id: str) -> Dict[str, WorkspaceMember]:
    rows = db.execute(
        select(WorkspaceMember).where(
            WorkspaceMember.workspace_id == workspace_id,
            WorkspaceMember.status != "removed",
        )
    ).scalars().all()
    return {m.agent_name: m for m in rows}


def _validate_relative_export_path(raw: Optional[str]) -> Optional[str]:
    if raw is None:
        return None
    cleaned = raw.strip().replace("\\", "/")
    if not cleaned:
        return None
    if cleaned.startswith("/") or _DRIVE_RE.match(cleaned):
        raise ValueError("Export path must be relative to the project directory")
    parts = [p for p in cleaned.split("/") if p]
    if any(p in (".", "..") for p in parts):
        raise ValueError("Export path must not contain path traversal segments")
    norm = posixpath.normpath(cleaned)
    if norm.startswith("..") or norm.startswith("/"):
        raise ValueError("Export path escapes project directory")
    return norm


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
    try:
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
    except Exception:
        logger.exception("collab: failed to persist workspace.collab.updated")
        return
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


def _emit_stop_control(
    db: Session,
    workspace: Workspace,
    agent_name: str,
    channel_name: str,
    *,
    run_id: Optional[str] = None,
) -> str:
    ev_id = str(uuid.uuid4())
    ts = int(time.time() * 1000)
    payload: Dict[str, Any] = {"action": "stop", "channel": channel_name}
    if run_id:
        payload["run_id"] = run_id
    db.add(
        EventRecord(
            id=ev_id,
            network_id=str(workspace.id),
            type="workspace.agent.control",
            source="system:collab",
            target=f"openagents:{agent_name}",
            payload=payload,
            metadata_={"collab": {"run_id": run_id}} if run_id else {},
            timestamp=ts,
            visibility="direct",
        )
    )
    db.flush()
    try:
        cache.publish_event(
            f"ws:{workspace.id}:agent:{agent_name}",
            _json.dumps({"kind": "control", "id": ev_id}, separators=(",", ":")).encode(),
        )
    except Exception:
        pass
    return ev_id


def _sync_channel_brief(
    db: Session,
    workspace: Workspace,
    channel_name: str,
    plan: CollabPlan,
    next_step: str,
    owner: Optional[str] = None,
) -> None:
    row = db.execute(
        select(ChannelBrief).where(
            ChannelBrief.workspace_id == str(workspace.id),
            ChannelBrief.channel_name == channel_name,
        )
    ).scalar_one_or_none()
    objective = f"[{plan.title}] {plan.goal_text}"[:4000]
    if row is None:
        row = ChannelBrief(
            workspace_id=str(workspace.id),
            channel_name=channel_name,
            objective=objective,
            owner=owner or plan.owner_email,
            next_step=next_step[:4000],
            updated_by="system:collab",
            updated_at=_now(),
        )
        db.add(row)
    else:
        row.objective = objective
        if owner:
            row.owner = owner
        row.next_step = next_step[:4000]
        row.updated_by = "system:collab"
        row.updated_at = _now()
    db.flush()


def _egress_disclosures(
    work_items: List[CollabWorkItem],
    members: Dict[str, WorkspaceMember],
) -> List[Dict[str, Any]]:
    seen: set = set()
    disclosures: List[Dict[str, Any]] = []
    for wi in work_items:
        for agent_name in (wi.executor_agent, wi.reviewer_agent):
            if not agent_name or agent_name in seen:
                continue
            seen.add(agent_name)
            m = members.get(agent_name)
            agent_type = (m.agent_type or "") if m else ""
            if agent_type.startswith("cloud:") or agent_type in ("claude", "codex", "gemini", "opencode", "kimi", "deepseek"):
                bound_count = len(wi.input_file_ids or []) + len(wi.input_paths or [])
                disclosures.append(
                    {
                        "agent_name": agent_name,
                        "display_name": (m.display_name or agent_name) if m else agent_name,
                        "provider": agent_type.removeprefix("cloud:") or "external",
                        "scope": f"项目真相 + {bound_count} 份绑定资料",
                    }
                )
    return disclosures


# ---------------------------------------------------------------------------
# Serializers
# ---------------------------------------------------------------------------

def _ser_truth(row: ProjectTruthEntry) -> Dict[str, Any]:
    return {
        "id": row.id,
        "workspace_id": str(row.workspace_id),
        "kind": row.kind,
        "title": row.title,
        "content": row.content,
        "status": row.status,
        "version": row.version,
        "supersedes_id": row.supersedes_id,
        "source_plan_id": row.source_plan_id,
        "source_event_id": row.source_event_id,
        "confirmed_by": row.confirmed_by,
        "confirmed_at": row.confirmed_at.isoformat() if row.confirmed_at else None,
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


def _ser_run(row: CollabRun) -> Dict[str, Any]:
    return {
        "id": row.id,
        "plan_id": row.plan_id,
        "work_item_id": row.work_item_id,
        "run_kind": row.run_kind,
        "attempt": row.attempt,
        "agent_name": row.agent_name,
        "trigger_event_id": row.trigger_event_id,
        "reply_event_id": row.reply_event_id,
        "handoff_payload": row.handoff_payload,
        "context_pack_meta": row.context_pack_meta,
        "status": row.status,
        "output_file_id": row.output_file_id,
        "output_version": row.output_version,
        "summary": row.summary,
        "assumptions": list(row.assumptions or []),
        "truth_candidates": list(row.truth_candidates or []),
        "error_message": row.error_message,
        "started_at": row.started_at.isoformat() if row.started_at else None,
        "finished_at": row.finished_at.isoformat() if row.finished_at else None,
    }


def _ser_review(row: CollabReview) -> Dict[str, Any]:
    return {
        "id": row.id,
        "plan_id": row.plan_id,
        "work_item_id": row.work_item_id,
        "run_id": row.run_id,
        "reviewed_file_id": row.reviewed_file_id,
        "reviewed_version": row.reviewed_version,
        "reviewer_agent": row.reviewer_agent,
        "verdict": row.verdict,
        "criteria_results": list(row.criteria_results or []),
        "blocking_issues": list(row.blocking_issues or []),
        "non_blocking_suggestions": list(row.non_blocking_suggestions or []),
        "conflict_points": list(row.conflict_points or []),
        "is_stale": bool(row.is_stale),
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


def _ser_escalation(row: CollabEscalation) -> Dict[str, Any]:
    return {
        "id": row.id,
        "workspace_id": str(row.workspace_id),
        "plan_id": row.plan_id,
        "work_item_id": row.work_item_id,
        "run_id": row.run_id,
        "kind": row.kind,
        "status": row.status,
        "title": row.title,
        "summary": row.summary,
        "positions": list(row.positions or []),
        "options": list(row.options or []),
        "resolution": row.resolution,
        "resolved_by": row.resolved_by,
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "resolved_at": row.resolved_at.isoformat() if row.resolved_at else None,
    }


def _ser_work_item(
    wi: CollabWorkItem,
    *,
    runs: Optional[List[CollabRun]] = None,
    latest_review: Optional[CollabReview] = None,
) -> Dict[str, Any]:
    return {
        "id": wi.id,
        "plan_id": wi.plan_id,
        "position": wi.position,
        "title": wi.title,
        "objective": wi.objective,
        "role": wi.role,
        "depends_on": list(wi.depends_on or []),
        "executor_agent": wi.executor_agent,
        "reviewer_agent": wi.reviewer_agent,
        "independent_review": bool(wi.reviewer_agent and wi.reviewer_agent != wi.executor_agent),
        "owner_email": wi.owner_email,
        "input_file_ids": list(wi.input_file_ids or []),
        "input_paths": list(wi.input_paths or []),
        "acceptance_criteria": list(wi.acceptance_criteria or []),
        "status": wi.status,
        "rework_count": wi.rework_count,
        "rework_limit": wi.rework_limit,
        "latest_draft_version": wi.latest_draft_version,
        "latest_draft_file_id": wi.latest_draft_file_id,
        "latest_verdict_id": wi.latest_verdict_id,
        "latest_review": _ser_review(latest_review) if latest_review else None,
        "runs": [_ser_run(r) for r in (runs or [])],
        "created_at": wi.created_at.isoformat() if wi.created_at else None,
        "updated_at": wi.updated_at.isoformat() if wi.updated_at else None,
    }


def _ser_plan_summary(plan: CollabPlan, *, current_truth_version: int) -> Dict[str, Any]:
    return {
        "id": plan.id,
        "workspace_id": str(plan.workspace_id),
        "channel": plan.channel_name,
        "title": plan.title,
        "goal_text": plan.goal_text,
        "status": plan.status,
        "planner_agent": plan.planner_agent,
        "rework_limit": plan.rework_limit,
        "max_concurrency": plan.max_concurrency,
        "truth_snapshot_version": plan.truth_snapshot_version,
        "current_truth_version": current_truth_version,
        "owner_email": plan.owner_email,
        "root_event_id": plan.root_event_id,
        "final_artifact_file_id": plan.final_artifact_file_id,
        "exported_relative_path": plan.exported_relative_path,
        "created_at": plan.created_at.isoformat() if plan.created_at else None,
        "updated_at": plan.updated_at.isoformat() if plan.updated_at else None,
    }


def _build_plan_detail(db: Session, workspace: Workspace, plan: CollabPlan) -> Dict[str, Any]:
    ws_id = str(workspace.id)
    current_truth_ver = _current_truth_version(db, ws_id)
    members = _active_members_by_name(db, ws_id)

    items = db.execute(
        select(CollabWorkItem)
        .where(CollabWorkItem.plan_id == plan.id)
        .order_by(CollabWorkItem.position.asc(), CollabWorkItem.created_at.asc())
    ).scalars().all()

    all_runs = db.execute(
        select(CollabRun)
        .where(CollabRun.plan_id == plan.id)
        .order_by(CollabRun.started_at.asc())
    ).scalars().all()
    runs_by_item: Dict[Optional[str], List[CollabRun]] = {}
    for r in all_runs:
        runs_by_item.setdefault(r.work_item_id, []).append(r)

    reviews_by_id: Dict[str, CollabReview] = {}
    verdict_ids = [wi.latest_verdict_id for wi in items if wi.latest_verdict_id]
    if verdict_ids:
        for rev in db.execute(
            select(CollabReview).where(CollabReview.id.in_(verdict_ids))
        ).scalars().all():
            reviews_by_id[rev.id] = rev

    open_escalations = db.execute(
        select(CollabEscalation)
        .where(
            CollabEscalation.plan_id == plan.id,
            CollabEscalation.status == "open",
        )
        .order_by(CollabEscalation.created_at.asc())
    ).scalars().all()

    truth_candidates: List[Dict[str, Any]] = []
    for wi in items:
        item_runs = runs_by_item.get(wi.id, [])
        for r in reversed(item_runs):
            if r.run_kind in ("execute", "revise") and r.status == "completed" and r.truth_candidates:
                for cand in r.truth_candidates:
                    if isinstance(cand, dict) and cand.get("title"):
                        truth_candidates.append({**cand, "source_work_item_id": wi.id})
                break

    plan_dict = _ser_plan_summary(plan, current_truth_version=current_truth_ver)
    plan_dict["egress_disclosures"] = _egress_disclosures(items, members)
    plan_dict["planner_runs"] = [_ser_run(r) for r in runs_by_item.get(None, [])]

    return {
        "plan": plan_dict,
        "work_items": [
            _ser_work_item(
                wi,
                runs=runs_by_item.get(wi.id, []),
                latest_review=reviews_by_id.get(wi.latest_verdict_id) if wi.latest_verdict_id else None,
            )
            for wi in items
        ],
        "open_escalations": [_ser_escalation(e) for e in open_escalations],
        "truth_candidates_on_accept": truth_candidates,
    }


# ---------------------------------------------------------------------------
# Request schemas
# ---------------------------------------------------------------------------

class TruthCreateBody(BaseModel):
    network: str
    kind: str
    title: str = Field(..., min_length=1, max_length=120)
    content: str = Field(..., min_length=1, max_length=4000)
    supersedes_id: Optional[str] = None
    source_plan_id: Optional[str] = None
    source_event_id: Optional[str] = None


class TruthUpdateBody(BaseModel):
    network: str
    title: Optional[str] = Field(None, min_length=1, max_length=120)
    content: Optional[str] = Field(None, min_length=1, max_length=4000)
    status: Optional[str] = None
    create_revision: bool = False


class CriterionInput(BaseModel):
    id: Optional[str] = None
    text: str = Field(..., min_length=1, max_length=500)
    required: bool = True


class WorkItemInput(BaseModel):
    id: Optional[str] = None
    title: str = Field(..., min_length=1, max_length=200)
    objective: str = Field(..., min_length=1, max_length=4000)
    role: str = "execute"
    depends_on: List[str] = Field(default_factory=list)
    executor_agent: str
    reviewer_agent: Optional[str] = None
    input_file_ids: List[str] = Field(default_factory=list)
    input_paths: List[str] = Field(default_factory=list)
    acceptance_criteria: List[CriterionInput] = Field(default_factory=list)
    rework_limit: Optional[int] = None


class PlanCreateBody(BaseModel):
    network: str
    channel: str
    title: str = Field(..., min_length=1, max_length=200)
    goal_text: str = Field(..., min_length=1, max_length=6000)
    mode: str = "manual"  # manual | planner_draft
    planner_agent: Optional[str] = None
    rework_limit: int = Field(1, ge=0, le=2)
    root_event_id: Optional[str] = None
    work_items: List[WorkItemInput] = Field(default_factory=list)


class PlanUpdateBody(BaseModel):
    network: str
    title: Optional[str] = Field(None, min_length=1, max_length=200)
    goal_text: Optional[str] = Field(None, min_length=1, max_length=6000)
    planner_agent: Optional[str] = None
    rework_limit: Optional[int] = Field(None, ge=0, le=2)
    work_items: Optional[List[WorkItemInput]] = None


class PlanApproveBody(BaseModel):
    network: str
    allow_single_agent_without_review: bool = False
    acknowledged_egress: bool = True


class PlanCancelBody(BaseModel):
    network: str


class WorkItemActionBody(BaseModel):
    network: str


class TruthCommitItem(BaseModel):
    kind: str = "decision"
    title: str = Field(..., min_length=1, max_length=120)
    content: str = Field(..., min_length=1, max_length=4000)
    supersedes_id: Optional[str] = None


class PlanAcceptBody(BaseModel):
    network: str
    work_item_id: Optional[str] = None
    truth_entries_to_commit: List[TruthCommitItem] = Field(default_factory=list)
    export_relative_path: Optional[str] = None


class PlanRevisionBody(BaseModel):
    network: str
    work_item_id: str
    feedback: str = Field(..., min_length=1, max_length=4000)
    failed_criteria_ids: List[str] = Field(default_factory=list)
    reset_rework_budget: bool = True


class EscalationResolveBody(BaseModel):
    network: str
    action: str
    option_id: Optional[str] = None
    directive: Optional[str] = Field(None, max_length=4000)
    write_to_truth: bool = False
    truth_entry: Optional[TruthCommitItem] = None
    new_agent: Optional[str] = None


def _normalize_criteria(items: List[CriterionInput]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for idx, c in enumerate(items, start=1):
        cid = (c.id or "").strip() or f"ac_{idx}"
        out.append({"id": cid, "text": c.text.strip(), "required": bool(c.required)})
    return out


def _validate_work_item_agents(
    items: List[WorkItemInput],
    members: Dict[str, WorkspaceMember],
) -> Optional[Any]:
    for wi in items:
        if wi.role not in WORK_ITEM_ROLES:
            return json_response(
                ResponseCode.BAD_REQUEST,
                f"Invalid work item role: {wi.role}",
                data={"error_code": "INVALID_ROLE"},
            )
        if wi.executor_agent not in members:
            return json_response(
                ResponseCode.FORBIDDEN,
                f"Executor agent '{wi.executor_agent}' does not belong to this project",
                data={"error_code": "AGENT_OUT_OF_PROJECT", "agent": wi.executor_agent},
            )
        if wi.reviewer_agent and wi.reviewer_agent not in members:
            return json_response(
                ResponseCode.FORBIDDEN,
                f"Reviewer agent '{wi.reviewer_agent}' does not belong to this project",
                data={"error_code": "AGENT_OUT_OF_PROJECT", "agent": wi.reviewer_agent},
            )
        for p in wi.input_paths:
            try:
                _validate_relative_export_path(p)
            except ValueError as exc:
                return json_response(
                    ResponseCode.BAD_REQUEST,
                    str(exc),
                    data={"error_code": "INVALID_INPUT_PATH", "path": p},
                )
    return None


# ---------------------------------------------------------------------------
# 1. Project Truth endpoints
# ---------------------------------------------------------------------------

@router.get("/truth")
def list_truth(
    network: str = Query(...),
    kind: Optional[str] = Query(None),
    status: str = Query("active"),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, _viewer, err = _resolve_ws(db, network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    stmt = select(ProjectTruthEntry).where(ProjectTruthEntry.workspace_id == ws_id)
    if kind:
        if kind not in TRUTH_KINDS:
            return json_response(ResponseCode.BAD_REQUEST, f"Invalid truth kind: {kind}")
        stmt = stmt.where(ProjectTruthEntry.kind == kind)
    if status != "all":
        if status not in TRUTH_STATUSES:
            return json_response(ResponseCode.BAD_REQUEST, f"Invalid truth status: {status}")
        stmt = stmt.where(ProjectTruthEntry.status == status)
    entries = db.execute(
        stmt.order_by(ProjectTruthEntry.created_at.asc())
    ).scalars().all()
    return success_response(
        {
            "truth_version": _current_truth_version(db, ws_id),
            "entries": [_ser_truth(e) for e in entries],
        }
    )


@router.post("/truth")
def create_truth(
    body: TruthCreateBody,
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, viewer, err = _resolve_ws(db, body.network, x_workspace_token, authorization)
    if err:
        return err
    if body.kind not in TRUTH_KINDS:
        return json_response(ResponseCode.BAD_REQUEST, f"Invalid truth kind: {body.kind}")
    ws_id = str(workspace.id)
    next_version = _current_truth_version(db, ws_id) + 1

    if body.supersedes_id:
        old = db.execute(
            select(ProjectTruthEntry).where(
                ProjectTruthEntry.id == body.supersedes_id,
                ProjectTruthEntry.workspace_id == ws_id,
            )
        ).scalar_one_or_none()
        if not old:
            return json_response(ResponseCode.NOT_FOUND, "Superseded truth entry not found")
        old.status = "superseded"
        old.updated_at = _now()

    entry = ProjectTruthEntry(
        workspace_id=ws_id,
        kind=body.kind,
        title=body.title.strip(),
        content=body.content.strip(),
        status="active",
        version=next_version,
        supersedes_id=body.supersedes_id,
        source_plan_id=body.source_plan_id,
        source_event_id=body.source_event_id,
        confirmed_by=_actor_id(viewer),
        confirmed_at=_now(),
    )
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return success_response(
        {"truth_version": next_version, "entry": _ser_truth(entry)}
    )


@router.patch("/truth/{entry_id}")
def update_truth(
    body: TruthUpdateBody,
    entry_id: str = Path(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, viewer, err = _resolve_ws(db, body.network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    entry = db.execute(
        select(ProjectTruthEntry).where(
            ProjectTruthEntry.id == entry_id,
            ProjectTruthEntry.workspace_id == ws_id,
        )
    ).scalar_one_or_none()
    if not entry:
        return json_response(ResponseCode.NOT_FOUND, "Truth entry not found")
    if body.status is not None and body.status not in TRUTH_STATUSES:
        return json_response(ResponseCode.BAD_REQUEST, f"Invalid truth status: {body.status}")

    next_version = _current_truth_version(db, ws_id) + 1
    if body.create_revision:
        entry.status = "superseded"
        entry.updated_at = _now()
        revised = ProjectTruthEntry(
            workspace_id=ws_id,
            kind=entry.kind,
            title=(body.title or entry.title).strip(),
            content=(body.content or entry.content).strip(),
            status="active",
            version=next_version,
            supersedes_id=entry.id,
            source_plan_id=entry.source_plan_id,
            source_event_id=entry.source_event_id,
            confirmed_by=_actor_id(viewer),
            confirmed_at=_now(),
        )
        db.add(revised)
        db.commit()
        db.refresh(revised)
        return success_response({"truth_version": next_version, "entry": _ser_truth(revised)})

    if body.title is not None:
        entry.title = body.title.strip()
    if body.content is not None:
        entry.content = body.content.strip()
    if body.status is not None:
        entry.status = body.status
    entry.version = next_version
    entry.updated_at = _now()
    db.commit()
    db.refresh(entry)
    return success_response({"truth_version": next_version, "entry": _ser_truth(entry)})


@router.delete("/truth/{entry_id}")
def archive_truth(
    entry_id: str = Path(...),
    network: str = Query(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, _viewer, err = _resolve_ws(db, network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    entry = db.execute(
        select(ProjectTruthEntry).where(
            ProjectTruthEntry.id == entry_id,
            ProjectTruthEntry.workspace_id == ws_id,
        )
    ).scalar_one_or_none()
    if not entry:
        return json_response(ResponseCode.NOT_FOUND, "Truth entry not found")
    next_version = _current_truth_version(db, ws_id) + 1
    entry.status = "archived"
    entry.version = next_version
    entry.updated_at = _now()
    db.commit()
    return success_response({"truth_version": next_version, "id": entry.id, "status": "archived"})


# ---------------------------------------------------------------------------
# 2. Collab Plans & Gate 1
# ---------------------------------------------------------------------------

@router.get("/plans")
def list_plans(
    network: str = Query(...),
    channel: Optional[str] = Query(None),
    status: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, _viewer, err = _resolve_ws(db, network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    stmt = select(CollabPlan).where(CollabPlan.workspace_id == ws_id)
    if channel:
        stmt = stmt.where(CollabPlan.channel_name == _norm_channel(channel))
    if status:
        stmt = stmt.where(CollabPlan.status == status)
    plans = db.execute(stmt.order_by(CollabPlan.created_at.desc())).scalars().all()
    truth_ver = _current_truth_version(db, ws_id)
    active = next((p.id for p in plans if p.status in PLAN_ACTIVE_STATUSES), None)
    return success_response(
        {
            "plans": [_ser_plan_summary(p, current_truth_version=truth_ver) for p in plans],
            "active_plan_id": active,
        }
    )


@router.post("/plans")
def create_plan(
    body: PlanCreateBody,
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, viewer, err = _resolve_ws(db, body.network, x_workspace_token, authorization)
    if err:
        return err
    if body.mode not in ("manual", "planner_draft"):
        return json_response(ResponseCode.BAD_REQUEST, f"Invalid plan mode: {body.mode}")

    ws_id = str(workspace.id)
    ch_name = _norm_channel(body.channel)
    if not ch_name:
        return json_response(ResponseCode.BAD_REQUEST, "Channel is required")

    # Ensure channel exists in this workspace (auto-create if omitted in tests/clients).
    ch = db.execute(
        select(Channel).where(Channel.workspace_id == ws_id, Channel.name == ch_name)
    ).scalar_one_or_none()
    if ch is None:
        return json_response(ResponseCode.NOT_FOUND, f"Channel '{ch_name}' not found")

    existing_active = db.execute(
        select(CollabPlan).where(
            CollabPlan.workspace_id == ws_id,
            CollabPlan.channel_name == ch_name,
            CollabPlan.status.in_(list(PLAN_ACTIVE_STATUSES)),
        )
    ).scalar_one_or_none()
    if existing_active is not None:
        return json_response(
            ResponseCode.CONFLICT,
            "An active collaboration plan already exists in this channel",
            data={"error_code": "PLAN_ALREADY_ACTIVE", "active_plan_id": existing_active.id},
        )

    members = _active_members_by_name(db, ws_id)
    if body.planner_agent and body.planner_agent not in members:
        return json_response(
            ResponseCode.FORBIDDEN,
            f"Planner agent '{body.planner_agent}' does not belong to this project",
            data={"error_code": "AGENT_OUT_OF_PROJECT", "agent": body.planner_agent},
        )
    if body.mode == "planner_draft" and not body.planner_agent:
        return json_response(
            ResponseCode.BAD_REQUEST,
            "planner_agent is required when mode is 'planner_draft'",
            data={"error_code": "PLANNER_REQUIRED"},
        )

    item_err = _validate_work_item_agents(body.work_items, members)
    if item_err:
        return item_err

    owner = _owner_email(viewer)
    truth_ver = _current_truth_version(db, ws_id)
    plan = CollabPlan(
        workspace_id=ws_id,
        channel_name=ch_name,
        title=body.title.strip(),
        goal_text=body.goal_text.strip(),
        status="draft",
        planner_agent=body.planner_agent,
        rework_limit=body.rework_limit,
        max_concurrency=1,
        truth_snapshot_version=truth_ver,
        owner_email=owner,
        root_event_id=body.root_event_id,
    )
    db.add(plan)
    db.flush()

    for idx, wi_in in enumerate(body.work_items):
        db.add(
            CollabWorkItem(
                plan_id=plan.id,
                workspace_id=ws_id,
                position=idx,
                title=wi_in.title.strip(),
                objective=wi_in.objective.strip(),
                role=wi_in.role,
                depends_on=list(wi_in.depends_on or []),
                executor_agent=wi_in.executor_agent,
                reviewer_agent=wi_in.reviewer_agent,
                owner_email=owner,
                input_file_ids=list(wi_in.input_file_ids or []),
                input_paths=[_validate_relative_export_path(p) or p for p in (wi_in.input_paths or [])],
                acceptance_criteria=_normalize_criteria(wi_in.acceptance_criteria),
                status="draft",
                rework_limit=wi_in.rework_limit if wi_in.rework_limit is not None else body.rework_limit,
            )
        )

    if body.mode == "planner_draft" and body.planner_agent:
        plan_run = CollabRun(
            plan_id=plan.id,
            work_item_id=None,
            workspace_id=ws_id,
            run_kind="plan",
            attempt=1,
            agent_name=body.planner_agent,
            status="queued",
            context_pack_meta={"truth_version": truth_ver},
        )
        db.add(plan_run)
        db.flush()
        dispatch_run(db, workspace, plan, plan_run, None)

    _emit_collab_updated(db, workspace, ch_name, {"plan_id": plan.id, "kind": "plan_created", "status": plan.status})
    db.commit()
    return success_response(_build_plan_detail(db, workspace, plan))


@router.get("/plans/{plan_id}")
def get_plan(
    plan_id: str = Path(...),
    network: str = Query(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, _viewer, err = _resolve_ws(db, network, x_workspace_token, authorization)
    if err:
        return err
    plan = db.execute(
        select(CollabPlan).where(
            CollabPlan.id == plan_id,
            CollabPlan.workspace_id == str(workspace.id),
        )
    ).scalar_one_or_none()
    if not plan:
        return json_response(ResponseCode.NOT_FOUND, "Collab plan not found")
    return success_response(_build_plan_detail(db, workspace, plan))


@router.patch("/plans/{plan_id}")
def update_plan(
    body: PlanUpdateBody,
    plan_id: str = Path(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, viewer, err = _resolve_ws(db, body.network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    plan = db.execute(
        select(CollabPlan).where(CollabPlan.id == plan_id, CollabPlan.workspace_id == ws_id)
    ).scalar_one_or_none()
    if not plan:
        return json_response(ResponseCode.NOT_FOUND, "Collab plan not found")
    if plan.status != "draft":
        return json_response(
            ResponseCode.CONFLICT,
            f"Plan in status '{plan.status}' cannot be edited directly",
            data={"error_code": "PLAN_NOT_EDITABLE", "status": plan.status},
        )

    members = _active_members_by_name(db, ws_id)
    if body.planner_agent is not None:
        if body.planner_agent and body.planner_agent not in members:
            return json_response(
                ResponseCode.FORBIDDEN,
                f"Planner agent '{body.planner_agent}' does not belong to this project",
                data={"error_code": "AGENT_OUT_OF_PROJECT", "agent": body.planner_agent},
            )
        plan.planner_agent = body.planner_agent or None
    if body.title is not None:
        plan.title = body.title.strip()
    if body.goal_text is not None:
        plan.goal_text = body.goal_text.strip()
    if body.rework_limit is not None:
        plan.rework_limit = body.rework_limit

    if body.work_items is not None:
        item_err = _validate_work_item_agents(body.work_items, members)
        if item_err:
            return item_err
        existing_items = db.execute(
            select(CollabWorkItem).where(CollabWorkItem.plan_id == plan.id)
        ).scalars().all()
        for old in existing_items:
            db.delete(old)
        db.flush()
        owner = _owner_email(viewer)
        for idx, wi_in in enumerate(body.work_items):
            db.add(
                CollabWorkItem(
                    plan_id=plan.id,
                    workspace_id=ws_id,
                    position=idx,
                    title=wi_in.title.strip(),
                    objective=wi_in.objective.strip(),
                    role=wi_in.role,
                    depends_on=list(wi_in.depends_on or []),
                    executor_agent=wi_in.executor_agent,
                    reviewer_agent=wi_in.reviewer_agent,
                    owner_email=owner,
                    input_file_ids=list(wi_in.input_file_ids or []),
                    input_paths=[_validate_relative_export_path(p) or p for p in (wi_in.input_paths or [])],
                    acceptance_criteria=_normalize_criteria(wi_in.acceptance_criteria),
                    status="draft",
                    rework_limit=wi_in.rework_limit if wi_in.rework_limit is not None else plan.rework_limit,
                )
            )

    plan.updated_at = _now()
    _emit_collab_updated(db, workspace, plan.channel_name, {"plan_id": plan.id, "kind": "plan_updated", "status": plan.status})
    db.commit()
    return success_response(_build_plan_detail(db, workspace, plan))


@router.post("/plans/{plan_id}/approve")
def approve_plan(
    body: PlanApproveBody,
    plan_id: str = Path(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    """Gate 1: lock the plan, validate agents & criteria, snapshot Truth, and enqueue execution."""
    workspace, _viewer, err = _resolve_ws(db, body.network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    plan = db.execute(
        select(CollabPlan).where(CollabPlan.id == plan_id, CollabPlan.workspace_id == ws_id)
    ).scalar_one_or_none()
    if not plan:
        return json_response(ResponseCode.NOT_FOUND, "Collab plan not found")
    if plan.status != "draft":
        return json_response(
            ResponseCode.CONFLICT,
            f"Plan is already in status '{plan.status}'",
            data={"error_code": "INVALID_PLAN_STATE", "status": plan.status},
        )

    items = db.execute(
        select(CollabWorkItem)
        .where(CollabWorkItem.plan_id == plan.id)
        .order_by(CollabWorkItem.position.asc())
    ).scalars().all()
    if not items:
        return json_response(
            ResponseCode.UNPROCESSABLE,
            "Plan must contain at least one work item before approval",
            data={"error_code": "EMPTY_WORK_ITEMS"},
        )

    members = _active_members_by_name(db, ws_id)
    offline_agents: List[str] = []
    for wi in items:
        if not (wi.acceptance_criteria or []):
            return json_response(
                ResponseCode.UNPROCESSABLE,
                f"Work item '{wi.title}' requires at least one acceptance criterion",
                data={"error_code": "MISSING_ACCEPTANCE_CRITERIA", "work_item_id": wi.id},
            )
        if wi.executor_agent not in members:
            return json_response(
                ResponseCode.FORBIDDEN,
                f"Executor agent '{wi.executor_agent}' does not belong to this project",
                data={"error_code": "AGENT_OUT_OF_PROJECT", "agent": wi.executor_agent},
            )
        if not _member_is_online(members[wi.executor_agent]):
            offline_agents.append(wi.executor_agent)

        if wi.reviewer_agent:
            if wi.reviewer_agent == wi.executor_agent:
                return json_response(
                    ResponseCode.UNPROCESSABLE,
                    f"Reviewer agent must be independent from executor '{wi.executor_agent}'",
                    data={"error_code": "REVIEWER_MUST_BE_INDEPENDENT", "work_item_id": wi.id},
                )
            if wi.reviewer_agent not in members:
                return json_response(
                    ResponseCode.FORBIDDEN,
                    f"Reviewer agent '{wi.reviewer_agent}' does not belong to this project",
                    data={"error_code": "AGENT_OUT_OF_PROJECT", "agent": wi.reviewer_agent},
                )
            if not _member_is_online(members[wi.reviewer_agent]):
                offline_agents.append(wi.reviewer_agent)
        elif not body.allow_single_agent_without_review:
            return json_response(
                ResponseCode.UNPROCESSABLE,
                f"Work item '{wi.title}' has no independent reviewer; confirm single-agent execution explicitly",
                data={"error_code": "CONFIRM_NO_INDEPENDENT_REVIEW", "work_item_id": wi.id},
            )

    if offline_agents:
        unique_offline = sorted(set(offline_agents))
        return json_response(
            ResponseCode.CONFLICT,
            f"Agent(s) offline: {', '.join(unique_offline)}",
            data={"error_code": "AGENT_OFFLINE", "offline_agents": unique_offline},
        )

    truth_ver = _current_truth_version(db, ws_id)
    plan.truth_snapshot_version = truth_ver
    plan.status = "running"
    plan.updated_at = _now()

    for idx, wi in enumerate(items):
        wi.status = "working" if idx == 0 else "queued"
        wi.updated_at = _now()

    first = items[0]
    first_run = CollabRun(
        plan_id=plan.id,
        work_item_id=first.id,
        workspace_id=ws_id,
        run_kind="execute",
        attempt=1,
        agent_name=first.executor_agent,
        status="queued",
        context_pack_meta={
            "truth_version": truth_ver,
            "input_file_ids": list(first.input_file_ids or []),
            "input_paths": list(first.input_paths or []),
        },
        handoff_payload={
            "handoff_id": f"hof_{uuid.uuid4().hex}",
            "plan_id": plan.id,
            "work_item_id": first.id,
            "intent": "execute",
            "from_principal": f"human:{plan.owner_email}",
            "to_principal": first.executor_agent,
            "acceptance_criteria": list(first.acceptance_criteria or []),
            "rework_count": first.rework_count,
            "rework_limit": first.rework_limit,
        },
    )
    db.add(first_run)
    db.flush()
    dispatch_run(db, workspace, plan, first_run, first)
    _sync_channel_brief(
        db,
        workspace,
        plan.channel_name,
        plan,
        f"Executing '{first.title}' via @{first.executor_agent}",
        owner=first.executor_agent,
    )
    _emit_collab_updated(
        db,
        workspace,
        plan.channel_name,
        {"plan_id": plan.id, "work_item_id": first.id, "kind": "plan_approved", "status": "running"},
    )
    db.commit()
    return success_response(_build_plan_detail(db, workspace, plan))


@router.post("/plans/{plan_id}/cancel")
def cancel_plan(
    body: PlanCancelBody,
    plan_id: str = Path(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, _viewer, err = _resolve_ws(db, body.network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    plan = db.execute(
        select(CollabPlan).where(CollabPlan.id == plan_id, CollabPlan.workspace_id == ws_id)
    ).scalar_one_or_none()
    if not plan:
        return json_response(ResponseCode.NOT_FOUND, "Collab plan not found")
    if plan.status in ("accepted", "cancelled"):
        return json_response(
            ResponseCode.CONFLICT,
            f"Plan is already '{plan.status}'",
            data={"error_code": "INVALID_PLAN_STATE", "status": plan.status},
        )

    items = db.execute(
        select(CollabWorkItem).where(CollabWorkItem.plan_id == plan.id)
    ).scalars().all()
    for wi in items:
        if wi.status not in ("accepted", "cancelled"):
            wi.status = "cancelled"
            wi.updated_at = _now()

    active_runs = db.execute(
        select(CollabRun).where(
            CollabRun.plan_id == plan.id,
            CollabRun.status.in_(["queued", "working"]),
        )
    ).scalars().all()
    stopped_agents: set = set()
    stop_requested_run_ids: List[str] = []
    for run in active_runs:
        if run.status == "working":
            run.status = "stop_requested"
            stop_requested_run_ids.append(run.id)
            if run.agent_name not in stopped_agents:
                _emit_stop_control(db, workspace, run.agent_name, plan.channel_name, run_id=run.id)
                stopped_agents.add(run.agent_name)
        else:
            run.status = "cancelled"
            run.finished_at = _now()

    open_escs = db.execute(
        select(CollabEscalation).where(
            CollabEscalation.plan_id == plan.id,
            CollabEscalation.status == "open",
        )
    ).scalars().all()
    for esc in open_escs:
        esc.status = "dismissed"
        esc.resolved_at = _now()

    plan.status = "cancelled"
    plan.updated_at = _now()
    _emit_collab_updated(
        db,
        workspace,
        plan.channel_name,
        {"plan_id": plan.id, "kind": "plan_cancelled", "status": "cancelled"},
    )
    db.commit()
    detail = _build_plan_detail(db, workspace, plan)
    detail["stop_requested_run_ids"] = stop_requested_run_ids
    return success_response(detail)


# ---------------------------------------------------------------------------
# 3. Work Item versions, retry, stop & Gate 3 acceptance / revision
# ---------------------------------------------------------------------------

@router.get("/work-items/{work_item_id}/versions")
def list_work_item_versions(
    work_item_id: str = Path(...),
    network: str = Query(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, _viewer, err = _resolve_ws(db, network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    wi = db.execute(
        select(CollabWorkItem).where(
            CollabWorkItem.id == work_item_id,
            CollabWorkItem.workspace_id == ws_id,
        )
    ).scalar_one_or_none()
    if not wi:
        return json_response(ResponseCode.NOT_FOUND, "Work item not found")

    runs = db.execute(
        select(CollabRun)
        .where(
            CollabRun.work_item_id == wi.id,
            CollabRun.output_file_id != None,  # noqa: E711
        )
        .order_by(CollabRun.output_version.asc(), CollabRun.started_at.asc())
    ).scalars().all()

    file_ids = [r.output_file_id for r in runs if r.output_file_id]
    files_by_id: Dict[str, FileRecord] = {}
    if file_ids:
        for f in db.execute(select(FileRecord).where(FileRecord.id.in_(file_ids))).scalars().all():
            files_by_id[f.id] = f

    reviews = db.execute(
        select(CollabReview)
        .where(CollabReview.work_item_id == wi.id)
        .order_by(CollabReview.created_at.desc())
    ).scalars().all()
    latest_review_by_ver: Dict[int, CollabReview] = {}
    for rev in reviews:
        if rev.reviewed_version not in latest_review_by_ver:
            latest_review_by_ver[rev.reviewed_version] = rev

    versions = []
    for r in runs:
        f = files_by_id.get(r.output_file_id or "")
        rev = latest_review_by_ver.get(r.output_version or 0)
        versions.append(
            {
                "version": r.output_version,
                "file_id": r.output_file_id,
                "filename": f.filename if f else f"drafts/{wi.plan_id}/{wi.id}/v{r.output_version}.md",
                "created_by_agent": r.agent_name,
                "run_id": r.id,
                "summary": r.summary,
                "assumptions": list(r.assumptions or []),
                "review": (
                    {
                        "id": rev.id,
                        "verdict": rev.verdict,
                        "is_stale": bool(rev.is_stale),
                        "blocking_count": len(rev.blocking_issues or []),
                        "reviewer_agent": rev.reviewer_agent,
                    }
                    if rev
                    else None
                ),
            }
        )
    return success_response({"work_item_id": wi.id, "versions": versions})


@router.post("/work-items/{work_item_id}/retry")
def retry_work_item(
    body: WorkItemActionBody,
    work_item_id: str = Path(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, _viewer, err = _resolve_ws(db, body.network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    wi = db.execute(
        select(CollabWorkItem).where(
            CollabWorkItem.id == work_item_id,
            CollabWorkItem.workspace_id == ws_id,
        )
    ).scalar_one_or_none()
    if not wi:
        return json_response(ResponseCode.NOT_FOUND, "Work item not found")
    if wi.status not in ("failed", "cancelled", "needs_human"):
        return json_response(
            ResponseCode.CONFLICT,
            f"Work item in status '{wi.status}' cannot be retried",
            data={"error_code": "INVALID_WORK_ITEM_STATE", "status": wi.status},
        )
    plan = db.execute(select(CollabPlan).where(CollabPlan.id == wi.plan_id)).scalar_one()
    members = _active_members_by_name(db, ws_id)
    if wi.executor_agent not in members or not _member_is_online(members[wi.executor_agent]):
        return json_response(
            ResponseCode.CONFLICT,
            f"Executor agent '{wi.executor_agent}' is offline",
            data={"error_code": "AGENT_OFFLINE", "offline_agents": [wi.executor_agent]},
        )

    prior_count = db.execute(
        select(func.count(CollabRun.id)).where(
            CollabRun.work_item_id == wi.id,
            CollabRun.run_kind.in_(["execute", "revise"]),
        )
    ).scalar_one()
    run_kind = "revise" if wi.latest_draft_version > 0 else "execute"
    new_run = CollabRun(
        plan_id=plan.id,
        work_item_id=wi.id,
        workspace_id=ws_id,
        run_kind=run_kind,
        attempt=int(prior_count or 0) + 1,
        agent_name=wi.executor_agent,
        status="queued",
        context_pack_meta={"truth_version": _current_truth_version(db, ws_id)},
    )
    db.add(new_run)
    db.flush()
    dispatch_run(db, workspace, plan, new_run, wi)
    wi.status = "revising" if run_kind == "revise" else "working"
    wi.updated_at = _now()
    plan.status = "running"
    plan.updated_at = _now()
    _emit_collab_updated(
        db,
        workspace,
        plan.channel_name,
        {"plan_id": plan.id, "work_item_id": wi.id, "kind": "work_item_retried", "status": wi.status},
    )
    db.commit()
    return success_response({"run": _ser_run(new_run), "work_item_status": wi.status})


@router.post("/work-items/{work_item_id}/stop")
def stop_work_item(
    body: WorkItemActionBody,
    work_item_id: str = Path(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, _viewer, err = _resolve_ws(db, body.network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    wi = db.execute(
        select(CollabWorkItem).where(
            CollabWorkItem.id == work_item_id,
            CollabWorkItem.workspace_id == ws_id,
        )
    ).scalar_one_or_none()
    if not wi:
        return json_response(ResponseCode.NOT_FOUND, "Work item not found")
    plan = db.execute(select(CollabPlan).where(CollabPlan.id == wi.plan_id)).scalar_one()

    active_run = db.execute(
        select(CollabRun)
        .where(
            CollabRun.work_item_id == wi.id,
            CollabRun.status.in_(["queued", "working"]),
        )
        .order_by(CollabRun.started_at.desc())
        .limit(1)
    ).scalar_one_or_none()
    if not active_run:
        return json_response(
            ResponseCode.CONFLICT,
            "No active run to stop for this work item",
            data={"error_code": "NO_ACTIVE_RUN"},
        )

    if active_run.status == "working":
        active_run.status = "stop_requested"
        _emit_stop_control(db, workspace, active_run.agent_name, plan.channel_name, run_id=active_run.id)
    else:
        active_run.status = "cancelled"
        active_run.finished_at = _now()
    db.commit()
    return success_response(
        {
            "run_id": active_run.id,
            "agent_name": active_run.agent_name,
            "status": active_run.status,
            "scope": "channel",
        }
    )


@router.post("/plans/{plan_id}/accept")
def accept_plan(
    body: PlanAcceptBody,
    plan_id: str = Path(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    """Gate 3: Human accepts final deliverables and optionally commits truth entries."""
    workspace, viewer, err = _resolve_ws(db, body.network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    plan = db.execute(
        select(CollabPlan).where(CollabPlan.id == plan_id, CollabPlan.workspace_id == ws_id)
    ).scalar_one_or_none()
    if not plan:
        return json_response(ResponseCode.NOT_FOUND, "Collab plan not found")
    if plan.status != "ready_for_acceptance":
        return json_response(
            ResponseCode.CONFLICT,
            f"Plan must be 'ready_for_acceptance' before acceptance (current: '{plan.status}')",
            data={"error_code": "INVALID_PLAN_STATE", "status": plan.status},
        )

    try:
        export_path = _validate_relative_export_path(body.export_relative_path)
    except ValueError as exc:
        return json_response(
            ResponseCode.BAD_REQUEST,
            str(exc),
            data={"error_code": "INVALID_EXPORT_PATH"},
        )

    items = db.execute(
        select(CollabWorkItem)
        .where(CollabWorkItem.plan_id == plan.id)
        .order_by(CollabWorkItem.position.asc())
    ).scalars().all()
    chosen_item: Optional[CollabWorkItem] = None
    if body.work_item_id:
        chosen_item = next((i for i in items if i.id == body.work_item_id), None)
        if not chosen_item:
            return json_response(ResponseCode.NOT_FOUND, "Specified work item not found in plan")
    elif items:
        chosen_item = items[-1]

    for wi in items:
        if wi.status != "cancelled":
            wi.status = "accepted"
            wi.updated_at = _now()

    plan.final_artifact_file_id = chosen_item.latest_draft_file_id if chosen_item else None
    plan.exported_relative_path = export_path
    plan.status = "accepted"
    plan.updated_at = _now()

    committed_truths: List[Dict[str, Any]] = []
    truth_ver = _current_truth_version(db, ws_id)
    actor = _actor_id(viewer)
    for t_in in body.truth_entries_to_commit:
        if t_in.kind not in TRUTH_KINDS:
            return json_response(ResponseCode.BAD_REQUEST, f"Invalid truth kind: {t_in.kind}")
        if t_in.supersedes_id:
            old = db.execute(
                select(ProjectTruthEntry).where(
                    ProjectTruthEntry.id == t_in.supersedes_id,
                    ProjectTruthEntry.workspace_id == ws_id,
                )
            ).scalar_one_or_none()
            if old:
                old.status = "superseded"
                old.updated_at = _now()
        truth_ver += 1
        row = ProjectTruthEntry(
            workspace_id=ws_id,
            kind=t_in.kind,
            title=t_in.title.strip(),
            content=t_in.content.strip(),
            status="active",
            version=truth_ver,
            supersedes_id=t_in.supersedes_id,
            source_plan_id=plan.id,
            confirmed_by=actor,
            confirmed_at=_now(),
        )
        db.add(row)
        db.flush()
        committed_truths.append(_ser_truth(row))

    _sync_channel_brief(db, workspace, plan.channel_name, plan, "Plan accepted and completed.")
    _emit_collab_updated(
        db,
        workspace,
        plan.channel_name,
        {"plan_id": plan.id, "kind": "plan_accepted", "status": "accepted"},
    )
    db.commit()
    detail = _build_plan_detail(db, workspace, plan)
    detail["committed_truth_entries"] = committed_truths
    return success_response(detail)


@router.post("/plans/{plan_id}/request-revision")
def request_revision(
    body: PlanRevisionBody,
    plan_id: str = Path(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    """Gate 3: Human requests revisions on the existing plan & version chain."""
    workspace, _viewer, err = _resolve_ws(db, body.network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    plan = db.execute(
        select(CollabPlan).where(CollabPlan.id == plan_id, CollabPlan.workspace_id == ws_id)
    ).scalar_one_or_none()
    if not plan:
        return json_response(ResponseCode.NOT_FOUND, "Collab plan not found")
    if plan.status not in ("ready_for_acceptance", "needs_human"):
        return json_response(
            ResponseCode.CONFLICT,
            f"Cannot request revision when plan status is '{plan.status}'",
            data={"error_code": "INVALID_PLAN_STATE", "status": plan.status},
        )

    wi = db.execute(
        select(CollabWorkItem).where(
            CollabWorkItem.id == body.work_item_id,
            CollabWorkItem.plan_id == plan.id,
        )
    ).scalar_one_or_none()
    if not wi:
        return json_response(ResponseCode.NOT_FOUND, "Work item not found in plan")

    # Mark all prior reviews for this work item as stale so UI shows '需复验'.
    prior_reviews = db.execute(
        select(CollabReview).where(CollabReview.work_item_id == wi.id, CollabReview.is_stale == False)  # noqa: E712
    ).scalars().all()
    for rev in prior_reviews:
        rev.is_stale = True

    if body.reset_rework_budget:
        wi.rework_count = 0
    wi.status = "revising"
    wi.updated_at = _now()
    plan.status = "running"
    plan.updated_at = _now()

    prior_count = db.execute(
        select(func.count(CollabRun.id)).where(
            CollabRun.work_item_id == wi.id,
            CollabRun.run_kind.in_(["execute", "revise"]),
        )
    ).scalar_one()
    revise_run = CollabRun(
        plan_id=plan.id,
        work_item_id=wi.id,
        workspace_id=ws_id,
        run_kind="revise",
        attempt=int(prior_count or 0) + 1,
        agent_name=wi.executor_agent,
        status="queued",
        handoff_payload={
            "handoff_id": f"hof_{uuid.uuid4().hex}",
            "plan_id": plan.id,
            "work_item_id": wi.id,
            "intent": "revise",
            "from_principal": f"human:{plan.owner_email}",
            "to_principal": wi.executor_agent,
            "human_feedback": body.feedback.strip(),
            "failed_criteria_ids": list(body.failed_criteria_ids or []),
            "rework_count": wi.rework_count,
            "rework_limit": wi.rework_limit,
        },
        context_pack_meta={"truth_version": _current_truth_version(db, ws_id)},
    )
    db.add(revise_run)
    db.flush()
    dispatch_run(db, workspace, plan, revise_run, wi)
    _emit_collab_updated(
        db,
        workspace,
        plan.channel_name,
        {"plan_id": plan.id, "work_item_id": wi.id, "kind": "revision_requested", "status": "running"},
    )
    db.commit()
    return success_response(_build_plan_detail(db, workspace, plan))


# ---------------------------------------------------------------------------
# 4. Gate 2 Escalations
# ---------------------------------------------------------------------------

@router.get("/escalations")
def list_escalations(
    network: str = Query(...),
    status: str = Query("open"),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    workspace, _viewer, err = _resolve_ws(db, network, x_workspace_token, authorization)
    if err:
        return err
    ws_id = str(workspace.id)
    stmt = select(CollabEscalation).where(CollabEscalation.workspace_id == ws_id)
    if status != "all":
        stmt = stmt.where(CollabEscalation.status == status)
    rows = db.execute(stmt.order_by(CollabEscalation.created_at.asc())).scalars().all()
    return success_response(
        {
            "open_count": sum(1 for r in rows if r.status == "open") if status == "all" else len(rows),
            "escalations": [_ser_escalation(r) for r in rows],
        }
    )


@router.post("/escalations/{escalation_id}/resolve")
def resolve_escalation(
    body: EscalationResolveBody,
    escalation_id: str = Path(...),
    db: Session = Depends(get_db),
    x_workspace_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
):
    """Gate 2: Resolve a conflict/permission/rework_exceeded/error escalation and resume work."""
    workspace, viewer, err = _resolve_ws(db, body.network, x_workspace_token, authorization)
    if err:
        return err
    if body.action not in ESCALATION_ACTIONS:
        return json_response(ResponseCode.BAD_REQUEST, f"Invalid escalation action: {body.action}")

    ws_id = str(workspace.id)
    esc = db.execute(
        select(CollabEscalation).where(
            CollabEscalation.id == escalation_id,
            CollabEscalation.workspace_id == ws_id,
        )
    ).scalar_one_or_none()
    if not esc:
        return json_response(ResponseCode.NOT_FOUND, "Escalation not found")
    if esc.status != "open":
        return json_response(
            ResponseCode.CONFLICT,
            f"Escalation is already '{esc.status}'",
            data={"error_code": "ESCALATION_ALREADY_RESOLVED", "status": esc.status},
        )

    plan = db.execute(select(CollabPlan).where(CollabPlan.id == esc.plan_id)).scalar_one()
    wi = (
        db.execute(select(CollabWorkItem).where(CollabWorkItem.id == esc.work_item_id)).scalar_one_or_none()
        if esc.work_item_id
        else None
    )

    if body.action == "reassign":
        if not body.new_agent:
            return json_response(ResponseCode.BAD_REQUEST, "new_agent is required for reassign")
        members = _active_members_by_name(db, ws_id)
        if body.new_agent not in members:
            return json_response(
                ResponseCode.FORBIDDEN,
                f"Agent '{body.new_agent}' does not belong to this project",
                data={"error_code": "AGENT_OUT_OF_PROJECT", "agent": body.new_agent},
            )
        if not _member_is_online(members[body.new_agent]):
            return json_response(
                ResponseCode.CONFLICT,
                f"Agent '{body.new_agent}' is offline",
                data={"error_code": "AGENT_OFFLINE", "offline_agents": [body.new_agent]},
            )
        if wi:
            wi.executor_agent = body.new_agent

    committed_truth = None
    if body.write_to_truth:
        t_in = body.truth_entry
        if t_in is None:
            if not (body.directive and body.directive.strip()):
                return json_response(
                    ResponseCode.BAD_REQUEST,
                    "truth_entry or directive is required when write_to_truth is true",
                )
            t_in = TruthCommitItem(
                kind="decision",
                title=esc.title[:120],
                content=body.directive.strip(),
            )
        if t_in.kind not in TRUTH_KINDS:
            return json_response(ResponseCode.BAD_REQUEST, f"Invalid truth kind: {t_in.kind}")
        next_ver = _current_truth_version(db, ws_id) + 1
        truth_row = ProjectTruthEntry(
            workspace_id=ws_id,
            kind=t_in.kind,
            title=t_in.title.strip(),
            content=t_in.content.strip(),
            status="active",
            version=next_ver,
            supersedes_id=t_in.supersedes_id,
            source_plan_id=plan.id,
            confirmed_by=_actor_id(viewer),
            confirmed_at=_now(),
        )
        db.add(truth_row)
        db.flush()
        committed_truth = _ser_truth(truth_row)

    esc.status = "resolved"
    esc.resolved_by = _actor_id(viewer)
    esc.resolved_at = _now()
    esc.resolution = {
        "action": body.action,
        "option_id": body.option_id,
        "directive": body.directive.strip() if body.directive else None,
        "new_agent": body.new_agent,
        "write_to_truth": body.write_to_truth,
    }

    resumed_run = None
    if wi is not None:
        wi.status = "revising" if wi.latest_draft_version > 0 else "working"
        wi.updated_at = _now()
        prior_count = db.execute(
            select(func.count(CollabRun.id)).where(
                CollabRun.work_item_id == wi.id,
                CollabRun.run_kind.in_(["execute", "revise"]),
            )
        ).scalar_one()
        resumed_run = CollabRun(
            plan_id=plan.id,
            work_item_id=wi.id,
            workspace_id=ws_id,
            run_kind="revise" if wi.latest_draft_version > 0 else "execute",
            attempt=int(prior_count or 0) + 1,
            agent_name=wi.executor_agent,
            status="queued",
            handoff_payload={
                "handoff_id": f"hof_{uuid.uuid4().hex}",
                "plan_id": plan.id,
                "work_item_id": wi.id,
                "intent": "revise" if wi.latest_draft_version > 0 else "execute",
                "escalation_resolution": esc.resolution,
            },
            context_pack_meta={"truth_version": _current_truth_version(db, ws_id)},
        )
        db.add(resumed_run)
        db.flush()
        dispatch_run(db, workspace, plan, resumed_run, wi)

    remaining_open = db.execute(
        select(func.count(CollabEscalation.id)).where(
            CollabEscalation.plan_id == plan.id,
            CollabEscalation.status == "open",
            CollabEscalation.id != esc.id,
        )
    ).scalar_one()
    if int(remaining_open or 0) == 0 and plan.status == "needs_human":
        plan.status = "running"
        plan.updated_at = _now()

    _emit_collab_updated(
        db,
        workspace,
        plan.channel_name,
        {"plan_id": plan.id, "work_item_id": esc.work_item_id, "escalation_id": esc.id, "kind": "escalation_resolved", "status": plan.status},
    )
    db.commit()
    return success_response(
        {
            "escalation": _ser_escalation(esc),
            "committed_truth_entry": committed_truth,
            "resumed_run": _ser_run(resumed_run) if resumed_run else None,
            "plan_status": plan.status,
        }
    )
