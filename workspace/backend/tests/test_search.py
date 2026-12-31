"""Tests for Chinese/English message search in /v1/events and /v1/local/search."""

from fastapi.testclient import TestClient

from app.main import app


def _post_chat(client: TestClient, slug: str, token: str, channel: str, content: str, message_type: str = "chat"):
    res = client.post(
        "/v1/events",
        headers={"X-Workspace-Token": token},
        json={
            "type": "workspace.message.posted",
            "network": slug,
            "source": "human:local@localhost",
            "target": f"channel/{channel}",
            "payload": {
                "content": content,
                "message_type": message_type,
                "sender_name": "Miller",
                "sender_type": "human",
            },
            "visibility": "channel",
        },
    )
    assert res.status_code == 200, res.text
    return res.json()["data"]["id"]


def _create_channel(client: TestClient, slug: str, token: str, title: str) -> str:
    res = client.post(
        "/v1/events",
        headers={"X-Workspace-Token": token},
        json={
            "type": "network.channel.create",
            "network": slug,
            "source": "human:local@localhost",
            "target": "core",
            "payload": {"title": title, "participants": []},
        },
    )
    assert res.status_code == 200, res.text
    # Read channel name from discover
    disc = client.get(
        "/v1/discover",
        params={"network": slug},
        headers={"X-Workspace-Token": token},
    ).json()["data"]
    matched = [c for c in disc["channels"] if c.get("title") == title]
    assert matched, disc
    return matched[-1]["address"].removeprefix("channel/")


def test_events_search_supports_chinese_and_excludes_deleted_channels():
    local = TestClient(app, client=("127.0.0.1", 50000))
    proj = local.post("/v1/local/projects", json={"name": "CohortApp", "directory": "/tmp/cohort-app"}).json()["data"]
    slug, token = proj["slug"], proj["token"]

    active_ch = _create_channel(local, slug, token, "图标改版")
    deleted_ch = _create_channel(local, slug, token, "已删除讨论")

    hit_id = _post_chat(local, slug, token, active_ch, "我们决定采用 Cohort 扁平六边形图标方案")
    _post_chat(local, slug, token, active_ch, "thinking about 扁平六边形", message_type="thinking")
    _post_chat(local, slug, token, deleted_ch, "这里的扁平六边形应该被隐藏")

    # Delete the second channel
    del_res = local.patch(
        f"/v1/workspaces/{slug}/channels/{deleted_ch}",
        headers={"X-Workspace-Token": token},
        json={"status": "deleted"},
    )
    assert del_res.status_code == 200, del_res.text

    res = local.get(
        "/v1/events",
        params={
            "network": slug,
            "type": "workspace.message",
            "search": "扁平六边形",
            "exclude_message_types": "thinking,status,todos",
        },
        headers={"X-Workspace-Token": token},
    )
    assert res.status_code == 200, res.text
    events = res.json()["data"]["events"]
    assert [e["id"] for e in events] == [hit_id]


def test_local_cross_project_search_filters_scope_and_blocks_remote(monkeypatch):
    monkeypatch.setenv("LOCAL_LAN_GUARD", "1")
    local = TestClient(app, client=("127.0.0.1", 50000))
    remote = TestClient(app, client=("192.0.2.9", 9))

    proj_a = local.post("/v1/local/projects", json={"name": "RepoA", "directory": "/tmp/repo-a"}).json()["data"]
    free_p = local.post("/v1/local/projects", json={"name": "自由对话"}).json()["data"]

    ch_a = _create_channel(local, proj_a["slug"], proj_a["token"], "发布排查")
    ch_free = _create_channel(local, free_p["slug"], free_p["token"], "随手记")

    msg_a = _post_chat(local, proj_a["slug"], proj_a["token"], ch_a, "Rust 缓存导致旧包残留，需要清理")
    _post_chat(local, proj_a["slug"], proj_a["token"], ch_a, "status: 正在检查 Rust 缓存", message_type="status")
    msg_free = _post_chat(local, free_p["slug"], free_p["token"], ch_free, "记录一下 rust 缓存排查心得")

    # Remote cannot hit local cross-project search
    assert remote.get("/v1/local/search", params={"q": "缓存"}).status_code == 403

    # Search all (case-insensitive English + Chinese)
    all_res = local.get("/v1/local/search", params={"q": "RUST 缓存"})
    assert all_res.status_code == 200, all_res.text
    hits = all_res.json()["data"]["messages"]
    assert {h["messageId"] for h in hits} == {msg_a, msg_free}
    assert all(h["channelTitle"] in ("发布排查", "随手记") for h in hits)

    # Scope = projects only
    proj_res = local.get("/v1/local/search", params={"q": "缓存", "scope": "projects"})
    assert [h["messageId"] for h in proj_res.json()["data"]["messages"]] == [msg_a]

    # Scope = conversations only
    conv_res = local.get("/v1/local/search", params={"q": "缓存", "scope": "conversations"})
    assert [h["messageId"] for h in conv_res.json()["data"]["messages"]] == [msg_free]

    # Specific project filter
    only_a = local.get("/v1/local/search", params={"q": "缓存", "project": proj_a["slug"]})
    assert [h["messageId"] for h in only_a.json()["data"]["messages"]] == [msg_a]
