import { useState } from "react";
import { Sparkles, X } from "lucide-react";
import type { WorkspaceAgent } from "../../lib/types";
import { useI18n } from "../i18n";
import type { WorkItemDraftInput } from "./collab-types";

export function PlanLaunchBar({
  agents,
  busy,
  onLaunch,
  onClose,
}: {
  agents: WorkspaceAgent[];
  busy: boolean;
  onLaunch: (input: {
    title: string;
    goal_text: string;
    mode: "manual" | "planner_draft";
    planner_agent?: string | null;
    rework_limit: number;
    work_items?: WorkItemDraftInput[];
  }) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [mode, setMode] = useState<"planner_draft" | "manual">("planner_draft");
  const [planner, setPlanner] = useState(() => agents[0]?.agentName || "");
  const [reworkLimit, setReworkLimit] = useState(1);

  const canSubmit =
    title.trim().length > 0 &&
    goal.trim().length > 0 &&
    (mode === "manual" || !!planner) &&
    !busy;

  const submit = async () => {
    if (!canSubmit) return;
    const defaultExec = agents[0]?.agentName || "";
    const defaultRev = agents.find((a) => a.agentName !== defaultExec)?.agentName || null;
    await onLaunch({
      title: title.trim(),
      goal_text: goal.trim(),
      mode,
      planner_agent: mode === "planner_draft" ? planner : null,
      rework_limit: reworkLimit,
      work_items:
        mode === "manual" && defaultExec
          ? [
              {
                title: title.trim(),
                objective: goal.trim(),
                executor_agent: defaultExec,
                reviewer_agent: defaultRev,
                acceptance_criteria: [
                  {
                    id: "ac_1",
                    text: t("完整回应核心目标，关键结论注明来源或假设"),
                    required: true,
                  },
                ],
              },
            ]
          : [],
    });
    onClose();
  };

  return (
    <div className="collab-launch-bar" role="region" aria-label={t("发起协作计划")}>
      <div className="collab-launch-head">
        <span>
          <Sparkles size={13} /> {t("发起多 Agent 协作计划")}
        </span>
        <button type="button" onClick={onClose} aria-label={t("关闭")}>
          <X size={14} />
        </button>
      </div>
      <div className="collab-launch-fields">
        <input
          type="text"
          placeholder={t("计划标题，例如：Q3 产品改版方案")}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <textarea
          rows={2}
          placeholder={t("输入目标、关键交付要求与边界…")}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
        />
        <div className="collab-launch-row">
          <label className="collab-inline-label">
            <input
              type="radio"
              checked={mode === "planner_draft"}
              onChange={() => setMode("planner_draft")}
            />
            {t("由规划 Agent 自动拆解")}
          </label>
          <label className="collab-inline-label">
            <input
              type="radio"
              checked={mode === "manual"}
              onChange={() => setMode("manual")}
            />
            {t("手动创建工作项")}
          </label>
          {mode === "planner_draft" && (
            <select
              aria-label={t("规划智能体")}
              value={planner}
              onChange={(e) => setPlanner(e.target.value)}
            >
              {agents.map((a) => (
                <option key={a.agentName} value={a.agentName}>
                  {a.displayName || a.agentName}
                </option>
              ))}
            </select>
          )}
          <select
            aria-label={t("自动返工上限")}
            value={reworkLimit}
            onChange={(e) => setReworkLimit(Number(e.target.value))}
          >
            <option value={0}>{t("不自动返工")}</option>
            <option value={1}>{t("最多自动返工 1 次")}</option>
            <option value={2}>{t("最多自动返工 2 次")}</option>
          </select>
          <button
            type="button"
            className="primary-button collab-sm-btn"
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {mode === "planner_draft" ? t("生成计划草案") : t("创建草案")}
          </button>
        </div>
      </div>
    </div>
  );
}
