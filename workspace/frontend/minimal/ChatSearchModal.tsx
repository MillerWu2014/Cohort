import { useEffect, useMemo, useRef, useState } from "react";
import { Folder, MessageSquare, Search, X } from "lucide-react";
import type { NetworkChannel } from "../lib/types";
import { local, projectApi, type Project } from "./api";
import {
  buildSnippet,
  filterSessionsForSearch,
  isFreeConversationProject,
  mergeMessageSearchHits,
  normalizeTimestampMs,
  projectMatchesScope,
  splitHighlightSegments,
  type ChatSearchHit,
  type LocalSearchMessageRow,
  type MessageSearchHit,
  type SearchScope,
} from "./chat-search";
import { channelName, projectKey } from "./helpers";
import { useI18n } from "./i18n";
import { formatRelativeAge } from "./sidebar-tree";

function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = useMemo(() => splitHighlightSegments(text, query), [text, query]);
  return (
    <>
      {segments.map((seg, i) =>
        seg.match ? (
          <mark key={i} className="search-highlight">
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

export function ChatSearchModal({
  projects,
  sessionsByProject,
  activeProject,
  activeSessions,
  apiOnline,
  onSelectSession,
  onSelectMessage,
  onClose,
}: {
  projects: Project[];
  sessionsByProject: Record<string, NetworkChannel[]>;
  activeProject: Project | undefined;
  activeSessions: NetworkChannel[];
  apiOnline: boolean;
  onSelectSession: (project: Project, channelId: string) => void;
  onSelectMessage: (project: Project, channelId: string, messageId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<SearchScope>("all");
  const [messageHits, setMessageHits] = useState<MessageSearchHit[]>([]);
  const [searchingMessages, setSearchingMessages] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const activeProjectKey = activeProject ? projectKey(activeProject) : "";
  const canFilterCurrent = !!activeProject && !isFreeConversationProject(activeProject);
  const effectiveScope: SearchScope =
    scope === "current" && !canFilterCurrent ? "all" : scope;
  const trimmedQuery = query.trim();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const sessionHits = useMemo(
    () =>
      filterSessionsForSearch({
        projects,
        sessionsByProject,
        activeProjectKey,
        activeSessions,
        query,
        scope: effectiveScope,
        fallbackTitle: t("未命名会话"),
        freeConversationLabel: t("自由对话"),
      }),
    [
      projects,
      sessionsByProject,
      activeProjectKey,
      activeSessions,
      query,
      effectiveScope,
      t,
    ],
  );

  useEffect(() => {
    if (!trimmedQuery) {
      setMessageHits([]);
      setSearchingMessages(false);
      return;
    }

    let cancelled = false;
    setSearchingMessages(true);
    const timer = setTimeout(() => {
      void (async () => {
        const collected: MessageSearchHit[] = [];
        const localBySlug = new Map<string, Project>();
        const remoteTargets: Project[] = [];

        for (const p of projects) {
          if (!projectMatchesScope(p, effectiveScope, activeProjectKey)) continue;
          if (p.endpoint) remoteTargets.push(p);
          else localBySlug.set(p.slug, p);
        }

        const tasks: Promise<void>[] = [];

        if (apiOnline && localBySlug.size > 0) {
          tasks.push(
            (async () => {
              const params = new URLSearchParams({
                q: trimmedQuery,
                limit: "25",
              });
              if (effectiveScope === "current" && activeProject && !activeProject.endpoint) {
                params.set("project", activeProject.slug);
              } else if (effectiveScope === "conversations") {
                params.set("scope", "conversations");
              } else {
                params.set("scope", "all");
              }
              const data = await local<{
                query: string;
                messages: LocalSearchMessageRow[];
              }>(`/search?${params.toString()}`);
              const now = Date.now();
              for (const row of data.messages || []) {
                const targetProject = localBySlug.get(row.projectSlug);
                if (!targetProject) continue;
                const free = isFreeConversationProject(targetProject);
                const ts = normalizeTimestampMs(row.timestamp);
                collected.push({
                  kind: "message",
                  key: `msg:${projectKey(targetProject)}:${row.messageId}`,
                  project: targetProject,
                  channelId: row.channel,
                  channelTitle: row.channelTitle || t("未命名会话"),
                  projectName: free ? t("自由对话") : targetProject.name,
                  isFreeConversation: free,
                  messageId: row.messageId,
                  senderName: row.senderName || "",
                  senderType: row.senderType || "human",
                  content: row.content,
                  snippet: buildSnippet(row.content, trimmedQuery),
                  timestampMs: ts,
                  age: formatRelativeAge({ last_event_at: ts }, now),
                });
              }
            })().catch(() => {
              // Keep client-side session hits usable even if backend search fails.
            }),
          );
        }

        for (const remote of remoteTargets) {
          tasks.push(
            (async () => {
              const res = await projectApi(remote).pollEvents({
                type: "workspace.message",
                search: trimmedQuery,
                excludeMessageTypes: ["thinking", "status", "todos"],
                sort: "desc",
                limit: 15,
              });
              const pKey = projectKey(remote);
              const knownChannels = sessionsByProject[pKey] || [];
              const titleByChannel = new Map(
                knownChannels.map((c) => [channelName(c), c.title || channelName(c)]),
              );
              const now = Date.now();
              for (const ev of res.events || []) {
                if (!ev.target?.startsWith("channel/")) continue;
                const chId = ev.target.slice("channel/".length);
                const payload = (ev.payload || {}) as Record<string, unknown>;
                const meta = (ev.metadata || {}) as Record<string, unknown>;
                if (meta.recalled || meta.routing_assignment) continue;
                const content = typeof payload.content === "string" ? payload.content : "";
                if (!content.trim()) continue;
                const ts = normalizeTimestampMs(ev.timestamp);
                collected.push({
                  kind: "message",
                  key: `msg:${pKey}:${ev.id}`,
                  project: remote,
                  channelId: chId,
                  channelTitle: titleByChannel.get(chId) || chId,
                  projectName: remote.name,
                  isFreeConversation: false,
                  messageId: ev.id,
                  senderName:
                    typeof payload.sender_name === "string"
                      ? payload.sender_name
                      : (ev.source || "").split(":").pop() || "",
                  senderType:
                    typeof payload.sender_type === "string"
                      ? payload.sender_type
                      : ev.source?.startsWith("human:")
                        ? "human"
                        : "agent",
                  content,
                  snippet: buildSnippet(content, trimmedQuery),
                  timestampMs: ts,
                  age: formatRelativeAge({ last_event_at: ts }, now),
                });
              }
            })().catch(() => {
              // Ignore unreachable remote projects during cross-project search.
            }),
          );
        }

        await Promise.all(tasks);
        if (!cancelled) {
          setMessageHits(mergeMessageSearchHits(collected, 30));
          setSearchingMessages(false);
        }
      })();
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    trimmedQuery,
    projects,
    effectiveScope,
    activeProjectKey,
    activeProject,
    apiOnline,
    sessionsByProject,
    t,
  ]);

  const allHits: ChatSearchHit[] = useMemo(
    () => (trimmedQuery ? [...sessionHits, ...messageHits] : sessionHits),
    [trimmedQuery, sessionHits, messageHits],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [trimmedQuery, effectiveScope, allHits.length]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-search-index="${activeIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const activateHit = (hit: ChatSearchHit) => {
    if (hit.kind === "session") {
      onSelectSession(hit.project, hit.channelId);
    } else {
      onSelectMessage(hit.project, hit.channelId, hit.messageId);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (!allHits.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((idx) => (idx + 1) % allHits.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((idx) => (idx - 1 + allHits.length) % allHits.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = allHits[activeIndex];
      if (target) activateHit(target);
    }
  };

  return (
    <div
      className="search-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("搜索会话与消息")}
        onKeyDown={handleKeyDown}
      >
        <div className="search-input-row">
          <Search size={16} className="search-input-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="search-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("搜索会话标题或聊天内容…")}
            aria-label={t("搜索会话标题或聊天内容…")}
          />
          {query && (
            <button
              type="button"
              className="search-clear-btn"
              title={t("清空搜索")}
              aria-label={t("清空搜索")}
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              <X size={14} />
            </button>
          )}
          <kbd className="search-esc-badge" aria-hidden="true">
            Esc
          </kbd>
        </div>

        <div className="search-scope-bar" role="tablist" aria-label={t("搜索范围")}>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveScope === "all"}
            className={`search-scope-pill${effectiveScope === "all" ? " active" : ""}`}
            onClick={() => setScope("all")}
          >
            {t("全部")}
          </button>
          {canFilterCurrent && activeProject && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveScope === "current"}
              className={`search-scope-pill${effectiveScope === "current" ? " active" : ""}`}
              onClick={() => setScope("current")}
              title={activeProject.name}
            >
              <Folder size={11} aria-hidden="true" />
              <span>{t("当前项目")}</span>
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={effectiveScope === "conversations"}
            className={`search-scope-pill${effectiveScope === "conversations" ? " active" : ""}`}
            onClick={() => setScope("conversations")}
          >
            {t("自由对话")}
          </button>
        </div>

        <div className="search-results" ref={listRef} role="listbox">
          {!trimmedQuery ? (
            <>
              <div className="search-group-label">{t("最近会话")}</div>
              {sessionHits.length === 0 ? (
                <div className="search-empty">{t("暂无可搜索的会话")}</div>
              ) : (
                sessionHits.map((hit, index) => (
                  <button
                    key={hit.key}
                    type="button"
                    role="option"
                    aria-selected={activeIndex === index}
                    data-search-index={index}
                    className={`search-item${activeIndex === index ? " active" : ""}`}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => activateHit(hit)}
                  >
                    <span className="search-item-icon" aria-hidden="true">
                      <MessageSquare size={14} />
                    </span>
                    <span className="search-item-main">
                      <span className="search-item-top">
                        <span className="search-item-title">{hit.title}</span>
                        <span className="search-item-badge">
                          {!hit.isFreeConversation && <Folder size={10} />}
                          <span>{hit.projectName}</span>
                        </span>
                      </span>
                    </span>
                    {hit.age && <span className="search-item-age">{hit.age}</span>}
                  </button>
                ))
              )}
            </>
          ) : (
            <>
              {sessionHits.length > 0 && (
                <>
                  <div className="search-group-label">
                    {t("匹配的会话")} ({sessionHits.length})
                  </div>
                  {sessionHits.map((hit, index) => (
                    <button
                      key={hit.key}
                      type="button"
                      role="option"
                      aria-selected={activeIndex === index}
                      data-search-index={index}
                      className={`search-item${activeIndex === index ? " active" : ""}`}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => activateHit(hit)}
                    >
                      <span className="search-item-icon" aria-hidden="true">
                        <MessageSquare size={14} />
                      </span>
                      <span className="search-item-main">
                        <span className="search-item-top">
                          <span className="search-item-title">
                            <HighlightedText text={hit.title} query={trimmedQuery} />
                          </span>
                          <span className="search-item-badge">
                            {!hit.isFreeConversation && <Folder size={10} />}
                            <span>{hit.projectName}</span>
                          </span>
                        </span>
                      </span>
                      {hit.age && <span className="search-item-age">{hit.age}</span>}
                    </button>
                  ))}
                </>
              )}

              {(searchingMessages || messageHits.length > 0) && (
                <>
                  <div className="search-group-label">
                    {searchingMessages
                      ? t("正在搜索对话内容…")
                      : `${t("匹配的对话内容")} (${messageHits.length})`}
                  </div>
                  {messageHits.map((hit, idx) => {
                    const globalIdx = sessionHits.length + idx;
                    return (
                      <button
                        key={hit.key}
                        type="button"
                        role="option"
                        aria-selected={activeIndex === globalIdx}
                        data-search-index={globalIdx}
                        className={`search-item search-item-message${activeIndex === globalIdx ? " active" : ""}`}
                        onMouseEnter={() => setActiveIndex(globalIdx)}
                        onClick={() => activateHit(hit)}
                      >
                        <span className="search-item-main">
                          <span className="search-item-top">
                            <span className="search-item-title">{hit.channelTitle}</span>
                            <span className="search-item-badge">
                              {!hit.isFreeConversation && <Folder size={10} />}
                              <span>{hit.projectName}</span>
                            </span>
                          </span>
                          <span className="search-item-snippet">
                            {hit.senderName && (
                              <strong className="search-item-sender">
                                {hit.senderName}:{" "}
                              </strong>
                            )}
                            <HighlightedText text={hit.snippet} query={trimmedQuery} />
                          </span>
                        </span>
                        {hit.age && <span className="search-item-age">{hit.age}</span>}
                      </button>
                    );
                  })}
                </>
              )}

              {!searchingMessages && sessionHits.length === 0 && messageHits.length === 0 && (
                <div className="search-empty">{t("未找到匹配的会话或消息")}</div>
              )}
            </>
          )}
        </div>

        <div className="search-footer">
          <span>{t("↑↓ 选择 · Enter 打开 · Esc 关闭")}</span>
        </div>
      </div>
    </div>
  );
}
