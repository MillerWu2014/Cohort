import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import type { WorkspaceAgent } from "../../lib/types";
import { useI18n } from "../i18n";
import type {
  CollabEscalation,
  EscalationAction,
} from "./collab-types";

export function EscalationCard({
  escalation,
  agents,
  busy,
  onResolve,
}: {
  escalation: CollabEscalation;
  agents: WorkspaceAgent[];
  busy: boolean;
  onResolve: (
    escalationId: string,
    input: {
      action: EscalationAction;
      option_id?: string | null;
      directive?: string | null;
      write_to_truth: boolean;
      new_agent?: string | null;
    },
  ) => Promise<void>;
}) {
  const { t } = useI18n();
  const defaultOpt = escalation.options[0];
  const [action, setAction] = useState<EscalationAction>(
    defaultOpt?.action || "custom_directive",
  );
  const [optionId, setOptionId] = useState<string | null>(
    defaultOpt?.id || null,
  );
  const [directive, setDirective] = useState("");
  const [writeToTruth, setWriteToTruth] = useState(
    escalation.kind === "conflict",
  );
  const [newAgent, setNewAgent] = useState(agents[0]?.agentName || "");

  const kindLabel: Record<CollabEscalation["kind"], string> = {
    conflict: t("分歧待裁决"),
    permission: t("越权待审批"),
    rework_exceeded: t("返工已达上限"),
    missing_input: t("缺少输入材料"),
    agent_error: t("执行异常"),
  };

  const canSubmit =
    !busy &&
    (action !== "custom_directive" || directive.trim().length > 0) &&
    (action !== "reassign" || !!newAgent) &&
    (!writeToTruth || directive.trim().length > 0 || !!optionId);

  return (
    <section
      className="collab-card collab-card-escalation"
      role="region"
      aria-label={t("待裁决事项")}
    >
      <header className="collab-card-head">
        <div className="collab-card-title">
          <span className="collab-gate-badge warn">
            <AlertTriangle size={12} /> {t("门禁 ②")} ·{" "}
            {kindLabel[escalation.kind]}
          </span>
          <strong>{escalation.title}</strong>
        </div>
      </header>
      <p className="collab-escalation-summary">{escalation.summary}</p>

      {escalation.positions.length > 0 && (
        <div className="collab-positions">
          {escalation.positions.map((pos, idx) => (
            <div className="collab-position-item" key={idx}>
              <strong>{pos.actor}</strong>
              <span>{pos.stance}</span>
              {pos.evidence_ref && (
                <code className="collab-evidence-tag">{pos.evidence_ref}</code>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="collab-options">
        {escalation.options.map((opt) => (
          <label className="collab-option-row" key={opt.id}>
            <input
              type="radio"
              name={`esc-${escalation.id}`}
              checked={optionId === opt.id && action === opt.action}
              onChange={() => {
                setOptionId(opt.id);
                setAction(opt.action);
              }}
            />
            <span>{opt.label}</span>
          </label>
        ))}
        <label className="collab-option-row">
          <input
            type="radio"
            name={`esc-${escalation.id}`}
            checked={optionId === null && action === "custom_directive"}
            onChange={() => {
              setOptionId(null);
              setAction("custom_directive");
            }}
          />
          <span>{t("自定义裁决指示")}</span>
        </label>
      </div>

      {action === "reassign" && (
        <div className="collab-reassign-row">
          <span>{t("改派给")}</span>
          <select
            value={newAgent}
            onChange={(e) => setNewAgent(e.target.value)}
          >
            {agents.map((a) => (
              <option key={a.agentName} value={a.agentName}>
                {a.displayName || a.agentName}
              </option>
            ))}
          </select>
        </div>
      )}

      <textarea
        rows={2}
        className="collab-directive-input"
        placeholder={t("补充给执行者的明确指示或决定理由…")}
        value={directive}
        onChange={(e) => setDirective(e.target.value)}
      />

      <footer className="collab-card-footer">
        <label className="collab-inline-label">
          <input
            type="checkbox"
            checked={writeToTruth}
            onChange={(e) => setWriteToTruth(e.target.checked)}
          />
          <span>{t("同步记入项目真相")}</span>
        </label>
        <button
          type="button"
          className="primary-button"
          disabled={!canSubmit}
          onClick={() =>
            void onResolve(escalation.id, {
              action,
              option_id: optionId,
              directive:
                directive.trim() ||
                escalation.options.find((o) => o.id === optionId)?.label ||
                null,
              write_to_truth: writeToTruth,
              new_agent: action === "reassign" ? newAgent : null,
            })
          }
        >
          {t("提交裁决并继续")}
        </button>
      </footer>
    </section>
  );
}
