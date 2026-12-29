"""Another computer joins one project with an invite, not the project token."""

from fastapi.testclient import TestClient

from app.main import app


def test_named_join_from_the_network(monkeypatch):
    monkeypatch.setenv("LOCAL_LAN_GUARD", "1")
    local = TestClient(app, client=("127.0.0.1", 50000))
    remote = TestClient(app, client=("192.0.2.8", 9))
    created = local.post("/v1/local/projects", json={"name": "Blog"}).json()["data"]
    slug, token = created["slug"], created["token"]
    inv = local.post(
        f"/v1/workspaces/{slug}/invites",
        json={"role": "member"},
        headers={"X-Workspace-Token": token},
    ).json()["data"]
    assert inv["url"].startswith("agentteams://join?")
    assert f"code={inv['code']}" in inv["url"]
    assert token not in inv["url"]

    assert remote.get("/v1/local/projects").status_code == 403
    assert remote.get(
        f"/v1/workspaces/{slug}/me",
        headers={"X-Workspace-Token": token},
    ).status_code == 403

    peek = remote.get(f"/v1/invites/{inv['code']}")
    assert peek.status_code == 200
    assert peek.json()["data"]["workspaceName"] == "Blog"

    assert remote.post(f"/v1/invites/{inv['code']}/accept").status_code == 401
    joined = remote.post(
        f"/v1/invites/{inv['code']}/accept",
        json={"displayName": "周明"},
    )
    assert joined.status_code == 200, joined.text
    body = joined.json()["data"]
    assert body["slug"] == slug and body["role"] == "member"
    assert body["memberToken"] and body["memberToken"] != token

    me = remote.get(
        f"/v1/workspaces/{slug}/me",
        headers={"Authorization": f"Bearer {body['memberToken']}"},
    )
    assert me.status_code == 200, me.text
    assert me.json()["data"]["displayName"] == "周明"
    assert me.json()["data"]["role"] == "member"
    assert me.json()["data"]["effectiveRole"] == "member"

    again = remote.post(
        f"/v1/invites/{inv['code']}/accept",
        json={"displayName": "另一个"},
    )
    assert again.status_code == 400
    assert remote.get(
        "/v1/local/projects",
        headers={"Authorization": f"Bearer {body['memberToken']}"},
    ).status_code == 403


def test_local_owner_edits_profile_without_a_login():
    local = TestClient(app, client=("127.0.0.1", 50000))
    created = local.post("/v1/local/projects", json={"name": "Desk"}).json()["data"]
    headers = {"X-Workspace-Token": created["token"]}

    got = local.get("/v1/account/profile", headers=headers)
    assert got.status_code == 200, got.text
    assert got.json()["data"]["email"] == "local@localhost"

    saved = local.patch(
        "/v1/account/profile",
        headers=headers,
        json={"display_name": "明朗", "avatar_url": "data:image/jpeg;base64,abc"},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["data"]["displayName"] == "明朗"
    assert saved.json()["data"]["avatarUrl"] == "data:image/jpeg;base64,abc"

    # A bearer that is not a person must not be promoted by the project token.
    denied = local.get(
        "/v1/account/profile",
        headers={**headers, "Authorization": "Bearer not-a-person"},
    )
    assert denied.status_code == 401

    remote = TestClient(app, client=("192.0.2.8", 9))
    assert remote.get("/v1/account/profile", headers=headers).status_code == 401


def test_remote_device_pairing_is_separate_from_member_invitation(monkeypatch):
    monkeypatch.setenv("LOCAL_LAN_GUARD", "1")
    local = TestClient(app, client=("127.0.0.1", 50000))
    remote = TestClient(app, client=("192.0.2.8", 9))
    project = local.post("/v1/local/projects", json={"name": "Compute"}).json()["data"]
    owner = {"X-Workspace-Token": project["token"]}
    invite = local.post(f"/v1/workspaces/{project['slug']}/invites", json={"role": "member"}, headers=owner).json()["data"]
    member = remote.post(f"/v1/invites/{invite['code']}/accept", json={"displayName": "Viewer"}).json()["data"]
    assert remote.get("/v1/nodes", params={"network": project["slug"]}, headers={"Authorization": f"Bearer {member['memberToken']}"}).status_code == 403
    assert remote.post("/v1/join", json={"agent_name": "stolen-owner", "network": project["slug"], "token": project["token"]}).status_code == 403
    pairing = local.post("/v1/local/pair", json={"slug": project["slug"]})
    assert pairing.status_code == 200, pairing.text
    code = pairing.json()["data"]["code"]
    paired = remote.post("/v1/nodes/redeem", json={"code": code, "node_key": "test-remote-device-key", "hostname": "test-device"})
    assert paired.status_code == 200, paired.text
    token = paired.json()["data"]["token"]
    assert token != project["token"] and token != member["memberToken"]
    assert remote.get("/v1/local/projects", headers={"X-Workspace-Token": token}).status_code == 403
    joined = remote.post("/v1/join", json={"agent_name": "remote-codex", "agent_type": "codex", "network": project["slug"], "token": token})
    assert joined.status_code == 200, joined.text
    assert remote.post("/v1/nodes/redeem", json={"code": code, "node_key": "second-device"}).status_code != 200


def test_lan_member_can_discover_and_mention_host_agents(monkeypatch):
    monkeypatch.setenv("LOCAL_LAN_GUARD", "1")
    local = TestClient(app, client=("127.0.0.1", 50000))
    remote = TestClient(app, client=("192.0.2.8", 9))

    project = local.post("/v1/local/projects", json={"name": "AgentTeams"}).json()["data"]
    slug, token = project["slug"], project["token"]
    owner_headers = {"X-Workspace-Token": token}

    # Host joins a local CLI agent and adds a cloud agent to the local project.
    joined_agent = local.post(
        "/v1/join",
        json={"agent_name": "host-codex", "agent_type": "codex", "network": slug, "token": token},
    )
    assert joined_agent.status_code == 200, joined_agent.text

    cloud = local.post(
        "/v1/cloud-agents",
        headers=owner_headers,
        json={
            "network": slug,
            "agent_name": "host-cloud",
            "provider": "openai",
            "model": "gpt-4o-mini",
            "api_key": "sk-test-local-cloud",
        },
    )
    assert cloud.status_code == 200, cloud.text

    # Host creates a public session before the remote member joins.
    host_channel_resp = local.post(
        "/v1/events",
        headers=owner_headers,
        json={
            "network": slug,
            "type": "network.channel.create",
            "source": "human:user",
            "target": "core",
            "payload": {"title": "共享会话"},
        },
    )
    assert host_channel_resp.status_code == 200, host_channel_resp.text
    shared_channel = host_channel_resp.json()["data"]["metadata"]["channel_name"]

    # Remote teammate joins via LAN invite.
    inv = local.post(
        f"/v1/workspaces/{slug}/invites",
        json={"role": "member"},
        headers=owner_headers,
    ).json()["data"]
    member = remote.post(
        f"/v1/invites/{inv['code']}/accept",
        json={"displayName": "MIller"},
    ).json()["data"]
    member_headers = {"Authorization": f"Bearer {member['memberToken']}"}

    # 1. Remote member sees both host agents in /v1/discover and can start threads with them.
    discovered = remote.get("/v1/discover", params={"network": slug}, headers=member_headers)
    assert discovered.status_code == 200, discovered.text
    agents = {
        a["address"].removeprefix("openagents:"): a
        for a in discovered.json()["data"]["agents"]
    }
    assert "host-codex" in agents and agents["host-codex"]["can_start_thread"] is True
    assert "host-cloud" in agents and agents["host-cloud"]["can_start_thread"] is True

    # 2. Remote member can create a new session targeting a host agent and @mention it.
    created_thread = remote.post(
        "/v1/events",
        headers=member_headers,
        json={
            "network": slug,
            "type": "network.channel.create",
            "source": "human:user",
            "target": "core",
            "payload": {"title": "远程新会话", "participants": ["host-codex"]},
        },
    )
    assert created_thread.status_code == 200, created_thread.text
    remote_channel = created_thread.json()["data"]["metadata"]["channel_name"]

    posted = remote.post(
        "/v1/events",
        headers=member_headers,
        json={
            "network": slug,
            "type": "workspace.message.posted",
            "source": "human:user",
            "target": f"channel/{remote_channel}",
            "payload": {"content": "@host-codex 请帮忙看下问题", "sender_name": "MIller"},
        },
    )
    assert posted.status_code == 200, posted.text
    meta = posted.json()["data"]["metadata"]
    assert meta["target_agents"] == ["host-codex"]
    assert not meta.get("blocked_agents")

    # 3. Remote member can add a host agent to an existing public channel before first post and @mention it.
    added = remote.post(
        "/v1/events",
        headers=member_headers,
        json={
            "network": slug,
            "type": "network.channel.join",
            "source": "human:user",
            "target": f"channel/{shared_channel}",
            "payload": {"channel": shared_channel, "agent_name": "host-codex"},
        },
    )
    assert added.status_code == 200, added.text

    shared_post = remote.post(
        "/v1/events",
        headers=member_headers,
        json={
            "network": slug,
            "type": "workspace.message.posted",
            "source": "human:user",
            "target": f"channel/{shared_channel}",
            "payload": {"content": "@host-codex 在共享会话里协作", "sender_name": "MIller"},
        },
    )
    assert shared_post.status_code == 200, shared_post.text
    assert shared_post.json()["data"]["metadata"]["target_agents"] == ["host-codex"]


def test_local_project_listing_backfills_grants_for_existing_agents(monkeypatch, db):
    from app.models import Workspace, WorkspaceMember

    monkeypatch.setenv("LOCAL_LAN_GUARD", "1")
    local = TestClient(app, client=("127.0.0.1", 50000))
    remote = TestClient(app, client=("192.0.2.8", 9))

    project = local.post("/v1/local/projects", json={"name": "LegacyLocal"}).json()["data"]
    slug, token = project["slug"], project["token"]
    inv = local.post(
        f"/v1/workspaces/{slug}/invites",
        json={"role": "member"},
        headers={"X-Workspace-Token": token},
    ).json()["data"]
    member = remote.post(
        f"/v1/invites/{inv['code']}/accept",
        json={"displayName": "EarlyJoiner"},
    ).json()["data"]
    member_headers = {"Authorization": f"Bearer {member['memberToken']}"}

    # Simulate a pre-existing agent row created before automatic local sharing existed.
    ws = db.query(Workspace).filter_by(slug=slug).one()
    db.add(WorkspaceMember(
        workspace_id=ws.id,
        agent_name="legacy-agent",
        role="member",
        agent_type="claude",
        owner_email="local@localhost",
        visibility="personal",
        status="online",
    ))
    db.commit()

    before = remote.get("/v1/discover", params={"network": slug}, headers=member_headers).json()["data"]["agents"]
    assert all(a["address"] != "openagents:legacy-agent" for a in before)

    # Opening the host app (/v1/local/projects) backfills grants for existing local agents.
    assert local.get("/v1/local/projects").status_code == 200

    after = remote.get("/v1/discover", params={"network": slug}, headers=member_headers).json()["data"]["agents"]
    assert any(a["address"] == "openagents:legacy-agent" and a["can_start_thread"] for a in after)


def test_local_project_channel_visibility_toggle_for_lan_members(monkeypatch):
    monkeypatch.setenv("LOCAL_LAN_GUARD", "1")
    local = TestClient(app, client=("127.0.0.1", 50000))
    remote = TestClient(app, client=("192.0.2.8", 9))

    project = local.post("/v1/local/projects", json={"name": "SharedChats"}).json()["data"]
    slug, token = project["slug"], project["token"]
    owner_headers = {"X-Workspace-Token": token}

    # Join two LAN members.
    inv1 = local.post(f"/v1/workspaces/{slug}/invites", json={"role": "member"}, headers=owner_headers).json()["data"]
    alice = remote.post(f"/v1/invites/{inv1['code']}/accept", json={"displayName": "Alice"}).json()["data"]
    alice_headers = {"Authorization": f"Bearer {alice['memberToken']}"}

    inv2 = local.post(f"/v1/workspaces/{slug}/invites", json={"role": "member"}, headers=owner_headers).json()["data"]
    bob = remote.post(f"/v1/invites/{inv2['code']}/accept", json={"displayName": "Bob"}).json()["data"]
    bob_headers = {"Authorization": f"Bearer {bob['memberToken']}"}

    # Host creates a session (desktop sends creatorId=local@localhost → private by default).
    host_chat = local.post(
        "/v1/events",
        headers=owner_headers,
        json={
            "network": slug,
            "type": "network.channel.create",
            "source": "human:local@localhost",
            "target": "core",
            "payload": {"title": "主机讨论", "sender_id": "local@localhost"},
        },
    )
    assert host_chat.status_code == 200, host_chat.text
    host_ch = host_chat.json()["data"]["metadata"]["channel_name"]
    assert host_chat.json()["data"]["metadata"]["visibility"] == "private"

    def visible_channels(headers):
        rows = remote.get("/v1/discover", params={"network": slug}, headers=headers).json()["data"]["channels"]
        return {c["address"].removeprefix("channel/"): c for c in rows}

    assert host_ch not in visible_channels(alice_headers)

    # Host switches the session to public via PATCH /v1/channels/{name}.
    make_public = local.patch(
        f"/v1/channels/{host_ch}",
        headers=owner_headers,
        json={"network": slug, "visibility": "public"},
    )
    assert make_public.status_code == 200, make_public.text
    alice_seen = visible_channels(alice_headers)
    assert host_ch in alice_seen and alice_seen[host_ch]["visibility"] == "public"

    # Non-owner LAN member cannot lock the host's session.
    denied = remote.patch(
        f"/v1/channels/{host_ch}",
        headers=alice_headers,
        json={"network": slug, "visibility": "private"},
    )
    assert denied.status_code == 403

    # Host switches it back to private → hidden again from non-participants.
    make_private = local.patch(
        f"/v1/channels/{host_ch}",
        headers=owner_headers,
        json={"network": slug, "visibility": "private"},
    )
    assert make_private.status_code == 200, make_private.text
    assert host_ch not in visible_channels(alice_headers)

    # LAN member Alice creates her own session (private by default) and opens it to project members.
    alice_chat = remote.post(
        "/v1/events",
        headers=alice_headers,
        json={
            "network": slug,
            "type": "network.channel.create",
            "source": "human:user",
            "target": "core",
            "payload": {"title": "Alice 的会话"},
        },
    )
    assert alice_chat.status_code == 200, alice_chat.text
    alice_ch = alice_chat.json()["data"]["metadata"]["channel_name"]
    assert alice_ch not in visible_channels(bob_headers)

    alice_open = remote.patch(
        f"/v1/channels/{alice_ch}",
        headers=alice_headers,
        json={"network": slug, "visibility": "public"},
    )
    assert alice_open.status_code == 200, alice_open.text
    bob_seen = visible_channels(bob_headers)
    assert alice_ch in bob_seen and bob_seen[alice_ch]["visibility"] == "public"
