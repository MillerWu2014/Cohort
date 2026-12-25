import { AlertTriangle, CheckCircle2, ClipboardCheck, OctagonX } from "lucide-react";
import { useI18n } from "../i18n";
import {
  hasTruthDrifted,
  planStageIndex,
  type CollabPlanDetail,
} from "./collab-types";

export function PlanStatusBar({
  detail,
  busy,
  onOpenReview,
  onOpenTruth,
  onStopActive,
  onCancelPlan,
}: {
  detail: CollabPlanDetail;
  busy: boolean;
  onOpenReview: () => void;
  onOpenTruth: () => void;
  onStopActive: (workItemId: string) => void;
  onCancelPlan: () => void;
}) {
  const { t } = useI18n();
  const stage = planStageIndex(detail);
  const stages = [t("确认计划"), t("执行"), t("复核"), t("验收")];
  const activeItem = detail.work_items.find(
    (wi) => wi.status === "working" || wi.status === "in_review" || wi.status === "revising",
  );
  const activeRun = activeItem?.runs
    .slice()
    .reverse()
    .find((r) => r.status === "working" || r.status === "stop_requested");
  const drifted = hasTruthDrifted(detail.plan);
  const terminal =
    detail.plan.status === "accepted" || detail.plan.status === "cancelled";

  return (
    <div className="collab-status-bar" role="region" aria-label={t("协作计划状态")}>
      <div className="collab-status-main">
        <span className={`collab-dot status-${detail.plan.status}`} />
        <strong className="collab-status-title" title={detail.plan.title}>
          {detail.plan.title}
        </strong>
        <div className="collab-stage-pills" aria-label={t("阶段进度")}>
          {stages.map((label, idx) => (
            <span
              key={label}
              className={
                idx < stage
                  ? "collab-pill done"
                  : idx === stage && !terminal
                    ? "collab-pill active"
                    : "collab-pill"
              }
            >
              {idx < stage && <CheckCircle2 size={10} />}
              {label}
            </span>
          ))}
        </div>
      </div>
      <div className="collab-status-actions">
        {drifted && (
          <button
            type="button"
            className="collab-chip-warn"
            onClick={onOpenTruth}
            title={t("项目真相已有新版本")}
          >
            <AlertTriangle size={12} />
            <span>{t("真相已更新")}</span>
          </button>
        )}
        <button
          type="button"
          className="collab-bar-btn"
          onClick={onOpenReview}
        >
          <ClipboardCheck size={13} />
          <span>{t("验收矩阵")}</span>
        </button>
        {activeItem && activeRun && (
          <button
            type="button"
            className="collab-bar-btn danger"
            disabled={busy || activeRun.status === "stop_requested"}
            onClick={() => onStopActive(activeItem.id)}
          >
            <OctagonX size={13} />
            <span>
              {activeRun.status === "stop_requested"
                ? t("正在停止…")
                : t("停止执行")}
            </span>
          </button>
        )}
        {!terminal && !activeRun && (
          <button
            type="button"
            className="collab-bar-btn"
            disabled={busy}
            onClick={onCancelPlan}
          >
            {t("取消计划")}
          </button>
        )}
      </div>
    </div>
  );
}
