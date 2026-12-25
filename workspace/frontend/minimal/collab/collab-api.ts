import { API_BASE, type Project } from "../api";
import type {
  CollabEscalation,
  CollabPlanDetail,
  CollabPlanSummary,
  CollabRun,
  DraftVersionItem,
  EscalationAction,
  TruthCandidate,
  TruthEntry,
  TruthKind,
  WorkItemDraftInput,
} from "./collab-types";

export class CollabApiError extends Error {
  status: number;
  errorCode?: string;
  data?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    data?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.data = data;
    this.errorCode =
      typeof data?.error_code === "string" ? data.error_code : undefined;
  }
}

export class CollabApi {
  private readonly baseUrl: string;
  private readonly network: string;
  private readonly token: string;
  private readonly bearer?: string;

  constructor(project: Project) {
    this.baseUrl = (project.endpoint || API_BASE).replace(/\/$/, "");
    this.network = project.slug;
    this.token = project.token;
    this.bearer = project.bearer;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (this.token) h["X-Workspace-Token"] = this.token;
    if (this.bearer) h["Authorization"] = `Bearer ${this.bearer}`;
    return h;
  }

  private async request<T>(
    path: string,
    method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
    body?: Record<string, unknown>,
  ): Promise<T> {
    const url =
      method === "GET" || method === "DELETE"
        ? `${this.baseUrl}/v1/collab${path}${path.includes("?") ? "&" : "?"}network=${encodeURIComponent(this.network)}`
        : `${this.baseUrl}/v1/collab${path}`;
    const res = await fetch(url, {
      method,
      headers: this.headers(),
      body:
        method === "GET" || method === "DELETE"
          ? undefined
          : JSON.stringify({ network: this.network, ...(body || {}) }),
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: unknown;
    };
    if (!res.ok || (json.code && json.code !== 0 && json.code !== 200)) {
      throw new CollabApiError(
        json.message || `Request failed (${res.status})`,
        res.status,
        (json.data && typeof json.data === "object"
          ? (json.data as Record<string, unknown>)
          : undefined),
      );
    }
    return json.data as T;
  }

  // ── Project Truth ──

  listTruth(opts?: { kind?: TruthKind; status?: string }) {
    const q = new URLSearchParams();
    if (opts?.kind) q.set("kind", opts.kind);
    if (opts?.status) q.set("status", opts.status);
    const qs = q.toString();
    return this.request<{ truth_version: number; entries: TruthEntry[] }>(
      `/truth${qs ? `?${qs}` : ""}`,
      "GET",
    );
  }

  createTruth(input: {
    kind: TruthKind;
    title: string;
    content: string;
    supersedes_id?: string | null;
    source_plan_id?: string | null;
  }) {
    return this.request<{ truth_version: number; entry: TruthEntry }>(
      "/truth",
      "POST",
      input as Record<string, unknown>,
    );
  }

  updateTruth(
    entryId: string,
    input: {
      title?: string;
      content?: string;
      status?: string;
      create_revision?: boolean;
    },
  ) {
    return this.request<{ truth_version: number; entry: TruthEntry }>(
      `/truth/${encodeURIComponent(entryId)}`,
      "PATCH",
      input as Record<string, unknown>,
    );
  }

  archiveTruth(entryId: string) {
    return this.request<{ truth_version: number; id: string; status: string }>(
      `/truth/${encodeURIComponent(entryId)}`,
      "DELETE",
    );
  }

  // ── Plans & Gate 1 ──

  listPlans(opts?: { channel?: string; status?: string }) {
    const q = new URLSearchParams();
    if (opts?.channel) q.set("channel", opts.channel);
    if (opts?.status) q.set("status", opts.status);
    const qs = q.toString();
    return this.request<{
      plans: CollabPlanSummary[];
      active_plan_id: string | null;
    }>(`/plans${qs ? `?${qs}` : ""}`, "GET");
  }

  createPlan(input: {
    channel: string;
    title: string;
    goal_text: string;
    mode: "manual" | "planner_draft";
    planner_agent?: string | null;
    rework_limit?: number;
    work_items?: WorkItemDraftInput[];
  }) {
    return this.request<CollabPlanDetail>(
      "/plans",
      "POST",
      input as Record<string, unknown>,
    );
  }

  getPlan(planId: string) {
    return this.request<CollabPlanDetail>(
      `/plans/${encodeURIComponent(planId)}`,
      "GET",
    );
  }

  updatePlan(
    planId: string,
    input: {
      title?: string;
      goal_text?: string;
      planner_agent?: string | null;
      rework_limit?: number;
      work_items?: WorkItemDraftInput[];
    },
  ) {
    return this.request<CollabPlanDetail>(
      `/plans/${encodeURIComponent(planId)}`,
      "PATCH",
      input as Record<string, unknown>,
    );
  }

  approvePlan(
    planId: string,
    opts?: {
      allow_single_agent_without_review?: boolean;
      acknowledged_egress?: boolean;
    },
  ) {
    return this.request<CollabPlanDetail>(
      `/plans/${encodeURIComponent(planId)}/approve`,
      "POST",
      opts as Record<string, unknown>,
    );
  }

  cancelPlan(planId: string) {
    return this.request<
      CollabPlanDetail & { stop_requested_run_ids?: string[] }
    >(`/plans/${encodeURIComponent(planId)}/cancel`, "POST");
  }

  // ── Work Items & Gate 3 ──

  listVersions(workItemId: string) {
    return this.request<{
      work_item_id: string;
      versions: DraftVersionItem[];
    }>(`/work-items/${encodeURIComponent(workItemId)}/versions`, "GET");
  }

  retryWorkItem(workItemId: string) {
    return this.request<{ run: CollabRun; work_item_status: string }>(
      `/work-items/${encodeURIComponent(workItemId)}/retry`,
      "POST",
    );
  }

  stopWorkItem(workItemId: string) {
    return this.request<{
      run_id: string;
      agent_name: string;
      status: string;
      scope: string;
    }>(`/work-items/${encodeURIComponent(workItemId)}/stop`, "POST");
  }

  acceptPlan(
    planId: string,
    input: {
      work_item_id?: string | null;
      truth_entries_to_commit?: TruthCandidate[];
      export_relative_path?: string | null;
    },
  ) {
    return this.request<
      CollabPlanDetail & { committed_truth_entries: TruthEntry[] }
    >(
      `/plans/${encodeURIComponent(planId)}/accept`,
      "POST",
      input as Record<string, unknown>,
    );
  }

  requestRevision(
    planId: string,
    input: {
      work_item_id: string;
      feedback: string;
      failed_criteria_ids?: string[];
      reset_rework_budget?: boolean;
    },
  ) {
    return this.request<CollabPlanDetail>(
      `/plans/${encodeURIComponent(planId)}/request-revision`,
      "POST",
      input as Record<string, unknown>,
    );
  }

  // ── Gate 2 Escalations ──

  listEscalations(status = "open") {
    return this.request<{
      open_count: number;
      escalations: CollabEscalation[];
    }>(`/escalations?status=${encodeURIComponent(status)}`, "GET");
  }

  resolveEscalation(
    escalationId: string,
    input: {
      action: EscalationAction;
      option_id?: string | null;
      directive?: string | null;
      write_to_truth?: boolean;
      truth_entry?: TruthCandidate | null;
      new_agent?: string | null;
    },
  ) {
    return this.request<{
      escalation: CollabEscalation;
      committed_truth_entry: TruthEntry | null;
      resumed_run: CollabRun | null;
      plan_status: string;
    }>(
      `/escalations/${encodeURIComponent(escalationId)}/resolve`,
      "POST",
      input as Record<string, unknown>,
    );
  }

  async readFileText(fileId: string): Promise<string> {
    const h: Record<string, string> = {};
    if (this.token) h["X-Workspace-Token"] = this.token;
    if (this.bearer) h["Authorization"] = `Bearer ${this.bearer}`;
    const res = await fetch(
      `${this.baseUrl}/v1/files/${encodeURIComponent(fileId)}/content?network=${encodeURIComponent(this.network)}`,
      { headers: h, signal: AbortSignal.timeout(15_000) },
    );
    if (!res.ok) throw new Error(`Failed to read draft (${res.status})`);
    return res.text();
  }
}
