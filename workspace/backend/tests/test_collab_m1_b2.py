# -*- coding: utf-8 -*-
"""M1-B2 end-to-end orchestration tests (Context Pack, Parser, Auto-Review,
Bounded Rework, Gate 2 Escalations, Format Repair, and Stop Ack)."""

from datetime import datetime, timezone

import pytest

from app import storage as storage_mod
from app.models import (
    Channel,
    ChannelMember,
    CollabEscalation,
    CollabReview,
    CollabRun,
    EventRecord,
    FileRecord,
    WorkspaceMember,
)
from app.storage import LocalFileStore


@pytest.fixture
def isolated_store(tmp_path, monkeypatch):
    store = LocalFileStore(str(tmp_path / "files"))
    monkeypatch.setattr(storage_mod, "_store", store)
    return store


@pytest.fixture
def env(client, db, isolated_store):
    resp = client.post("/v1/workspaces", json={"name": "Collab M1-B2 Project"})
    assert resp.status_code == 200, resp.text
    ws = resp.json()["data"]
    ws_id = ws["workspaceId"]
    token = ws["token"]
    now = datetime.now(timezone.utc)
    for name, agent_type, display in (
        ("claude-01", "claude", "小林 · 主笔"),
        ("codex-02", "codex", "小陈 · 复核"),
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
    ch = Channel(workspace_id=ws_id, name="session-b2", status="active")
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
        "store": isolated_store,
    }


def _agent_reply(client, env, agent_name, run, content, *, extra_meta=None):
    meta = {
        "in_reply_to": run["trigger_event_id"],
        "status_kind": "completed",
        "collab": {
            "plan_id": run["plan_id"],
            "work_item_id": run.get("work_item_id"),
            "run_id": run["id"],
            "run_kind": run["run_kind"],
        },
    }
    if extra_meta:
        meta.update(extra_meta)
    resp = client.post(
        "/v1/events",
        headers=env["headers"],
        json={
            "network": env["id"],
            "type": "workspace.message.posted",
            "source": f"openagents:{agent_name}",
            "target": f"channel/{env['channel']}",
            "payload": {"content": content, "message_type": "chat"},
            "metadata": meta,
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["data"]


def _get_plan(client, env, plan_id):
    resp = client.get(f"/v1/collab/plans/{plan_id}?network={env['id']}", headers=env["headers"])
    assert resp.status_code == 200, resp.text
    return resp.json()["data"]


def _create_and_approve(client, env, *, rework_limit=1):
    # Seed a Project Truth constraint so we can verify L1 injection.
    client.post(
        "/v1/collab/truth",
        headers=env["headers"],
        json={
            "network": env["id"],
            "kind": "constraint",
            "title": "坚持本地优先",
            "content": "首期不得引入官方云同步服务。",
        },
    )
    created = client.post(
        "/v1/collab/plans",
        headers=env["headers"],
        json={
            "network": env["id"],
            "channel": env["channel"],
            "title": "Q3 改版方案",
            "goal_text": "产出一份含竞品对比与改版设计的完整方案。",
            "rework_limit": rework_limit,
            "work_items": [
                {
                    "title": "竞品分析与核心方案",
                    "objective": "分析 3 款竞品并给出改版信息架构。",
                    "executor_agent": "claude-01",
                    "reviewer_agent": "codex-02",
                    "acceptance_criteria": [
                        {"id": "ac_1", "text": "覆盖 3 款代表竞品", "required": True},
                        {"id": "ac_2", "text": "关键结论注明来源或假设", "required": True},
                    ],
                }
            ],
        },
    ).json()["data"]
    plan_id = created["plan"]["id"]
    approved = client.post(
        f"/v1/collab/plans/{plan_id}/approve",
        headers=env["headers"],
        json={"network": env["id"]},
    )
    assert approved.status_code == 200, approved.text
    return approved.json()["data"]


def test_planner_draft_populates_items_and_stops_at_gate1(client, env, db):
    created = client.post(
        "/v1/collab/plans",
        headers=env["headers"],
        json={
            "network": env["id"],
            "channel": env["channel"],
            "title": "行业研究报告",
            "goal_text": "完成 AI 协作工作台行业研究。",
            "mode": "planner_draft",
            "planner_agent": "claude-01",
        },
    ).json()["data"]
    plan_id = created["plan"]["id"]
    plan_run = created["plan"]["planner_runs"][0]
    assert plan_run["status"] == "working"
    assert plan_run["trigger_event_id"]

    # Planner returns structured plan JSON
    _agent_reply(
        client,
        env,
        "claude-01",
        plan_run,
        '拆解完成。\n```json:collab-plan\n'
        '{"work_items":[{"title":"市场格局分析","objective":"梳理主要竞品与趋势",'
        '"executor_agent":"claude-01","reviewer_agent":"codex-02",'
        '"acceptance_criteria":[{"id":"ac_1","text":"覆盖 3 家以上竞品","required":true}]}]}\n```',
    )

    detail = _get_plan(client, env, plan_id)
    assert detail["plan"]["status"] == "draft"  # MUST stop at Gate 1!
    assert len(detail["work_items"]) == 1
    assert detail["work_items"][0]["title"] == "市场格局分析"
    assert detail["work_items"][0]["status"] == "draft"
    assert detail["work_items"][0]["runs"] == []


def test_execute_auto_review_pass_with_non_blocking_suggestions(client, env, db):
    detail = _create_and_approve(client, env)
    plan_id = detail["plan"]["id"]
    exec_run = detail["work_items"][0]["runs"][0]

    # Verify dispatch event contains L1 Project Truth & isolate_session_context
    dispatch_ev = db.get(EventRecord, exec_run["trigger_event_id"])
    assert dispatch_ev is not None
    assert "坚持本地优先" in dispatch_ev.payload["content"]
    assert dispatch_ev.metadata_["target_agents"] == ["claude-01"]
    assert dispatch_ev.metadata_["collab"]["isolate_session_context"] is True

    # Executor replies with clean Markdown (including body @codex-02 which MUST NOT free-chat route!)
    reply_ev = _agent_reply(
        client,
        env,
        "claude-01",
        exec_run,
        "# Q3 改版方案\n\n参考了 @codex-02 的历史笔记，已完成 3 款竞品分析。\n\n"
        '```json:collab-result\n'
        '{"summary":"完成初稿 v1","assumptions":["定价基于公开资料"],'
        '"truth_candidates":[{"kind":"decision","title":"保留三栏布局","content":"桌面端保持左中右三栏"}],'
        '"permission_request":null}\n```',
    )
    assert reply_ev["metadata"]["target_agents"] == ["__no_response__"]

    # Orchestrator should have stored clean draft v1 and auto-dispatched Reviewer
    after_exec = _get_plan(client, env, plan_id)
    wi = after_exec["work_items"][0]
    assert wi["status"] == "in_review"
    assert wi["latest_draft_version"] == 1
    assert wi["latest_draft_file_id"]
    stored_rec = db.get(FileRecord, wi["latest_draft_file_id"])
    stored_text = env["store"].read(stored_rec.storage_key).decode("utf-8")
    assert "# Q3 改版方案" in stored_text
    assert "collab-result" not in stored_text  # Fence stripped cleanly!

    review_run = wi["runs"][1]
    assert review_run["run_kind"] == "review"
    assert review_run["agent_name"] == "codex-02"
    review_dispatch = db.get(EventRecord, review_run["trigger_event_id"])
    assert "L1: # Q3 改版方案" in review_dispatch.payload["content"]

    # Reviewer returns PASS + non_blocking_suggestions -> goes straight to Gate 3!
    _agent_reply(
        client,
        env,
        "codex-02",
        review_run,
        '复核通过。\n```json:collab-verdict\n'
        '{"verdict":"PASS","criteria_results":['
        '{"criterion_id":"ac_1","status":"pass","evidence_ref":"v1#L1-L3","note":"覆盖完整"},'
        '{"criterion_id":"ac_2","status":"pass","evidence_ref":"v1#L3","note":"已标注假设"}],'
        '"blocking_issues":[],"non_blocking_suggestions":["建议开头加一段执行摘要"],"conflict_points":[]}\n```',
    )

    final = _get_plan(client, env, plan_id)
    assert final["plan"]["status"] == "ready_for_acceptance"
    assert final["work_items"][0]["status"] == "verified"
    assert final["work_items"][0]["rework_count"] == 0
    assert final["work_items"][0]["latest_review"]["verdict"] == "PASS"
    assert final["work_items"][0]["latest_review"]["non_blocking_suggestions"] == ["建议开头加一段执行摘要"]
    assert len(final["truth_candidates_on_accept"]) == 1


def test_auto_rework_bounded_then_pass_and_exceeded_escalation(client, env, db):
    detail = _create_and_approve(client, env, rework_limit=1)
    plan_id = detail["plan"]["id"]
    exec_run = detail["work_items"][0]["runs"][0]

    # Submit v1
    _agent_reply(
        client,
        env,
        "claude-01",
        exec_run,
        "# Draft v1\n缺少来源。\n```json:collab-result\n{\"summary\":\"v1\"}\n```",
    )
    mid = _get_plan(client, env, plan_id)
    rev1_run = mid["work_items"][0]["runs"][1]

    # Reviewer mistakenly outputs PASS even though ac_2 is 'fail' -> backend MUST override to NEEDS_REVISION!
    _agent_reply(
        client,
        env,
        "codex-02",
        rev1_run,
        '```json:collab-verdict\n'
        '{"verdict":"PASS","criteria_results":['
        '{"criterion_id":"ac_1","status":"pass","note":"ok"},'
        '{"criterion_id":"ac_2","status":"fail","evidence_ref":"v1#L2","note":"缺来源"}],'
        '"blocking_issues":[{"issue_id":"iss_01","type":"missing_evidence","location":"v1#L2","action_required":"补齐来源链接"}],'
        '"non_blocking_suggestions":[],"conflict_points":[]}\n```',
    )

    revising = _get_plan(client, env, plan_id)
    wi = revising["work_items"][0]
    assert wi["status"] == "revising"
    assert wi["rework_count"] == 1
    assert wi["latest_review"]["verdict"] == "NEEDS_REVISION"
    revise_run = wi["runs"][2]
    assert revise_run["run_kind"] == "revise"
    assert revise_run["agent_name"] == "claude-01"
    revise_prompt = db.get(EventRecord, revise_run["trigger_event_id"]).payload["content"]
    assert "补齐来源链接" in revise_prompt

    # Executor submits v2 -> v1 review becomes stale, Reviewer auto-dispatched again
    _agent_reply(
        client,
        env,
        "claude-01",
        revise_run,
        "# Draft v2\n已补充部分内容。\n```json:collab-result\n{\"summary\":\"v2\"}\n```",
    )
    in_rev2 = _get_plan(client, env, plan_id)
    assert in_rev2["work_items"][0]["latest_draft_version"] == 2
    rev1_db = db.get(CollabReview, wi["latest_review"]["id"])
    assert rev1_db.is_stale is True
    rev2_run = in_rev2["work_items"][0]["runs"][3]
    assert rev2_run["run_kind"] == "review"

    # Second NEEDS_REVISION exceeds rework_limit=1 -> Gate 2 rework_exceeded Escalation!
    _agent_reply(
        client,
        env,
        "codex-02",
        rev2_run,
        '```json:collab-verdict\n'
        '{"verdict":"NEEDS_REVISION","criteria_results":['
        '{"criterion_id":"ac_1","status":"pass","note":"ok"},'
        '{"criterion_id":"ac_2","status":"fail","note":"仍缺关键数据来源"}],'
        '"blocking_issues":[{"issue_id":"iss_02","type":"missing_evidence","action_required":"补充原始报表"}],'
        '"non_blocking_suggestions":[],"conflict_points":[]}\n```',
    )

    escalated = _get_plan(client, env, plan_id)
    assert escalated["plan"]["status"] == "needs_human"
    assert escalated["work_items"][0]["status"] == "needs_human"
    assert len(escalated["open_escalations"]) == 1
    assert escalated["open_escalations"][0]["kind"] == "rework_exceeded"


def test_conflict_escalation_permission_request_and_stop_ack(client, env, db):
    # 1) Permission request from Executor pauses at Gate 2
    detail = _create_and_approve(client, env)
    plan_id = detail["plan"]["id"]
    exec_run = detail["work_items"][0]["runs"][0]

    _agent_reply(
        client,
        env,
        "claude-01",
        exec_run,
        '需要读取额外目录。\n```json:collab-result\n'
        '{"summary":"申请读取权限","permission_request":{"action":"read_external_dir","resource":"../finance","reason":"需要成本数据"}}\n```',
    )
    paused = _get_plan(client, env, plan_id)
    assert paused["plan"]["status"] == "needs_human"
    assert paused["open_escalations"][0]["kind"] == "permission"

    # Resolve permission by denying & falling back -> resumes execution
    esc_id = paused["open_escalations"][0]["id"]
    res = client.post(
        f"/v1/collab/escalations/{esc_id}/resolve",
        headers=env["headers"],
        json={
            "network": env["id"],
            "action": "deny_and_fallback",
            "directive": "不要读取 finance 目录，用估算区间并标为假设。",
        },
    ).json()["data"]
    assert res["plan_status"] == "running"
    resumed_run = res["resumed_run"]

    # 2) Submit draft -> Reviewer emits ESCALATE_CONFLICT -> Gate 2 conflict card
    _agent_reply(
        client,
        env,
        "claude-01",
        resumed_run,
        "# Draft\n建议增加云同步。\n```json:collab-result\n{\"summary\":\"v1\"}\n```",
    )
    rev_run = _get_plan(client, env, plan_id)["work_items"][0]["runs"][-1]
    _agent_reply(
        client,
        env,
        "codex-02",
        rev_run,
        '```json:collab-verdict\n'
        '{"verdict":"ESCALATE_CONFLICT","criteria_results":[{"criterion_id":"ac_1","status":"pass","note":"ok"}],'
        '"blocking_issues":[],"non_blocking_suggestions":[],'
        '"conflict_points":[{"topic":"是否引入云同步","executor_view":"引入云同步","reviewer_view":"违反本地优先真相","evidence_refs":["v1#L2"]}]}\n```',
    )
    conflicted = _get_plan(client, env, plan_id)
    assert conflicted["plan"]["status"] == "needs_human"
    assert conflicted["open_escalations"][0]["kind"] == "conflict"

    # Resolve conflict & write decision to Truth -> resumes revise run
    c_esc_id = conflicted["open_escalations"][0]["id"]
    resolved = client.post(
        f"/v1/collab/escalations/{c_esc_id}/resolve",
        headers=env["headers"],
        json={
            "network": env["id"],
            "action": "adopt_option",
            "option_id": "opt_reviewer",
            "directive": "坚持纯本地，删除云同步章节。",
            "write_to_truth": True,
        },
    ).json()["data"]
    assert resolved["committed_truth_entry"] is not None
    revise_run = resolved["resumed_run"]

    # 3) Stop running agent -> stop_requested -> Connector posts stop_notice -> cancelled!
    wi_id = conflicted["work_items"][0]["id"]
    stop_res = client.post(
        f"/v1/collab/work-items/{wi_id}/stop",
        headers=env["headers"],
        json={"network": env["id"]},
    ).json()["data"]
    assert stop_res["status"] == "stop_requested"

    _agent_reply(
        client,
        env,
        "claude-01",
        revise_run,
        "Execution stopped by user.",
        extra_meta={"stop_notice": True, "stop_outcome": "stopped"},
    )
    run_db = db.get(CollabRun, revise_run["id"])
    assert run_db.status == "cancelled"


def test_format_repair_recovers_missing_fence_and_escalates_on_second_failure(client, env, db):
    detail = _create_and_approve(client, env)
    plan_id = detail["plan"]["id"]
    exec_run = detail["work_items"][0]["runs"][0]

    # Executor forgets ```json:collab-result -> orchestrator sends 1 format repair nudge
    _agent_reply(
        client,
        env,
        "claude-01",
        exec_run,
        "# 完整方案正文\n内容很充实但忘记加末尾 JSON 块。",
    )
    mid = _get_plan(client, env, plan_id)
    still_working = mid["work_items"][0]["runs"][0]
    assert still_working["status"] == "working"
    assert still_working["trigger_event_id"] != exec_run["trigger_event_id"]

    # Executor replies with ONLY the repaired JSON block -> orchestrator combines preserved body!
    _agent_reply(
        client,
        env,
        "claude-01",
        still_working,
        '```json:collab-result\n{"summary":"补发结构化元数据","assumptions":[]}\n```',
    )
    after_repair = _get_plan(client, env, plan_id)
    wi = after_repair["work_items"][0]
    assert wi["status"] == "in_review"
    assert wi["latest_draft_version"] == 1
    stored_rec = db.get(FileRecord, wi["latest_draft_file_id"])
    assert "完整方案正文" in env["store"].read(stored_rec.storage_key).decode("utf-8")

    # Reviewer fails format TWICE -> escalates agent_error instead of hanging!
    rev_run = wi["runs"][1]
    _agent_reply(client, env, "codex-02", rev_run, "我觉得还行，没问题。")
    rev_run_repaired = _get_plan(client, env, plan_id)["work_items"][0]["runs"][1]
    assert rev_run_repaired["status"] == "working"
    _agent_reply(client, env, "codex-02", rev_run_repaired, "还是不给 JSON。")

    errored = _get_plan(client, env, plan_id)
    assert errored["plan"]["status"] == "needs_human"
    assert errored["open_escalations"][0]["kind"] == "agent_error"
