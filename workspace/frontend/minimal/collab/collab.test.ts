import { describe, expect, it } from "vitest";
import { groupTranscript } from "../conversation";
import type { WorkspaceMessage } from "../../lib/types";
import {
  hasTruthDrifted,
  planStageIndex,
  reviewMatrixSummary,
  validatePlanDraftBeforeApprove,
  type CollabPlanDetail,
  type CollabWorkItem,
} from "./collab-types";
import { computeLineDiff } from "./ReviewMatrixPanel";

function sampleWorkItem(patch: Partial<CollabWorkItem> = {}): CollabWorkItem {
  return {
    id: "wi_1",
    plan_id: "pln_1",
    position: 0,
    title: "竞品对比",
    objective: "分析 3 款竞品",
    role: "execute",
    depends_on: [],
    executor_agent: "claude-01",
    reviewer_agent: "codex-02",
    independent_review: true,
    owner_email: "local@localhost",
    input_file_ids: [],
    input_paths: [],
    acceptance_criteria: [
      { id: "ac_1", text: "覆盖 3 款竞品", required: true },
      { id: "ac_2", text: "注明来源", required: true },
    ],
    status: "working",
    rework_count: 0,
    rework_limit: 1,
    latest_draft_version: 1,
    latest_draft_file_id: "file_1",
    latest_verdict_id: null,
    latest_review: null,
    runs: [],
    created_at: null,
    updated_at: null,
    ...patch,
  };
}

function sampleDetail(
  planPatch: Partial<CollabPlanDetail["plan"]> = {},
  wiPatch: Partial<CollabWorkItem> = {},
): CollabPlanDetail {
  return {
    plan: {
      id: "pln_1",
      workspace_id: "ws_1",
      channel: "session-1",
      title: "Q3 方案",
      goal_text: "完成方案",
      status: "running",
      planner_agent: "claude-01",
      rework_limit: 1,
      max_concurrency: 1,
      truth_snapshot_version: 2,
      current_truth_version: 2,
      owner_email: "local@localhost",
      root_event_id: null,
      final_artifact_file_id: null,
      exported_relative_path: null,
      created_at: null,
      updated_at: null,
      egress_disclosures: [],
      planner_runs: [],
      ...planPatch,
    },
    work_items: [sampleWorkItem(wiPatch)],
    open_escalations: [],
    truth_candidates_on_accept: [],
  };
}

describe("Collab V2 pure UI helpers", () => {
  it("computes stage index across draft, execute, review, and acceptance", () => {
    expect(planStageIndex(sampleDetail({ status: "draft" }))).toBe(0);
    expect(planStageIndex(sampleDetail({ status: "running" }, { status: "working" }))).toBe(1);
    expect(planStageIndex(sampleDetail({ status: "running" }, { status: "in_review" }))).toBe(2);
    expect(planStageIndex(sampleDetail({ status: "ready_for_acceptance" }))).toBe(3);
    expect(planStageIndex(sampleDetail({ status: "accepted" }))).toBe(3);
  });

  it("detects project truth drift only for active post-approval plans", () => {
    expect(hasTruthDrifted(sampleDetail({ status: "running", truth_snapshot_version: 1, current_truth_version: 2 }).plan)).toBe(true);
    expect(hasTruthDrifted(sampleDetail({ status: "draft", truth_snapshot_version: 1, current_truth_version: 2 }).plan)).toBe(false);
    expect(hasTruthDrifted(sampleDetail({ status: "accepted", truth_snapshot_version: 1, current_truth_version: 2 }).plan)).toBe(false);
  });

  it("summarizes review matrix counts and stale flag", () => {
    const wi = sampleWorkItem({
      latest_review: {
        id: "rev_1",
        plan_id: "pln_1",
        work_item_id: "wi_1",
        run_id: "run_2",
        reviewed_file_id: "file_1",
        reviewed_version: 1,
        reviewer_agent: "codex-02",
        verdict: "NEEDS_REVISION",
        criteria_results: [
          { criterion_id: "ac_1", status: "pass", evidence_ref: "v1#L1", note: "ok" },
          { criterion_id: "ac_2", status: "fail", evidence_ref: "v1#L5", note: "missing" },
        ],
        blocking_issues: [],
        non_blocking_suggestions: [],
        conflict_points: [],
        is_stale: true,
        created_at: null,
      },
    });
    expect(reviewMatrixSummary(wi)).toEqual({
      total: 2,
      passed: 1,
      failed: 1,
      unverified: 0,
      stale: true,
    });
  });

  it("validates Gate 1 plan drafts for independent reviewer and single-agent opt-in", () => {
    expect(validatePlanDraftBeforeApprove([], false)).toBe("EMPTY_WORK_ITEMS");
    expect(
      validatePlanDraftBeforeApprove(
        [
          {
            title: "Task",
            objective: "Obj",
            executor_agent: "claude-01",
            reviewer_agent: "claude-01",
            acceptance_criteria: [{ id: "ac_1", text: "ok", required: true }],
          },
        ],
        false,
      ),
    ).toBe("REVIEWER_MUST_BE_INDEPENDENT");
    expect(
      validatePlanDraftBeforeApprove(
        [
          {
            title: "Task",
            objective: "Obj",
            executor_agent: "claude-01",
            reviewer_agent: null,
            acceptance_criteria: [{ id: "ac_1", text: "ok", required: true }],
          },
        ],
        false,
      ),
    ).toBe("CONFIRM_NO_INDEPENDENT_REVIEW");
    expect(
      validatePlanDraftBeforeApprove(
        [
          {
            title: "Task",
            objective: "Obj",
            executor_agent: "claude-01",
            reviewer_agent: null,
            acceptance_criteria: [{ id: "ac_1", text: "ok", required: true }],
          },
        ],
        true,
      ),
    ).toBeNull();
  });

  it("computes line-level diff between draft versions", () => {
    const diff = computeLineDiff("# Title\nOld line\nKeep", "# Title\nNew line\nKeep");
    expect(diff).toEqual([
      { kind: "same", text: "# Title" },
      { kind: "del", text: "Old line" },
      { kind: "add", text: "New line" },
      { kind: "same", text: "Keep" },
    ]);
  });

  it("hides internal collab_dispatch and stop_requested events from main chat transcript", () => {
    const msg = (id: string, patch: Partial<WorkspaceMessage>): WorkspaceMessage => ({
      messageId: id,
      sessionId: "s1",
      senderType: "system",
      senderName: "Collab Orchestrator",
      content: "Internal prompt",
      messageType: "chat",
      mentions: [],
      targetAgents: [],
      metadata: {},
      createdAt: "2026-12-25T00:00:00Z",
      ...patch,
    });
    const visible = groupTranscript([
      msg("m1", { senderType: "human", senderName: "Me", content: "Hello" }),
      msg("m2", { messageType: "collab_dispatch", metadata: { collab: { hidden_in_main_stream: true } } }),
      msg("m3", { senderType: "human", messageType: "status", metadata: { stop_requested_agent: "claude-01" } }),
    ]);
    expect(visible).toHaveLength(1);
    expect(visible[0].kind === "message" && visible[0].message.messageId).toBe("m1");
  });
});
