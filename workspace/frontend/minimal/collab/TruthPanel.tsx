import { useState } from "react";
import { Archive, BookOpen, Edit3, Plus } from "lucide-react";
import { useI18n } from "../i18n";
import type { TruthEntry, TruthKind } from "./collab-types";

const KINDS: TruthKind[] = [
  "goal",
  "constraint",
  "decision",
  "glossary",
  "style_guide",
];

export function TruthPanel({
  truthVersion,
  entries,
  busy,
  onCreate,
  onUpdate,
  onArchive,
}: {
  truthVersion: number;
  entries: TruthEntry[];
  busy: boolean;
  onCreate: (input: {
    kind: TruthKind;
    title: string;
    content: string;
  }) => Promise<void>;
  onUpdate: (
    entryId: string,
    input: { title: string; content: string; create_revision: boolean },
  ) => Promise<void>;
  onArchive: (entryId: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<TruthKind | "all">("all");
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<TruthKind>("decision");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [createRevision, setCreateRevision] = useState(true);

  const kindLabel: Record<TruthKind, string> = {
    goal: t("目标"),
    constraint: t("约束"),
    decision: t("决策"),
    glossary: t("术语"),
    style_guide: t("风格"),
  };

  const visible =
    filter === "all" ? entries : entries.filter((e) => e.kind === filter);

  return (
    <div className="collab-panel-body">
      <div className="collab-panel-toolbar">
        <span className="collab-panel-ver">
          <BookOpen size={13} />{" "}
          {t("项目真相 v{0}", { "0": String(truthVersion) })}
        </span>
        <button
          type="button"
          className="collab-link-btn"
          onClick={() => setAdding((v) => !v)}
        >
          <Plus size={13} /> {t("新增条目")}
        </button>
      </div>

      <div className="collab-filter-pills" role="group" aria-label={t("按类型筛选")}>
        <button
          type="button"
          className={filter === "all" ? "active" : ""}
          onClick={() => setFilter("all")}
        >
          {t("全部")} ({entries.length})
        </button>
        {KINDS.map((k) => (
          <button
            key={k}
            type="button"
            className={filter === k ? "active" : ""}
            onClick={() => setFilter(k)}
          >
            {kindLabel[k]}
          </button>
        ))}
      </div>

      {adding && (
        <div className="collab-truth-form">
          <select
            aria-label={t("真相类型")}
            value={kind}
            onChange={(e) => setKind(e.target.value as TruthKind)}
          >
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {kindLabel[k]}
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder={t("标题，如：首期坚持纯本地与局域网")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <textarea
            rows={3}
            placeholder={t("具体约定、规则或已确认结论…")}
            value={content}
            onChange={(e) => setContent(e.target.value)}
          />
          <div className="collab-card-footer">
            <button
              type="button"
              className="subtle-button"
              onClick={() => setAdding(false)}
            >
              {t("取消")}
            </button>
            <button
              type="button"
              className="primary-button collab-sm-btn"
              disabled={busy || !title.trim() || !content.trim()}
              onClick={async () => {
                await onCreate({
                  kind,
                  title: title.trim(),
                  content: content.trim(),
                });
                setTitle("");
                setContent("");
                setAdding(false);
              }}
            >
              {t("保存条目")}
            </button>
          </div>
        </div>
      )}

      {visible.length === 0 ? (
        <p className="muted inspector-empty">
          {t("暂无项目真相条目。添加项目目标、约束或已确认决策后，所有协作 Agent 将自动对齐。")}
        </p>
      ) : (
        <div className="collab-truth-list">
          {visible.map((entry) => (
            <article className="collab-truth-item" key={entry.id}>
              {editingId === entry.id ? (
                <div className="collab-truth-form">
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                  />
                  <textarea
                    rows={3}
                    value={editContent}
                    onChange={(e) => setEditContent(e.target.value)}
                  />
                  <label className="collab-inline-label">
                    <input
                      type="checkbox"
                      checked={createRevision}
                      onChange={(e) => setCreateRevision(e.target.checked)}
                    />
                    <span>{t("保留旧版替代记录")}</span>
                  </label>
                  <div className="collab-card-footer">
                    <button
                      type="button"
                      className="subtle-button"
                      onClick={() => setEditingId(null)}
                    >
                      {t("取消")}
                    </button>
                    <button
                      type="button"
                      className="primary-button collab-sm-btn"
                      disabled={busy || !editTitle.trim() || !editContent.trim()}
                      onClick={async () => {
                        await onUpdate(entry.id, {
                          title: editTitle.trim(),
                          content: editContent.trim(),
                          create_revision: createRevision,
                        });
                        setEditingId(null);
                      }}
                    >
                      {t("保存")}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="collab-truth-head">
                    <span className="collab-kind-tag">
                      {kindLabel[entry.kind]}
                    </span>
                    <strong>{entry.title}</strong>
                    <div className="collab-truth-actions">
                      <button
                        type="button"
                        aria-label={t("编辑")}
                        onClick={() => {
                          setEditingId(entry.id);
                          setEditTitle(entry.title);
                          setEditContent(entry.content);
                          setCreateRevision(entry.kind === "decision");
                        }}
                      >
                        <Edit3 size={12} />
                      </button>
                      <button
                        type="button"
                        aria-label={t("归档")}
                        disabled={busy}
                        onClick={() => void onArchive(entry.id)}
                      >
                        <Archive size={12} />
                      </button>
                    </div>
                  </div>
                  <p className="collab-truth-content">{entry.content}</p>
                  <div className="collab-truth-meta">
                    <span>v{entry.version}</span>
                    {entry.supersedes_id && <span>{t("已替代旧版")}</span>}
                  </div>
                </>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
