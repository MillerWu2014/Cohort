# -*- coding: utf-8 -*-
"""M1-B1 tests for /v1/collab/* (Truth, Plans, Gate 1/2/3, Versions, Stop/Cancel)."""

from datetime import datetime, timezone

import pytest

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
    ProjectTruthEntry,
    WorkspaceMember,
)


@pytest.fixture
def project_env(client, db):
    resp = client.post("/v1/workspaces", json={"name": "Collab M1 Project"})
    assert resp.status_code == 200, resp.text
    ws = resp.json()["data"]
    ws_id = ws["workspaceId"]
    token = ws["token"]
    now = datetime.now(timezone.utc)
    for name, agent_type, display in (
        ("claude-01", "claude", "小林 · 主笔"),
        ("codex-02", "codex", "小陈 · 复核"),
        ("gemini-03", "gemini", "小周 · 备选"),
    ):
        db.add(
            WorkspaceMember(
                workspace_id=ws_id,
                agent_name=name,
                display_name=display,
                agent_type=agent_type,
                role="member",
                status="online",
                last_heartbeat=now,
            )
        )
    ch = Channel(workspace_id=ws_id, name="session-m1", status="active")
    db.add(ch)
    db.flush()
    for name in ("claude-01", "codex-02"):
        db.add(ChannelMember(channel_id=ch.id, agent_name=name))
    db.commit()
    return {
        "id": ws_id,
        "token": token,
        "headers": {"X-Workspace-Token": token},
        "channel": ch.name,
    }


def _sample_work_item(
    *,
    executor="claude-01",
    reviewer="codex-02",
    criteria=None,
    input_paths=None,
):
    return {
        "title": "竞品协作模式对比与改版方案",
        "objective": "完成 3 款竞品对比并产出改版方案初稿。",
        "executor_agent": executor,
        "reviewer_agent": reviewer,
        "input_paths": input_paths or ["docs/agentteams-product-vision.md"],
        "acceptance_criteria": (
            criteria
            if criteria is not None
            else [
                {"id": "ac_1", "text": "覆盖 3 款代表竞品", "required": True},
                {"id": "ac_2", "text": "关键数据标明来源或假设", "required": True},
            ]
        ),
    }


def test_truth_crud_versioning_and_supersede(client, project_env):
    headers = project_env["headers"]
    ws_id = project_env["id"]

    # Empty initial state
    r0 = client.get(f"/v1/collab/truth?network={ws_id}", headers=headers)
    assert r0.status_code == 200
    assert r0.json()["data"]["truth_version"] == 0
    assert r0.json()["data"]["entries"] == []

    # Create first truth entry
    r1 = client.post(
        "/v1/collab/truth",
        headers=headers,
        json={
            "network": ws_id,
            "kind": "constraint",
            "title": "坚持本地优先",
            "content": "首期不引入官方云端同步。",
        },
    )
    assert r1.status_code == 200, r1.text
    e1 = r1.json()["data"]["entry"]
    assert r1.json()["data"]["truth_version"] == 1
    assert e1["version"] == 1

    # Revise with create_revision=True -> old becomes superseded, new links via supersedes_id
    r2 = client.patch(
        f"/v1/collab/truth/{e1['id']}",
        headers=headers,
        json={
            "network": ws_id,
            "content": "首期坚持纯本地与局域网，不接入官方云同步。",
            "create_revision": True,
        },
    )
    assert r2.status_code == 200, r2.text
    e2 = r2.json()["data"]["entry"]
    assert r2.json()["data"]["truth_version"] == 2
    assert e2["supersedes_id"] == e1["id"]

    active = client.get(f"/v1/collab/truth?network={ws_id}", headers=headers).json()["data"]
    assert active["truth_version"] == 2
    assert [e["id"] for e in active["entries"]] == [e2["id"]]

    all_rows = client.get(f"/v1/collab/truth?network={ws_id}&status=all", headers=headers).json()["data"]
    assert len(all_rows["entries"]) == 2
    assert {e["status"] for e in all_rows["entries"]} == {"active", "superseded"}

    # Archive via DELETE
    r3 = client.delete(f"/v1/collab/truth/{e2['id']}?network={ws_id}", headers=headers)
    assert r3.status_code == 200
    assert r3.json()["data"]["truth_version"] == 3
    assert client.get(f"/v1/collab/truth?network={ws_id}", headers=headers).json()["data"]["entries"] == []


def test_plan_creation_uniqueness_and_agent_boundaries(client, project_env):
    headers = project_env["headers"]
    ws_id = project_env["id"]
    ch = project_env["channel"]

    # Out-of-project agent rejected
    bad_agent = client.post(
        "/v1/collab/plans",
        headers=headers,
        json={
            "network": ws_id,
            "channel": ch,
            "title": "Bad Agent Plan",
            "goal_text": "Test boundary",
            "work_items": [_sample_work_item(executor="stranger-agent")],
        },
    )
    assert bad_agent.status_code == 403
    assert bad_agent.json()["data"]["error_code"] == "AGENT_OUT_OF_PROJECT"

    # Path traversal in input_paths rejected
    bad_path = client.post(
        "/v1/collab/plans",
        headers=headers,
        json={
            "network": ws_id,
            "channel": ch,
            "title": "Bad Path Plan",
            "goal_text": "Test traversal",
            "work_items": [_sample_work_item(input_paths=["../etc/passwd"])],
        },
    )
    assert bad_path.status_code == 400
    assert bad_path.json()["data"]["error_code"] == "INVALID_INPUT_PATH"

    # Valid planner_draft plan creates queued planner run
    created = client.post(
        "/v1/collab/plans",
        headers=headers,
        json={
            "network": ws_id,
            "channel": ch,
            "title": "Q3 增长方案",
            "goal_text": "产出完整方案",
            "mode": "planner_draft",
            "planner_agent": "claude-01",
            "work_items": [_sample_work_item()],
        },
    )
    assert created.status_code == 200, created.text
    detail = created.json()["data"]
    assert detail["plan"]["status"] == "draft"
    assert len(detail["plan"]["planner_runs"]) == 1
    assert detail["plan"]["planner_runs"][0]["run_kind"] == "plan"
    assert len(detail["plan"]["egress_disclosures"]) == 2

    # Second active plan in same channel rejected with 409
    dup = client.post(
        "/v1/collab/plans",
        headers=headers,
        json={
            "network": ws_id,
            "channel": ch,
            "title": "Duplicate",
            "goal_text": "Should conflict",
            "work_items": [_sample_work_item()],
        },
    )
    assert dup.status_code == 409
    assert dup.json()["data"]["error_code"] == "PLAN_ALREADY_ACTIVE"


def test_gate1_approve_validations_and_launch(client, project_env, db):
    headers = project_env["headers"]
    ws_id = project_env["id"]
    ch = project_env["channel"]

    # Seed truth v1
    client.post(
        "/v1/collab/truth",
        headers=headers,
        json={"network": ws_id, "kind": "goal", "title": "目标", "content": "跑通知识交付"},
    )

    # Create empty draft plan
    p = client.post(
        "/v1/collab/plans",
        headers=headers,
        json={"network": ws_id, "channel": ch, "title": "Plan A", "goal_text": "Goal A"},
    ).json()["data"]["plan"]
    plan_id = p["id"]

    # 1. Empty work items -> 422
    assert client.post(
        f"/v1/collab/plans/{plan_id}/approve",
        headers=headers,
        json={"network": ws_id},
    ).status_code == 422

    # 2. Reviewer == executor -> 422 REVIEWER_MUST_BE_INDEPENDENT
    client.patch(
        f"/v1/collab/plans/{plan_id}",
        headers=headers,
        json={"network": ws_id, "work_items": [_sample_work_item(executor="claude-01", reviewer="claude-01")]},
    )
    r_same = client.post(
        f"/v1/collab/plans/{plan_id}/approve",
        headers=headers,
        json={"network": ws_id},
    )
    assert r_same.status_code == 422
    assert r_same.json()["data"]["error_code"] == "REVIEWER_MUST_BE_INDEPENDENT"

    # 3. Single-agent without explicit confirmation -> 422 CONFIRM_NO_INDEPENDENT_REVIEW
    client.patch(
        f"/v1/collab/plans/{plan_id}",
        headers=headers,
        json={"network": ws_id, "work_items": [_sample_work_item(executor="claude-01", reviewer=None)]},
    )
    r_single = client.post(
        f"/v1/collab/plans/{plan_id}/approve",
        headers=headers,
        json={"network": ws_id},
    )
    assert r_single.status_code == 422
    assert r_single.json()["data"]["error_code"] == "CONFIRM_NO_INDEPENDENT_REVIEW"

    # 4. Offline reviewer -> 409 AGENT_OFFLINE
    client.patch(
        f"/v1/collab/plans/{plan_id}",
        headers=headers,
        json={"network": ws_id, "work_items": [_sample_work_item(executor="claude-01", reviewer="codex-02")]},
    )
    reviewer = db.get(WorkspaceMember, (ws_id, "codex-02"))
    reviewer.status = "offline"
    db.commit()
    r_off = client.post(
        f"/v1/collab/plans/{plan_id}/approve",
        headers=headers,
        json={"network": ws_id},
    )
    assert r_off.status_code == 409
    assert r_off.json()["data"]["error_code"] == "AGENT_OFFLINE"
    assert r_off.json()["data"]["offline_agents"] == ["codex-02"]

    # Bring reviewer back online and approve!
    reviewer.status = "online"
    reviewer.last_heartbeat = datetime.now(timezone.utc)
    db.commit()

    r_ok = client.post(
        f"/v1/collab/plans/{plan_id}/approve",
        headers=headers,
        json={"network": ws_id},
    )
    assert r_ok.status_code == 200, r_ok.text
    detail = r_ok.json()["data"]
    assert detail["plan"]["status"] == "running"
    assert detail["plan"]["truth_snapshot_version"] == 1
    assert detail["work_items"][0]["status"] == "working"
    assert len(detail["work_items"][0]["runs"]) == 1
    assert detail["work_items"][0]["runs"][0]["run_kind"] == "execute"

    # ChannelBrief synced
    brief = db.query(ChannelBrief).filter(
        ChannelBrief.workspace_id == ws_id,
        ChannelBrief.channel_name == ch,
    ).one()
    assert "Plan A" in (brief.objective or "")

    # Editing running plan is rejected
    r_edit = client.patch(
        f"/v1/collab/plans/{plan_id}",
        headers=headers,
        json={"network": ws_id, "title": "Mutated"},
    )
    assert r_edit.status_code == 409


def test_stop_and_cancel_report_stop_requested_for_working_runs(client, project_env, db):
    headers = project_env["headers"]
    ws_id = project_env["id"]
    ch = project_env["channel"]

    created = client.post(
        "/v1/collab/plans",
        headers=headers,
        json={
            "network": ws_id,
            "channel": ch,
            "title": "Stop Test",
            "goal_text": "Verify honest stop",
            "work_items": [_sample_work_item()],
        },
    ).json()["data"]
    plan_id = created["plan"]["id"]
    approved = client.post(
        f"/v1/collab/plans/{plan_id}/approve",
        headers=headers,
        json={"network": ws_id},
    ).json()["data"]
    wi_id = approved["work_items"][0]["id"]
    run_id = approved["work_items"][0]["runs"][0]["id"]

    # Simulate run picked up by connector (working)
    run_row = db.get(CollabRun, run_id)
    run_row.status = "working"
    db.commit()

    stop_resp = client.post(
        f"/v1/collab/work-items/{wi_id}/stop",
        headers=headers,
        json={"network": ws_id},
    )
    assert stop_resp.status_code == 200, stop_resp.text
    assert stop_resp.json()["data"]["status"] == "stop_requested"
    assert stop_resp.json()["data"]["scope"] == "channel"

    ctrl = db.query(EventRecord).filter(
        EventRecord.network_id == ws_id,
        EventRecord.type == "workspace.agent.control",
    ).one()
    assert ctrl.target == "openagents:claude-01"
    assert ctrl.payload["action"] == "stop"
    assert ctrl.payload["run_id"] == run_id

    # Cancel plan
    cancel_resp = client.post(
        f"/v1/collab/plans/{plan_id}/cancel",
        headers=headers,
        json={"network": ws_id},
    )
    assert cancel_resp.status_code == 200
    assert cancel_resp.json()["data"]["plan"]["status"] == "cancelled"


def test_gate2_escalation_resolve_and_truth_writeback(client, project_env, db):
    headers = project_env["headers"]
    ws_id = project_env["id"]
    ch = project_env["channel"]

    plan = client.post(
        "/v1/collab/plans",
        headers=headers,
        json={
            "network": ws_id,
            "channel": ch,
            "title": "Conflict Test",
            "goal_text": "Resolve architecture conflict",
            "work_items": [_sample_work_item()],
        },
    ).json()["data"]
    plan_id = plan["plan"]["id"]
    wi_id = plan["work_items"][0]["id"]

    # Simulate escalation created by orchestrator
    plan_row = db.get(CollabPlan, plan_id)
    wi_row = db.get(CollabWorkItem, wi_id)
    plan_row.status = "needs_human"
    wi_row.status = "needs_human"
    wi_row.latest_draft_version = 1
    esc = CollabEscalation(
        workspace_id=ws_id,
        plan_id=plan_id,
        work_item_id=wi_id,
        kind="conflict",
        status="open",
        title="是否引入云端同步章节",
        summary="执行者与复核者意见不一致",
        positions=[
            {"actor": "claude-01", "stance": "包含云同步"},
            {"actor": "codex-02", "stance": "保持纯本地"},
        ],
        options=[{"id": "opt_local", "label": "保持纯本地", "action": "adopt_option"}],
    )
    db.add(esc)
    db.commit()

    listed = client.get(f"/v1/collab/escalations?network={ws_id}", headers=headers).json()["data"]
    assert listed["open_count"] == 1
    assert listed["escalations"][0]["id"] == esc.id

    resolved = client.post(
        f"/v1/collab/escalations/{esc.id}/resolve",
        headers=headers,
        json={
            "network": ws_id,
            "action": "adopt_option",
            "option_id": "opt_local",
            "directive": "首期坚持纯本地与局域网，删去云端同步章节。",
            "write_to_truth": True,
        },
    )
    assert resolved.status_code == 200, resolved.text
    data = resolved.json()["data"]
    assert data["escalation"]["status"] == "resolved"
    assert data["plan_status"] == "running"
    assert data["resumed_run"]["run_kind"] == "revise"
    assert data["committed_truth_entry"]["kind"] == "decision"

    # Double-resolve rejected with 409
    again = client.post(
        f"/v1/collab/escalations/{esc.id}/resolve",
        headers=headers,
        json={"network": ws_id, "action": "adopt_option"},
    )
    assert again.status_code == 409
    assert again.json()["data"]["error_code"] == "ESCALATION_ALREADY_RESOLVED"


def test_versions_gate3_revision_and_acceptance_with_truth_commit(client, project_env, db):
    headers = project_env["headers"]
    ws_id = project_env["id"]
    ch = project_env["channel"]

    created = client.post(
        "/v1/collab/plans",
        headers=headers,
        json={
            "network": ws_id,
            "channel": ch,
            "title": "Acceptance Test",
            "goal_text": "Verify versions and Gate 3",
            "work_items": [_sample_work_item()],
        },
    ).json()["data"]
    plan_id = created["plan"]["id"]
    wi_id = created["work_items"][0]["id"]

    # Seed draft v1 file + run + PASS review -> plan ready_for_acceptance
    f1 = FileRecord(
        id="file_draft_v1",
        workspace_id=ws_id,
        filename=f"drafts/{plan_id}/{wi_id}/v1.md",
        content_type="text/markdown",
        size=128,
        storage_key=f"drafts/{plan_id}/{wi_id}/v1.md",
        uploaded_by="openagents:claude-01",
        channel_name=ch,
    )
    db.add(f1)
    r1 = CollabRun(
        plan_id=plan_id,
        work_item_id=wi_id,
        workspace_id=ws_id,
        run_kind="execute",
        attempt=1,
        agent_name="claude-01",
        status="completed",
        output_file_id=f1.id,
        output_version=1,
        summary="初稿 v1",
        assumptions=["竞品 B 定价基于公开文档"],
        truth_candidates=[{"kind": "decision", "title": "候选决策", "content": "采用半自动协作"}],
    )
    db.add(r1)
    db.flush()
    rev_run = CollabRun(
        plan_id=plan_id,
        work_item_id=wi_id,
        workspace_id=ws_id,
        run_kind="review",
        attempt=1,
        agent_name="codex-02",
        status="completed",
    )
    db.add(rev_run)
    db.flush()
    review = CollabReview(
        plan_id=plan_id,
        work_item_id=wi_id,
        run_id=rev_run.id,
        reviewed_file_id=f1.id,
        reviewed_version=1,
        reviewer_agent="codex-02",
        verdict="PASS",
        criteria_results=[{"criterion_id": "ac_1", "status": "pass", "note": "ok"}],
    )
    db.add(review)
    db.flush()
    wi_row = db.get(CollabWorkItem, wi_id)
    wi_row.status = "verified"
    wi_row.latest_draft_version = 1
    wi_row.latest_draft_file_id = f1.id
    wi_row.latest_verdict_id = review.id
    plan_row = db.get(CollabPlan, plan_id)
    plan_row.status = "ready_for_acceptance"
    db.commit()

    # Check versions endpoint
    vers = client.get(
        f"/v1/collab/work-items/{wi_id}/versions?network={ws_id}",
        headers=headers,
    )
    assert vers.status_code == 200
    vlist = vers.json()["data"]["versions"]
    assert len(vlist) == 1
    assert vlist[0]["version"] == 1
    assert vlist[0]["review"]["verdict"] == "PASS"

    # Request revision marks prior review stale and queues revise run
    req_rev = client.post(
        f"/v1/collab/plans/{plan_id}/request-revision",
        headers=headers,
        json={
            "network": ws_id,
            "work_item_id": wi_id,
            "feedback": "补充离线降级说明",
            "failed_criteria_ids": ["ac_2"],
        },
    )
    assert req_rev.status_code == 200, req_rev.text
    assert req_rev.json()["data"]["plan"]["status"] == "running"
    assert req_rev.json()["data"]["work_items"][0]["latest_review"]["is_stale"] is True

    # Transition back to ready_for_acceptance and test Gate 3 accept
    plan_row = db.get(CollabPlan, plan_id)
    plan_row.status = "ready_for_acceptance"
    db.commit()

    # Reject path traversal export path
    bad_export = client.post(
        f"/v1/collab/plans/{plan_id}/accept",
        headers=headers,
        json={"network": ws_id, "export_relative_path": "../escape.md"},
    )
    assert bad_export.status_code == 400
    assert bad_export.json()["data"]["error_code"] == "INVALID_EXPORT_PATH"

    # Accept with valid relative export path and truth commit
    ok_accept = client.post(
        f"/v1/collab/plans/{plan_id}/accept",
        headers=headers,
        json={
            "network": ws_id,
            "work_item_id": wi_id,
            "export_relative_path": "docs/q3-plan.md",
            "truth_entries_to_commit": [
                {
                    "kind": "decision",
                    "title": "采用半自动三门禁协作",
                    "content": "人确认计划后允许自动执行与复核，仅在三门禁介入。",
                }
            ],
        },
    )
    assert ok_accept.status_code == 200, ok_accept.text
    acc_data = ok_accept.json()["data"]
    assert acc_data["plan"]["status"] == "accepted"
    assert acc_data["plan"]["final_artifact_file_id"] == f1.id
    assert acc_data["plan"]["exported_relative_path"] == "docs/q3-plan.md"
    assert len(acc_data["committed_truth_entries"]) == 1

    truth_rows = db.query(ProjectTruthEntry).filter(
        ProjectTruthEntry.workspace_id == ws_id,
        ProjectTruthEntry.source_plan_id == plan_id,
    ).all()
    assert len(truth_rows) == 1
