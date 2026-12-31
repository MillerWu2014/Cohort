# -*- coding: utf-8 -*-
"""Local projects, opened with no login and no pairing code."""

import secrets
from pathlib import Path
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel
from sqlalchemy import or_, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.database import get_db
from app.models import Channel, EventRecord, NodePairingCode, User, Workspace, WorkspaceMembership
from app.response import ResponseCode, json_response, success_response
from app.routers.nodes import PAIRING_TTL, format_pairing_code, generate_pairing_code

router = APIRouter(prefix="/v1/local", tags=["Local project"])

LOCAL_EMAIL = "local@localhost"
LOCAL_SLUG = "project"
LOCAL_TOKEN = "local-project"


class LocalProjectBody(BaseModel):
    name: str = ""
    directory: str = ""


class LocalProjectDirectory(BaseModel):
    directory: str = ""
    name: Optional[str] = None


class LocalPairBody(BaseModel):
    slug: Optional[str] = None


def _local_request(request: Request):
    host = request.client.host if request.client else ""
    if host not in ("127.0.0.1", "::1"):
        return json_response(ResponseCode.FORBIDDEN, "Local projects are only available on this computer")
    return None


def _user(db: Session) -> User:
    user = db.execute(select(User).where(User.email == LOCAL_EMAIL)).scalar_one_or_none()
    if user is None:
        user = User(
            email=LOCAL_EMAIL,
            display_name="Local",
            email_verified_at=datetime.now(timezone.utc),
        )
        db.add(user)
        db.flush()
    return user


def _own(db: Session, user: User, workspace: Workspace) -> None:
    membership = db.execute(
        select(WorkspaceMembership).where(
            WorkspaceMembership.workspace_id == workspace.id,
            WorkspaceMembership.user_id == user.id,
        )
    ).scalar_one_or_none()
    if membership is None:
        db.add(WorkspaceMembership(workspace_id=workspace.id, user_id=user.id, role="owner"))
        db.flush()


def _active(db: Session, user: User) -> list[Workspace]:
    return list(db.execute(
        select(Workspace)
        .join(WorkspaceMembership, WorkspaceMembership.workspace_id == Workspace.id)
        .where(WorkspaceMembership.user_id == user.id, Workspace.status != "deleted")
        .order_by(Workspace.slug)
    ).scalars().all())


def _ensure_default(db: Session, user: User) -> Workspace:
    rows = _active(db, user)
    if rows:
        chosen = next((row for row in rows if row.slug == LOCAL_SLUG), rows[0])
        _own(db, user, chosen)
        return chosen
    workspace = db.execute(
        select(Workspace).where(Workspace.slug == LOCAL_SLUG)
    ).scalar_one_or_none()
    if workspace is None:
        workspace = Workspace(
            slug=LOCAL_SLUG,
            name="Project",
            creator_email=LOCAL_EMAIL,
            password_hash=LOCAL_TOKEN,
            require_login=False,
            settings={"local_project": True},
            status="active",
        )
        db.add(workspace)
        db.flush()
    else:
        workspace.status = "active"
        workspace.name = "Project"
        workspace.settings = {"local_project": True}
        flag_modified(workspace, "settings")
    _own(db, user, workspace)
    return workspace


def _directory(workspace: Workspace) -> str:
    settings = workspace.settings if isinstance(workspace.settings, dict) else {}
    value = settings.get("directory")
    return value.strip() if isinstance(value, str) else ""


def _checked_directory(value: str):
    directory = value.strip()
    if not directory or len(directory) > 4096 or "\x00" in directory or not Path(directory).is_absolute():
        return None
    return directory


def _payload(workspace: Workspace) -> dict:
    return {
        "slug": workspace.slug,
        "name": workspace.name or "Project",
        "token": workspace.password_hash or LOCAL_TOKEN,
        "directory": _directory(workspace),
    }


def _projects(db: Session, user: User) -> list[Workspace]:
    _ensure_default(db, user)
    return _active(db, user)


@router.get("/project")
def get_local_project(db: Session = Depends(get_db)):
    """Return the default local project, creating it on first open."""
    from app.services.local_members import share_local_project_agents
    user = _user(db)
    workspace = _ensure_default(db, user)
    share_local_project_agents(db, workspace)
    db.commit()
    return success_response(_payload(workspace))


@router.get("/projects")
def list_local_projects(request: Request, db: Session = Depends(get_db)):
    denied = _local_request(request)
    if denied:
        return denied
    from app.services.local_members import share_local_project_agents
    user = _user(db)
    rows = _projects(db, user)
    for row in rows:
        share_local_project_agents(db, row)
    db.commit()
    return success_response([_payload(row) for row in rows])


@router.post("/projects")
def create_local_project(body: LocalProjectBody, request: Request, db: Session = Depends(get_db)):
    denied = _local_request(request)
    if denied:
        return denied
    name = body.name.strip()
    if not name or len(name) > 80:
        return json_response(ResponseCode.BAD_REQUEST, "Project name is required")
    directory = _checked_directory(body.directory) if body.directory.strip() else ""
    if body.directory.strip() and not directory:
        return json_response(ResponseCode.BAD_REQUEST, "Project folder is invalid")
    user = _user(db)
    settings = {"local_project": True}
    if directory:
        settings["directory"] = directory
    workspace = Workspace(
        slug=secrets.token_hex(4),
        name=name,
        creator_email=LOCAL_EMAIL,
        password_hash=secrets.token_urlsafe(32),
        require_login=False,
        settings=settings,
        status="active",
    )
    db.add(workspace)
    db.flush()
    _own(db, user, workspace)
    db.commit()
    return success_response(_payload(workspace))


@router.patch("/projects/{slug}")
def update_local_project_directory(slug: str, body: LocalProjectDirectory, request: Request, db: Session = Depends(get_db)):
    """The project's folder. An agent joined to the project runs its sessions here."""
    denied = _local_request(request)
    if denied:
        return denied
    directory = _checked_directory(body.directory)
    if not directory:
        return json_response(ResponseCode.BAD_REQUEST, "Project folder is invalid")
    user = _user(db)
    workspace = next((row for row in _projects(db, user) if row.slug == slug), None)
    if workspace is None:
        return json_response(ResponseCode.NOT_FOUND, "Project not found")
    if body.name is not None:
        name = body.name.strip()
        if not name or len(name) > 80:
            return json_response(ResponseCode.BAD_REQUEST, "Project name is required")
        workspace.name = name
    settings = dict(workspace.settings or {})
    settings["directory"] = directory
    workspace.settings = settings
    flag_modified(workspace, "settings")
    db.commit()
    return success_response(_payload(workspace))


@router.delete("/projects/{slug}")
def delete_local_project(slug: str, request: Request, db: Session = Depends(get_db)):
    """Remove a project from this app. The folder on disk stays where it is."""
    denied = _local_request(request)
    if denied:
        return denied
    user = _user(db)
    workspace = next((row for row in _projects(db, user) if row.slug == slug), None)
    if workspace is None:
        return json_response(ResponseCode.NOT_FOUND, "Project not found")
    workspace.status = "deleted"
    db.commit()
    return success_response({"slug": slug, "status": "deleted"})


@router.post("/pair")
def pair_local_project(body: LocalPairBody, request: Request, db: Session = Depends(get_db)):
    """Mint a one-time code for this computer and return it. The launcher redeems it itself."""
    denied = _local_request(request)
    if denied:
        return denied
    user = _user(db)
    slug = (body.slug or LOCAL_SLUG).strip()
    rows = _projects(db, user)
    workspace = next((row for row in rows if row.slug == slug), None)
    if workspace is None:
        return json_response(ResponseCode.NOT_FOUND, "Project not found")
    code = generate_pairing_code()
    db.add(NodePairingCode(
        code=code,
        workspace_id=workspace.id,
        created_by=LOCAL_EMAIL,
        expires_at=datetime.now(timezone.utc) + PAIRING_TTL,
    ))
    db.commit()
    return success_response({
        "code": format_pairing_code(code),
        "slug": workspace.slug,
        "name": workspace.name or "Project",
    })


@router.get("/search")
def search_local_messages(
    request: Request,
    q: str = Query("", description="Search text in chat messages"),
    scope: str = Query("all", description="all | projects | conversations"),
    project: Optional[str] = Query(None, description="Optional project slug filter"),
    limit: int = Query(30, ge=1, le=100),
    db: Session = Depends(get_db),
):
    """Search chat messages across active local projects and free conversations."""
    denied = _local_request(request)
    if denied:
        return denied

    query_text = q.strip()
    if not query_text:
        return success_response({"query": "", "messages": []})

    user = _user(db)
    workspaces = _projects(db, user)
    if project:
        workspaces = [w for w in workspaces if w.slug == project]
    elif scope == "projects":
        workspaces = [w for w in workspaces if _directory(w)]
    elif scope == "conversations":
        workspaces = [w for w in workspaces if not _directory(w)]

    if not workspaces:
        return success_response({"query": query_text, "messages": []})

    ws_by_id = {w.id: w for w in workspaces}
    channels = db.execute(
        select(Channel).where(
            Channel.workspace_id.in_(list(ws_by_id.keys())),
            or_(Channel.status.is_(None), Channel.status.notin_(("archived", "deleted"))),
        )
    ).scalars().all()
    channel_by_key = {(c.workspace_id, c.name): c for c in channels}
    if not channel_by_key:
        return success_response({"query": query_text, "messages": []})

    escaped = (
        query_text.replace("\\", "\\\\")
        .replace("%", "\\%")
        .replace("_", "\\_")
    )
    message_type = EventRecord.payload["message_type"].as_string()
    stmt = (
        select(EventRecord)
        .where(
            EventRecord.network_id.in_(list(ws_by_id.keys())),
            EventRecord.type.startswith("workspace.message"),
            EventRecord.target.startswith("channel/"),
            or_(
                message_type.is_(None),
                message_type.notin_(("thinking", "status", "todos")),
            ),
            EventRecord.payload["content"].as_string().ilike(
                f"%{escaped}%", escape="\\"
            ),
        )
        .order_by(EventRecord.timestamp.desc(), EventRecord.id.desc())
        .limit(limit * 4)
    )
    active_targets = list({f"channel/{c.name}" for c in channels})
    if len(active_targets) <= 500:
        stmt = stmt.where(EventRecord.target.in_(active_targets))

    rows = db.execute(stmt).scalars().all()
    hits = []
    for row in rows:
        ch_name = row.target[len("channel/"):] if row.target.startswith("channel/") else row.target
        ch = channel_by_key.get((row.network_id, ch_name))
        ws = ws_by_id.get(row.network_id)
        if ch is None or ws is None:
            continue
        meta = row.metadata_ if isinstance(row.metadata_, dict) else {}
        if meta.get("recalled") or meta.get("routing_assignment"):
            continue
        payload = row.payload if isinstance(row.payload, dict) else {}
        content = payload.get("content")
        if not isinstance(content, str) or not content.strip():
            continue
        sender_type = payload.get("sender_type") or (
            "human" if (row.source or "").startswith("human:") else "agent"
        )
        sender_name = payload.get("sender_name") or (
            (row.source or "").split(":", 1)[-1]
        )
        hits.append({
            "projectSlug": ws.slug,
            "projectName": ws.name or "Project",
            "projectDirectory": _directory(ws),
            "channel": ch.name,
            "channelTitle": ch.title or ch.name,
            "messageId": row.id,
            "senderName": sender_name,
            "senderType": sender_type,
            "content": content,
            "timestamp": row.timestamp,
        })
        if len(hits) >= limit:
            break

    return success_response({"query": query_text, "messages": hits})
