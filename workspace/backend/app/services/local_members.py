"""A person who joined one local project from another computer.

The invite link carries a one-time code, never the project token. Accepting it
with a display name stores a member credential here. That credential is the
only thing the other computer sends, and it grants the invited role in this
one project.

SQLite only. The hosted database keeps using signed-in accounts.
"""

from collections.abc import Iterable
import os
import secrets
import socket
from urllib.parse import urlencode

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.models import User, Workspace


def is_local_project(workspace: Workspace | None) -> bool:
    return bool(
        workspace is not None
        and isinstance(workspace.settings, dict)
        and workspace.settings.get("local_project") is True
    )


def share_local_project_agents(
    db: Session,
    workspace: Workspace | None,
    agent_names: Iterable[str] | None = None,
) -> None:
    """Grant every member of a local project read+act access to its agents."""
    if not is_local_project(workspace):
        return
    from app.models import WorkspaceMember
    from app.services.access_model import create_grant, get_or_create_builtin_groups
    from app.services.personal_assistant import is_yumi

    if agent_names is None:
        names = list(db.execute(
            select(WorkspaceMember.agent_name).where(
                WorkspaceMember.workspace_id == workspace.id,
                WorkspaceMember.status != "removed",
            )
        ).scalars().all())
    else:
        names = [name for name in agent_names if name]
    if not names:
        return
    groups = get_or_create_builtin_groups(db, str(workspace.id))
    everyone = groups.get("everyone")
    if everyone is None:
        return
    for name in names:
        if is_yumi(db, str(workspace.id), name):
            continue
        create_grant(
            db,
            str(workspace.id),
            resource_kind="agent",
            resource_id=name,
            grantee_kind="group",
            grantee_id=everyone.id,
            rights=["read", "act"],
            granted_by="system:local_project",
        )


def _sqlite(db: Session) -> bool:
    bind = db.get_bind()
    return bind is not None and bind.dialect.name == "sqlite"


def ensure(db: Session) -> None:
    if not _sqlite(db):
        return
    db.execute(text(
        """
        CREATE TABLE IF NOT EXISTS local_member_credentials (
            token TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            role TEXT NOT NULL,
            display_name TEXT NOT NULL
        )
        """
    ))
    db.flush()


def clean_display_name(raw: str | None) -> str | None:
    name = (raw or "").strip()
    if not name or len(name) > 80 or any(ord(ch) < 32 for ch in name):
        return None
    return name


def issue(db: Session, workspace_id: str, user_id: str, role: str, display_name: str) -> str:
    ensure(db)
    token = secrets.token_urlsafe(32)
    db.execute(
        text(
            """
            INSERT INTO local_member_credentials
                (token, workspace_id, user_id, role, display_name)
            VALUES
                (:token, :workspace_id, :user_id, :role, :display_name)
            """
        ),
        {
            "token": token,
            "workspace_id": workspace_id,
            "user_id": user_id,
            "role": role,
            "display_name": display_name,
        },
    )
    db.flush()
    return token


def user_for_token(db: Session, token: str) -> User | None:
    if not token or not _sqlite(db):
        return None
    ensure(db)
    row = db.execute(
        text("SELECT user_id FROM local_member_credentials WHERE token = :token"),
        {"token": token},
    ).first()
    if row is None:
        return None
    return db.get(User, row[0])


def role_for_token(db: Session, workspace_id: str, token: str) -> str | None:
    if not token or not _sqlite(db):
        return None
    ensure(db)
    row = db.execute(
        text(
            """
            SELECT role FROM local_member_credentials
            WHERE token = :token AND workspace_id = :workspace_id
            """
        ),
        {"token": token, "workspace_id": workspace_id},
    ).first()
    return row[0] if row else None


def token_known(db: Session, token: str) -> bool:
    if not token or not _sqlite(db):
        return False
    ensure(db)
    row = db.execute(
        text("SELECT 1 FROM local_member_credentials WHERE token = :token"),
        {"token": token},
    ).first()
    return row is not None


def lan_host() -> str:
    """The address another computer on this network can use. No packet is sent."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("192.0.2.1", 9))
        ip = sock.getsockname()[0]
        return ip or "127.0.0.1"
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


def project_join_url(token: str) -> str:
    port = os.environ.get("LOCAL_WORKSPACE_PORT", "18765")
    scheme = os.environ.get("LOCAL_APP_SCHEME", "agentteams")
    query = urlencode({"host": lan_host(), "port": port, "code": token})
    return f"{scheme}://join?{query}"
