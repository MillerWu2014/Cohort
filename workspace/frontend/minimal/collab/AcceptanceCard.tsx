import { useState } from "react";
import { CheckCircle2, ClipboardCheck } from "lucide-react";
import { useI18n } from "../i18n";
import {
  reviewMatrixSummary,
  type CollabPlanDetail,
  type TruthCandidate,
} from "./collab-types";

export function AcceptanceCard({
  detail,
  busy,
  onOpenReview,
  onAccept,
  onRequestRevision,
}: {
  detail: CollabPlanDetail;
  busy: boolean;
  onOpenReview: (workItemId: string) => void;
  onAccept: (input: {
    work_item_id: string | null;
    truth_entries_to_commit: TruthCandidate[];
    export_relative_path: string | null;
  }) => Promise<void>;
  onRequestRevision: (input: {
    work_item_id: string;
    feedback: string;
  }) => Promise<void>;
}) {
  const { t } = useI18n();
  const status = detail.plan.status;
  if (status !== "ready_for_acceptance" && status !== "accepted") return null;

  const primaryItem = detail.work_items[detail.work_items.length - 1] || null;
  const summary = primaryItem ? reviewMatrixSummary(primaryItem) : null;
  const [selectedTruths, setSelectedTruths] = useState<Set<number>>(
    () => new Set(detail.truth_candidates_on_accept.map((_, idx) => idx)),
  );
  const [exportPath, setExportPath] = useState("");
  const [revisingMode, setRevisingMode] = useState(false);
  const [feedback, setFeedback] = useState("");

  if (status === "accepted") {
    return (
      <div className="collab-card collab-card-accepted">
        <CheckCircle2 size={15} className="collab-ok" />
        <strong>{t("已验收定稿")}</strong>
        <span>
          {detail.plan.title}
          {detail.plan.exported_relative_path
            ? ` · ${detail.plan.exported_relative_path}`
            : ""}
        </span>
        {primaryItem && (
          <button
            type="button"
            className="collab-link-btn"
            onClick={() => onOpenReview(primaryItem.id)}
          >
            {t("查看交付物")}
          </button>
        )}
      </div>
    );
  }

  const toggleTruth = (idx: number) => {
    setSelectedTruths((cur) => {
      const next = new Set(cur);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  return (
    <section
      className="collab-card collab-card-acceptance"
      aria-label={t("最终验收卡")}
    >
      <header className="collab-card-head">
        <div className="collab-card-title">
          <span className="collab-gate-badge ok">
            <ClipboardCheck size={12} /> {t("门禁 ③ · 待验收")}
          </span>
          <strong>{detail.plan.title}</strong>
        </div>
        {primaryItem && (
          <button
            type="button"
            className="collab-link-btn"
            onClick={() => onOpenReview(primaryItem.id)}
          >
            {t("打开验收与对比")}
          </button>
        )}
      </header>

      {summary && (
        <p className="collab-acceptance-meta">
          {t("验收标准：{0}/{1} 通过", {
            "0": String(summary.passed),
            "1": String(summary.total),
          })}
          {!primaryItem?.independent_review && ` · ${t("未启用独立复核")}`}
        </p>
      )}

      {detail.truth_candidates_on_accept.length > 0 && (
        <div className="collab-truth-commit-box">
          <div className="collab-sub-label">
            <span>{t("验收后可回写到项目真相的结论")}</span>
          </div>
          {detail.truth_candidates_on_accept.map((cand, idx) => (
            <label className="collab-option-row" key={idx}>
              <input
                type="checkbox"
                checked={selectedTruths.has(idx)}
                onChange={() => toggleTruth(idx)}
              />
              <span>
                <strong>{cand.title}</strong>：{cand.content}
              </span>
            </label>
          ))}
        </div>
      )}

      {revisingMode ? (
        <div className="collab-revision-box">
          <textarea
            rows={2}
            placeholder={t("写明需要修改的具体内容或遗漏点…")}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
          />
          <div className="collab-card-footer">
            <button
              type="button"
              className="subtle-button"
              onClick={() => setRevisingMode(false)}
            >
              {t("取消")}
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={busy || !feedback.trim() || !primaryItem}
              onClick={async () => {
                if (!primaryItem) return;
                await onRequestRevision({
                  work_item_id: primaryItem.id,
                  feedback: feedback.trim(),
                });
                setFeedback("");
                setRevisingMode(false);
              }}
            >
              {t("发起定向修订")}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="collab-export-row">
            <input
              type="text"
              placeholder={t("可选：验收后记录目标相对路径，如 docs/plan.md")}
              value={exportPath}
              onChange={(e) => setExportPath(e.target.value)}
            />
          </div>
          <footer className="collab-card-footer">
            <button
              type="button"
              className="subtle-button"
              disabled={busy || !primaryItem}
              onClick={() => setRevisingMode(true)}
            >
              {t("提出修改")}
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={busy}
              onClick={() =>
                void onAccept({
                  work_item_id: primaryItem?.id || null,
                  truth_entries_to_commit: detail.truth_candidates_on_accept.filter(
                    (_, idx) => selectedTruths.has(idx),
                  ),
                  export_relative_path: exportPath.trim() || null,
                })
              }
            >
              {t("验收通过")}
            </button>
          </footer>
        </>
      )}
    </section>
  );
}
