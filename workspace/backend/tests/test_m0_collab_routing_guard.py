# -*- coding: utf-8 -*-
"""M0 routing guard tests for Collab V2 isolated dispatch and replies."""

from datetime import datetime, timezone

import pytest

from app.models import Channel, ChannelMember, WorkspaceMember


@pytest.fixture
def collab_workspace(client, db):
    ws_resp = client.post("/v1/workspaces", json={"name": "Collab Guard Workspace"})
    assert ws_resp.status_code == 200, ws_resp.text
    ws = ws_resp.json()["data"]
    ws_id = ws["workspaceId"]
    token = ws["token"]
    now = datetime.now(timezone.utc)
    for name in ("agent-alpha", "agent-beta"):
        db.add(
            WorkspaceMember(
                workspace_id=ws_id,
                agent_name=name,
                role="member",
                status="online",
                last_heartbeat=now,
            )
        )
    ch = Channel(workspace_id=ws_id, name="session-collab-guard", status="active")
    db.add(ch)
    db.flush()
    for name in ("agent-alpha", "agent-beta"):
        db.add(ChannelMember(channel_id=ch.id, agent_name=name))
    db.commit()
    return {"id": ws_id, "token": token, "channel": ch}


def _post(client, ws, source, content, *, metadata=None, message_type="chat"):
    response = client.post(
        "/v1/events",
        headers={"X-Workspace-Token": ws["token"]},
        json={
            "network": ws["id"],
            "type": "workspace.message.posted",
            "source": source,
            "target": f"channel/{ws['channel'].name}",
            "payload": {"content": content, "message_type": message_type},
            "metadata": metadata or {},
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]["metadata"]


def test_collab_agent_reply_never_wakes_other_agents_via_mentions(client, collab_workspace, db):
    """An agent reply carrying metadata.collab must not trigger free-chat @mention handoffs."""
    collab_workspace["channel"].master_agent = "agent-alpha"
    db.commit()

    meta = _post(
        client,
        collab_workspace,
        "openagents:agent-beta",
        "@agent-alpha please check this draft and also ask @agent-alpha",
        metadata={"collab": {"plan_id": "pln_1", "work_item_id": "wi_1", "run_id": "run_1"}},
    )
    assert meta["target_agents"] == ["__no_response__"]


def test_collab_system_dispatch_targets_only_declared_known_agent(client, collab_workspace, db):
    """system:collab dispatches honor declared target_agents and join the target to the channel."""
    ch = collab_workspace["channel"]
    db.query(ChannelMember).filter(
        ChannelMember.channel_id == ch.id,
        ChannelMember.agent_name == "agent-beta",
    ).delete()
    db.commit()

    meta = _post(
        client,
        collab_workspace,
        "system:collab",
        "Execute work item; ignore @agent-alpha in text.",
        message_type="collab_dispatch",
        metadata={
            "target_agents": ["agent-beta", "unknown-agent"],
            "collab": {
                "plan_id": "pln_1",
                "work_item_id": "wi_1",
                "run_id": "run_1",
                "suppress_mention_routing": True,
                "isolate_session_context": True,
            },
        },
    )
    assert meta["target_agents"] == ["agent-beta"]

    members = {
        row.agent_name
        for row in db.query(ChannelMember).filter(ChannelMember.channel_id == ch.id).all()
    }
    assert "agent-beta" in members


def test_collab_human_note_with_suppress_flag_does_not_wake_agents(client, collab_workspace):
    """A human message tagged with collab.suppress_mention_routing never wakes mentioned agents."""
    meta = _post(
        client,
        collab_workspace,
        "human:local@localhost",
        "@agent-alpha note for record only",
        metadata={"collab": {"plan_id": "pln_1", "suppress_mention_routing": True}},
    )
    assert meta["target_agents"] == ["__no_response__"]
