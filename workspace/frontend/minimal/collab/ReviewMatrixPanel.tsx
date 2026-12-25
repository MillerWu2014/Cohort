import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileDiff,
  HelpCircle,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { Markdown } from "../Markdown";
import { useI18n } from "../i18n";
import type { CollabApi } from "./collab-api";
import {
  reviewMatrixSummary,
  type CollabPlanDetail,
  type DraftVersionItem,
} from "./collab-types";

interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

export function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  // Simple bounded LCS for concise Markdown drafts; falls back to block diff for very large files.
  if (a.length * b.length > 250_000) {
    return [
      ...a.map((text) => ({ kind: "del" as const, text })),
      ...b.map((text) => ({ kind: "add" as const, text })),
    ];
  }
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  );
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "del", text: a[i++] });
    } else {
      out.push({ kind: "add", text: b[j++] });
    }
  }
  while (i < m) out.push({ kind: "del", text: a[i++] });
  while (j < n) out.push({ kind: "add", text: b[j++] });
  return out;
}

export function ReviewMatrixPanel({
  api,
  detail,
  selectedWorkItemId,
  onSelectWorkItem,
}: {
  api: CollabApi | null;
  detail: CollabPlanDetail | null;
  selectedWorkItemId: string | null;
  onSelectWorkItem: (id: string) => void;
}) {
  const { t } = useI18n();
  const workItem =
    detail?.work_items.find((w) => w.id === selectedWorkItemId) ||
    detail?.work_items[detail.work_items.length - 1] ||
    null;

  const [versions, setVersions] = useState<DraftVersionItem[]>([]);
  const [selectedVersion, setSelectedVersion] = useState<number>(0);
  const [viewMode, setViewMode] = useState<"draft" | "diff">("draft");
  const [draftText, setDraftText] = useState("");
  const [prevDraftText, setPrevDraftText] = useState("");
  const [loadingDraft, setLoadingDraft] = useState(false);

  useEffect(() => {
    if (!api || !workItem) {
      setVersions([]);
      setSelectedVersion(0);
      setDraftText("");
      setPrevDraftText("");
      return;
    }
    let cancelled = false;
    void api
      .listVersions(workItem.id)
      .then((res) => {
        if (cancelled) return;
        setVersions(res.versions);
        const latest = res.versions[res.versions.length - 1]?.version || 0;
        setSelectedVersion(latest);
      })
      .catch(() => {
        if (!cancelled) setVersions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [api, workItem?.id, workItem?.latest_draft_version]);

  const currentVersionObj = useMemo(
    () => versions.find((v) => v.version === selectedVersion) || null,
    [versions, selectedVersion],
  );
  const previousVersionObj = useMemo(() => {
    const idx = versions.findIndex((v) => v.version === selectedVersion);
    return idx > 0 ? versions[idx - 1] : null;
  }, [versions, selectedVersion]);

  useEffect(() => {
    if (!api || !currentVersionObj) {
      setDraftText("");
      setPrevDraftText("");
      return;
    }
    let cancelled = false;
    setLoadingDraft(true);
    const loadPrev = previousVersionObj
      ? api.readFileText(previousVersionObj.file_id).catch(() => "")
      : Promise.resolve("");
    void Promise.all([
      api.readFileText(currentVersionObj.file_id).catch(() => ""),
      loadPrev,
    ]).then(([cur, prev]) => {
      if (cancelled) return;
      setDraftText(cur);
      setPrevDraftText(prev);
      setLoadingDraft(false);
    });
    return () => {
      cancelled = true;
    };
  }, [api, currentVersionObj?.file_id, previousVersionObj?.file_id]);

  const diffLines = useMemo(() => {
    if (viewMode !== "diff" || !previousVersionObj) return [];
    return computeLineDiff(prevDraftText, draftText);
  }, [viewMode, previousVersionObj, prevDraftText, draftText]);

  if (!detail || !workItem) {
    return (
      <p className="muted inspector-empty">
        {t("当前会话尚无协作计划。点击输入框工具栏的「发起计划」开始多 Agent 协同交付。")}
      </p>
    );
  }

  const summary = reviewMatrixSummary(workItem);
  const latestReview = workItem.latest_review;
  const resultById = new Map(
    (latestReview?.criteria_results || []).map((r) => [r.criterion_id, r]),
  );
  const latestAssumptions = currentVersionObj?.assumptions || [];

  return (
    <div className="collab-panel-body">
      {detail.work_items.length > 1 && (
        <div className="collab-panel-toolbar">
          <select
            aria-label={t("选择工作项")}
            value={workItem.id}
            onChange={(e) => onSelectWorkItem(e.target.value)}
          >
            {detail.work_items.map((wi) => (
              <option key={wi.id} value={wi.id}>
                {wi.title}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="collab-matrix-section">
        <div className="collab-panel-toolbar">
          <strong>
            {t("验收矩阵")} ({summary.passed}/{summary.total})
          </strong>
          {summary.stale && (
            <span className="collab-chip-warn">
              <RefreshCw size={11} /> {t("需复验")}
            </span>
          )}
        </div>
        <ul className="collab-criteria-matrix">
          {workItem.acceptance_criteria.map((c) => {
            const res = resultById.get(c.id);
            const st = summary.stale ? "stale" : res?.status || "unverified";
            return (
              <li key={c.id} className={`collab-matrix-row status-${st}`}>
                <span className="collab-matrix-icon">
                  {st === "pass" ? (
                    <CheckCircle2 size={14} className="collab-ok" />
                  ) : st === "fail" ? (
                    <XCircle size={14} className="collab-err" />
                  ) : st === "stale" ? (
                    <RefreshCw size={14} className="collab-warn" />
                  ) : (
                    <HelpCircle size={14} className="collab-muted" />
                  )}
                </span>
                <div className="collab-matrix-text">
                  <div>{c.text}</div>
                  {res?.note && <small>{res.note}</small>}
                  {res?.evidence_ref && (
                    <code className="collab-evidence-tag">
                      {res.evidence_ref}
                    </code>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {latestReview && latestReview.non_blocking_suggestions.length > 0 && (
        <details className="collab-details-box">
          <summary>
            {t("非阻断优化建议 ({0})", {
              "0": String(latestReview.non_blocking_suggestions.length),
            })}
          </summary>
          <ul>
            {latestReview.non_blocking_suggestions.map((s, idx) => (
              <li key={idx}>{s}</li>
            ))}
          </ul>
        </details>
      )}

      {latestAssumptions.length > 0 && (
        <details className="collab-details-box" open>
          <summary>
            <AlertCircle size={12} />{" "}
            {t("待核实假设 ({0})", {
              "0": String(latestAssumptions.length),
            })}
          </summary>
          <ul>
            {latestAssumptions.map((a, idx) => (
              <li key={idx}>{a}</li>
            ))}
          </ul>
        </details>
      )}

      <div className="collab-draft-section">
        <div className="collab-panel-toolbar">
          <div className="collab-version-bar">
            {versions.length > 0 ? (
              <select
                aria-label={t("草稿版本")}
                value={selectedVersion}
                onChange={(e) => {
                  setSelectedVersion(Number(e.target.value));
                  setViewMode("draft");
                }}
              >
                {versions.map((v) => (
                  <option key={v.version} value={v.version}>
                    v{v.version}
                    {v.review ? ` · ${v.review.verdict}` : ""}
                  </option>
                ))}
              </select>
            ) : (
              <span className="muted">{t("暂无草稿版本")}</span>
            )}
          </div>
          {previousVersionObj && (
            <button
              type="button"
              className="collab-link-btn"
              onClick={() =>
                setViewMode((m) => (m === "draft" ? "diff" : "draft"))
              }
            >
              <FileDiff size={12} />
              {viewMode === "diff"
                ? t("查看正文")
                : t("对比 v{0} → v{1}", {
                    "0": String(previousVersionObj.version),
                    "1": String(selectedVersion),
                  })}
            </button>
          )}
        </div>

        {loadingDraft ? (
          <p className="muted inspector-empty">{t("正在读取草稿…")}</p>
        ) : viewMode === "diff" && previousVersionObj ? (
          <pre className="collab-diff-view">
            {diffLines.map((line, idx) => (
              <div key={idx} className={`diff-line diff-${line.kind}`}>
                <span>
                  {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
                </span>
                {line.text}
              </div>
            ))}
          </pre>
        ) : draftText ? (
          <div className="collab-draft-markdown">
            <Markdown content={draftText} />
          </div>
        ) : (
          <p className="muted inspector-empty">
            {t("执行完成后，草稿正文与版本差异将展示在这里。")}
          </p>
        )}
      </div>
    </div>
  );
}
