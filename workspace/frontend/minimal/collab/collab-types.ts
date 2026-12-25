export type TruthKind =
  | "goal"
  | "constraint"
  | "decision"
  | "glossary"
  | "style_guide";

export type TruthStatus = "active" | "superseded" | "archived";

export interface TruthEntry {
  id: string;
  workspace_id: string;
  kind: TruthKind;
  title: string;
  content: string;
  status: TruthStatus;
  version: number;
  supersedes_id: string | null;
  source_plan_id: string | null;
  source_event_id: string | null;
  confirmed_by: string;
  confirmed_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export type PlanStatus =
  | "draft"
  | "approved"
  | "running"
  | "needs_human"
  | "ready_for_acceptance"
  | "accepted"
  | "cancelled";

export type WorkItemStatus =
  | "draft"
  | "queued"
  | "working"
  | "in_review"
  | "revising"
  | "needs_human"
  | "verified"
  | "accepted"
  | "failed"
  | "cancelled";

export type RunKind = "plan" | "execute" | "review" | "revise";
export type RunStatus =
  | "queued"
  | "working"
  | "completed"
  | "failed"
  | "stop_requested"
  | "cancelled";

export type ReviewVerdict = "PASS" | "NEEDS_REVISION" | "ESCALATE_CONFLICT";

export type EscalationKind =
  | "conflict"
  | "permission"
  | "rework_exceeded"
  | "missing_input"
  | "agent_error";

export type EscalationAction =
  | "adopt_option"
  | "custom_directive"
  | "grant_once"
  | "deny_and_fallback"
  | "reassign";

export interface AcceptanceCriterion {
  id: string;
  text: string;
  required: boolean;
}

export interface CriterionResult {
  criterion_id: string;
  status: "pass" | "fail" | "unverified";
  evidence_ref: string | null;
  note: string;
}

export interface BlockingIssue {
  issue_id: string;
  type: string;
  location: string | null;
  action_required: string;
}

export interface ConflictPoint {
  topic: string;
  executor_view: string;
  reviewer_view: string;
  evidence_refs: string[];
}

export interface CollabReview {
  id: string;
  plan_id: string;
  work_item_id: string;
  run_id: string;
  reviewed_file_id: string;
  reviewed_version: number;
  reviewer_agent: string;
  verdict: ReviewVerdict;
  criteria_results: CriterionResult[];
  blocking_issues: BlockingIssue[];
  non_blocking_suggestions: string[];
  conflict_points: ConflictPoint[];
  is_stale: boolean;
  created_at: string | null;
}

export interface CollabRun {
  id: string;
  plan_id: string;
  work_item_id: string | null;
  run_kind: RunKind;
  attempt: number;
  agent_name: string;
  trigger_event_id: string | null;
  reply_event_id: string | null;
  handoff_payload: Record<string, unknown> | null;
  context_pack_meta: Record<string, unknown> | null;
  status: RunStatus;
  output_file_id: string | null;
  output_version: number | null;
  summary: string | null;
  assumptions: string[];
  truth_candidates: TruthCandidate[];
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
}

export interface TruthCandidate {
  kind: TruthKind;
  title: string;
  content: string;
  supersedes_id?: string | null;
  source_work_item_id?: string;
}

export interface CollabWorkItem {
  id: string;
  plan_id: string;
  position: number;
  title: string;
  objective: string;
  role: "execute" | "synthesize";
  depends_on: string[];
  executor_agent: string;
  reviewer_agent: string | null;
  independent_review: boolean;
  owner_email: string;
  input_file_ids: string[];
  input_paths: string[];
  acceptance_criteria: AcceptanceCriterion[];
  status: WorkItemStatus;
  rework_count: number;
  rework_limit: number;
  latest_draft_version: number;
  latest_draft_file_id: string | null;
  latest_verdict_id: string | null;
  latest_review: CollabReview | null;
  runs: CollabRun[];
  created_at: string | null;
  updated_at: string | null;
}

export interface EgressDisclosure {
  agent_name: string;
  display_name: string;
  provider: string;
  scope: string;
}

export interface CollabPlanSummary {
  id: string;
  workspace_id: string;
  channel: string;
  title: string;
  goal_text: string;
  status: PlanStatus;
  planner_agent: string | null;
  rework_limit: number;
  max_concurrency: number;
  truth_snapshot_version: number;
  current_truth_version: number;
  owner_email: string;
  root_event_id: string | null;
  final_artifact_file_id: string | null;
  exported_relative_path: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface CollabPlanDetail {
  plan: CollabPlanSummary & {
    egress_disclosures: EgressDisclosure[];
    planner_runs: CollabRun[];
  };
  work_items: CollabWorkItem[];
  open_escalations: CollabEscalation[];
  truth_candidates_on_accept: TruthCandidate[];
}

export interface EscalationPosition {
  actor: string;
  stance: string;
  evidence_ref?: string;
}

export interface EscalationOption {
  id: string;
  label: string;
  action: EscalationAction;
  payload?: Record<string, unknown>;
}

export interface CollabEscalation {
  id: string;
  workspace_id: string;
  plan_id: string;
  work_item_id: string | null;
  run_id: string | null;
  kind: EscalationKind;
  status: "open" | "resolved" | "dismissed";
  title: string;
  summary: string;
  positions: EscalationPosition[];
  options: EscalationOption[];
  resolution: Record<string, unknown> | null;
  resolved_by: string | null;
  created_at: string | null;
  resolved_at: string | null;
}

export interface DraftVersionItem {
  version: number;
  file_id: string;
  filename: string;
  created_by_agent: string;
  run_id: string;
  summary: string | null;
  assumptions: string[];
  review: {
    id: string;
    verdict: ReviewVerdict;
    is_stale: boolean;
    blocking_count: number;
    reviewer_agent: string;
  } | null;
}

export type WorkbenchTab = "truth" | "review" | "artifacts" | "files";

export interface WorkItemDraftInput {
  id?: string;
  title: string;
  objective: string;
  role?: "execute" | "synthesize";
  executor_agent: string;
  reviewer_agent: string | null;
  input_file_ids?: string[];
  input_paths?: string[];
  acceptance_criteria: AcceptanceCriterion[];
  rework_limit?: number;
}

// ---------------------------------------------------------------------------
// Pure UI helper functions (unit-tested in collab.test.ts)
// ---------------------------------------------------------------------------

/** Returns 0..3 corresponding to the 4 stage pills: Plan -> Execute -> Review -> Accept. */
export function planStageIndex(detail: CollabPlanDetail): number {
  const status = detail.plan.status;
  if (status === "draft") return 0;
  if (status === "ready_for_acceptance" || status === "accepted") return 3;
  const anyReview = detail.work_items.some(
    (wi) => wi.status === "in_review" || wi.status === "verified" || wi.latest_review !== null,
  );
  if (anyReview) return 2;
  return 1;
}

export function hasTruthDrifted(plan: CollabPlanSummary): boolean {
  return (
    plan.status !== "draft" &&
    plan.status !== "accepted" &&
    plan.status !== "cancelled" &&
    plan.current_truth_version > plan.truth_snapshot_version
  );
}

export function reviewMatrixSummary(item: CollabWorkItem): {
  total: number;
  passed: number;
  failed: number;
  unverified: number;
  stale: boolean;
} {
  const criteria = item.acceptance_criteria || [];
  const rev = item.latest_review;
  const stale = Boolean(rev?.is_stale);
  if (!rev) {
    return {
      total: criteria.length,
      passed: 0,
      failed: 0,
      unverified: criteria.length,
      stale: false,
    };
  }
  const byId = new Map(rev.criteria_results.map((r) => [r.criterion_id, r.status]));
  let passed = 0;
  let failed = 0;
  let unverified = 0;
  for (const c of criteria) {
    const st = byId.get(c.id);
    if (st === "pass") passed += 1;
    else if (st === "fail") failed += 1;
    else unverified += 1;
  }
  return { total: criteria.length, passed, failed, unverified, stale };
}

export function validatePlanDraftBeforeApprove(
  items: WorkItemDraftInput[],
  allowSingleAgent: boolean,
): string | null {
  if (!items.length) return "EMPTY_WORK_ITEMS";
  for (const item of items) {
    if (!item.title.trim() || !item.objective.trim()) return "INCOMPLETE_WORK_ITEM";
    if (!item.acceptance_criteria.length) return "MISSING_ACCEPTANCE_CRITERIA";
    if (!item.executor_agent) return "MISSING_EXECUTOR";
    if (item.reviewer_agent && item.reviewer_agent === item.executor_agent)
      return "REVIEWER_MUST_BE_INDEPENDENT";
    if (!item.reviewer_agent && !allowSingleAgent)
      return "CONFIRM_NO_INDEPENDENT_REVIEW";
  }
  return null;
}

export function isPlanActiveStatus(status: PlanStatus): boolean {
  return (
    status === "draft" ||
    status === "approved" ||
    status === "running" ||
    status === "needs_human" ||
    status === "ready_for_acceptance"
  );
}
