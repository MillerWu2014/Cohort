import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Plus,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type { WorkspaceAgent } from "../../lib/types";
import { useI18n } from "../i18n";
import { ThinkingLoader } from "../vendor/affectui/thinking-loader";
import {
  validatePlanDraftBeforeApprove,
  type CollabPlanDetail,
  type WorkItemDraftInput,
} from "./collab-types";

export function PlanApprovalCard({
  detail,
  agents,
  busy,
  onSaveDraft,
  onApprove,
  onCancel,
  onOpenTruth,
}: {
  detail: CollabPlanDetail;
  agents: WorkspaceAgent[];
  busy: boolean;
  onSaveDraft: (input: {
    title: string;
    rework_limit: number;
    work_items: WorkItemDraftInput[];
  }) => Promise<void>;
  onApprove: (opts: {
    allow_single_agent_without_review: boolean;
    acknowledged_egress: boolean;
  }) => Promise<void>;
  onCancel: () => void;
  onOpenTruth: () => void;
}) {
  const { t } = useI18n();
  const isDraft = detail.plan.status === "draft";
  const plannerWorking =
    isDraft &&
    detail.plan.planner_runs.some(
      (r) => r.status === "working" || r.status === "queued",
    );

  const [collapsed, setCollapsed] = useState(!isDraft);
  const [title, setTitle] = useState(detail.plan.title);
  const [reworkLimit, setReworkLimit] = useState(detail.plan.rework_limit);
  const [allowSingle, setAllowSingle] = useState(false);
  const [items, setItems] = useState<WorkItemDraftInput[]>(() =>
    detail.work_items.map((wi) => ({
      id: wi.id,
      title: wi.title,
      objective: wi.objective,
      role: wi.role,
      executor_agent: wi.executor_agent,
      reviewer_agent: wi.reviewer_agent,
      input_file_ids: wi.input_file_ids,
      input_paths: wi.input_paths,
      acceptance_criteria: wi.acceptance_criteria,
      rework_limit: wi.rework_limit,
    })),
  );

  useEffect(() => {
    setTitle(detail.plan.title);
    setReworkLimit(detail.plan.rework_limit);
    setItems(
      detail.work_items.map((wi) => ({
        id: wi.id,
        title: wi.title,
        objective: wi.objective,
        role: wi.role,
        executor_agent: wi.executor_agent,
        reviewer_agent: wi.reviewer_agent,
        input_file_ids: wi.input_file_ids,
        input_paths: wi.input_paths,
        acceptance_criteria: wi.acceptance_criteria,
        rework_limit: wi.rework_limit,
      })),
    );
    if (!isDraft) setCollapsed(true);
  }, [detail.plan.id, detail.plan.status, detail.plan.updated_at, isDraft]);

  if (!isDraft && collapsed) {
    return (
      <div className="collab-card collab-card-compact">
        <button
          type="button"
          className="collab-compact-toggle"
          onClick={() => setCollapsed(false)}
        >
          <ChevronRight size={14} />
          <Check size={14} className="collab-ok" />
          <strong>{t("已确认计划")}</strong>
          <span>
            {detail.plan.title} ·{" "}
            {t("{0} 项任务", { "0": String(detail.work_items.length) })} ·{" "}
            {t("项目真相 v{0}", {
              "0": String(detail.plan.truth_snapshot_version),
            })}
          </span>
        </button>
      </div>
    );
  }

  const addItem = () => {
    const exec = agents[0]?.agentName || "";
    const rev = agents.find((a) => a.agentName !== exec)?.agentName || null;
    setItems((cur) => [
      ...cur,
      {
        title: "",
        objective: "",
        executor_agent: exec,
        reviewer_agent: rev,
        input_paths: [],
        acceptance_criteria: [
          { id: `ac_${cur.length + 1}_1`, text: "", required: true },
        ],
      },
    ]);
  };

  const hasSingleAgentItem = items.some((i) => !i.reviewer_agent);
  const validationError = validatePlanDraftBeforeApprove(items, allowSingle);

  const handleConfirmAndStart = async () => {
    await onSaveDraft({
      title: title.trim() || detail.plan.title,
      rework_limit: reworkLimit,
      work_items: items,
    });
    await onApprove({
      allow_single_agent_without_review: allowSingle,
      acknowledged_egress: true,
    });
  };

  return (
    <section className="collab-card" aria-label={t("计划确认卡")}>
      <header className="collab-card-head">
        <div className="collab-card-title">
          {!isDraft && (
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-label={t("折叠")}
            >
              <ChevronDown size={14} />
            </button>
          )}
          <span className="collab-gate-badge">{t("门禁 ① · 计划确认")}</span>
          {isDraft ? (
            <input
              className="collab-title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-label={t("计划标题")}
            />
          ) : (
            <strong>{detail.plan.title}</strong>
          )}
        </div>
        <button
          type="button"
          className="collab-link-btn"
          onClick={onOpenTruth}
        >
          {t("项目真相 v{0}", {
            "0": String(detail.plan.current_truth_version),
          })}
        </button>
      </header>

      {plannerWorking && (
        <div className="collab-planner-wait">
          <ThinkingLoader
            phases={[t("规划 Agent 正在拆解目标与验收标准…")]}
            phase={0}
            size="sm"
          />
        </div>
      )}

      <div className="collab-items-list">
        {items.map((item, idx) => (
          <div className="collab-work-item-box" key={item.id || idx}>
            <div className="collab-wi-row">
              <input
                type="text"
                disabled={!isDraft}
                placeholder={t("工作项标题")}
                value={item.title}
                onChange={(e) =>
                  setItems((cur) =>
                    cur.map((row, i) =>
                      i === idx ? { ...row, title: e.target.value } : row,
                    ),
                  )
                }
              />
              {isDraft && items.length > 1 && (
                <button
                  type="button"
                  aria-label={t("删除工作项")}
                  onClick={() =>
                    setItems((cur) => cur.filter((_, i) => i !== idx))
                  }
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
            <textarea
              rows={2}
              disabled={!isDraft}
              placeholder={t("交付要求与边界说明")}
              value={item.objective}
              onChange={(e) =>
                setItems((cur) =>
                  cur.map((row, i) =>
                    i === idx ? { ...row, objective: e.target.value } : row,
                  ),
                )
              }
            />
            <div className="collab-wi-agents">
              <label>
                <span>{t("执行者")}</span>
                <select
                  disabled={!isDraft}
                  value={item.executor_agent}
                  onChange={(e) => {
                    const nextExec = e.target.value;
                    setItems((cur) =>
                      cur.map((row, i) =>
                        i === idx
                          ? {
                              ...row,
                              executor_agent: nextExec,
                              reviewer_agent:
                                row.reviewer_agent === nextExec
                                  ? null
                                  : row.reviewer_agent,
                            }
                          : row,
                      ),
                    );
                  }}
                >
                  {agents.map((a) => (
                    <option key={a.agentName} value={a.agentName}>
                      {a.displayName || a.agentName}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{t("独立复核者")}</span>
                <select
                  disabled={!isDraft}
                  value={item.reviewer_agent || ""}
                  onChange={(e) =>
                    setItems((cur) =>
                      cur.map((row, i) =>
                        i === idx
                          ? { ...row, reviewer_agent: e.target.value || null }
                          : row,
                      ),
                    )
                  }
                >
                  <option value="">{t("无（仅单成员执行）")}</option>
                  {agents
                    .filter((a) => a.agentName !== item.executor_agent)
                    .map((a) => (
                      <option key={a.agentName} value={a.agentName}>
                        {a.displayName || a.agentName}
                      </option>
                    ))}
                </select>
              </label>
            </div>

            <div className="collab-criteria-editor">
              <div className="collab-sub-label">
                <span>{t("验收标准")}</span>
                {isDraft && (
                  <button
                    type="button"
                    className="collab-link-btn"
                    onClick={() =>
                      setItems((cur) =>
                        cur.map((row, i) =>
                          i === idx
                            ? {
                                ...row,
                                acceptance_criteria: [
                                  ...row.acceptance_criteria,
                                  {
                                    id: `ac_${row.acceptance_criteria.length + 1}`,
                                    text: "",
                                    required: true,
                                  },
                                ],
                              }
                            : row,
                        ),
                      )
                    }
                  >
                    <Plus size={12} /> {t("添加标准")}
                  </button>
                )}
              </div>
              {item.acceptance_criteria.map((c, cIdx) => (
                <div className="collab-criterion-row" key={c.id || cIdx}>
                  <input
                    type="text"
                    disabled={!isDraft}
                    placeholder={t("例如：覆盖 3 款竞品且关键数据标明来源")}
                    value={c.text}
                    onChange={(e) =>
                      setItems((cur) =>
                        cur.map((row, i) =>
                          i === idx
                            ? {
                                ...row,
                                acceptance_criteria: row.acceptance_criteria.map(
                                  (cr, ci) =>
                                    ci === cIdx
                                      ? { ...cr, text: e.target.value }
                                      : cr,
                                ),
                              }
                            : row,
                        ),
                      )
                    }
                  />
                  {isDraft && item.acceptance_criteria.length > 1 && (
                    <button
                      type="button"
                      aria-label={t("删除标准")}
                      onClick={() =>
                        setItems((cur) =>
                          cur.map((row, i) =>
                            i === idx
                              ? {
                                  ...row,
                                  acceptance_criteria:
                                    row.acceptance_criteria.filter(
                                      (_, ci) => ci !== cIdx,
                                    ),
                                }
                              : row,
                          ),
                        )
                      }
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {isDraft && (
        <>
          <div className="collab-card-controls">
            <button type="button" className="collab-link-btn" onClick={addItem}>
              <Plus size={13} /> {t("添加工作项")}
            </button>
            <label className="collab-inline-label">
              <span>{t("自动返工上限")}</span>
              <select
                value={reworkLimit}
                onChange={(e) => setReworkLimit(Number(e.target.value))}
              >
                <option value={0}>0</option>
                <option value={1}>1 ({t("推荐")})</option>
                <option value={2}>2</option>
              </select>
            </label>
          </div>

          {hasSingleAgentItem && (
            <label className="collab-warn-box">
              <AlertTriangle size={14} />
              <input
                type="checkbox"
                checked={allowSingle}
                onChange={(e) => setAllowSingle(e.target.checked)}
              />
              <span>{t("确认单成员执行（未启用独立复核）")}</span>
            </label>
          )}

          {detail.plan.egress_disclosures.length > 0 && (
            <div className="collab-disclosure-box">
              <ShieldAlert size={13} />
              <span>
                {t("外发提示：{0}", {
                  "0": detail.plan.egress_disclosures
                    .map((d) => `${d.display_name} (${d.provider})`)
                    .join(" · "),
                })}
              </span>
            </div>
          )}

          <footer className="collab-card-footer">
            <button
              type="button"
              className="subtle-button"
              disabled={busy}
              onClick={onCancel}
            >
              {t("取消计划")}
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={busy || !!validationError || plannerWorking}
              onClick={() => void handleConfirmAndStart()}
            >
              {t("确认并启动")}
            </button>
          </footer>
        </>
      )}
    </section>
  );
}
