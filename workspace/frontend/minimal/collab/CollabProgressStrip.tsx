import {
  CheckCircle2,
  Clock3,
  FileDiff,
  Loader2,
  OctagonX,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { CollabPlanDetail, CollabRun } from "./collab-types";

export function CollabProgressStrip({
  detail,
  agentLabel,
  onOpenReview,
  onRetry,
  busy,
}: {
  detail: CollabPlanDetail;
  agentLabel: (name: string) => string;
  onOpenReview: (workItemId: string) => void;
  onRetry: (workItemId: string) => void;
  busy: boolean;
}) {
  const { t } = useI18n();
  const hasRuns = detail.work_items.some((wi) => wi.runs.length > 0);
  if (!hasRuns) return null;

  const kindLabel = (kind: CollabRun["run_kind"]) => {
    if (kind === "execute") return t("执行起草");
    if (kind === "review") return t("独立复核");
    if (kind === "revise") return t("修订返工");
    return t("拆解规划");
  };

  return (
    <section className="collab-progress-strip" aria-label={t("协作推进时间线")}>
      {detail.work_items.map((wi) => (
        <div className="collab-progress-group" key={wi.id}>
          <div className="collab-progress-header">
            <strong>{wi.title}</strong>
            <div className="collab-progress-meta">
              {wi.latest_draft_version > 0 && (
                <button
                  type="button"
                  className="collab-link-btn"
                  onClick={() => onOpenReview(wi.id)}
                >
                  <FileDiff size={12} />{" "}
                  {t("查看 v{0} 与验收", {
                    "0": String(wi.latest_draft_version),
                  })}
                </button>
              )}
              {(wi.status === "failed" || wi.status === "cancelled") && (
                <button
                  type="button"
                  className="collab-link-btn"
                  disabled={busy}
                  onClick={() => onRetry(wi.id)}
                >
                  <RotateCcw size={12} /> {t("重试")}
                </button>
              )}
            </div>
          </div>
          <ol className="collab-run-list">
            {wi.runs.map((run) => (
              <li key={run.id} className={`collab-run-row status-${run.status}`}>
                <span className="collab-run-icon">
                  {run.status === "completed" ? (
                    <CheckCircle2 size={13} className="collab-ok" />
                  ) : run.status === "working" || run.status === "queued" ? (
                    <Loader2 size={13} className="spin" />
                  ) : run.status === "stop_requested" || run.status === "cancelled" ? (
                    <OctagonX size={13} className="collab-warn" />
                  ) : run.status === "failed" ? (
                    <XCircle size={13} className="collab-err" />
                  ) : (
                    <Clock3 size={13} />
                  )}
                </span>
                <span className="collab-run-actor">
                  {agentLabel(run.agent_name)}
                </span>
                <span className="collab-run-kind">{kindLabel(run.run_kind)}</span>
                <span className="collab-run-summary">
                  {run.output_version
                    ? t("产出 v{0}", { "0": String(run.output_version) }) +
                      (run.summary ? ` · ${run.summary}` : "")
                    : run.status === "stop_requested"
                      ? t("已发送停止请求，等待确认…")
                      : run.error_message || run.summary || t("进行中…")}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}
