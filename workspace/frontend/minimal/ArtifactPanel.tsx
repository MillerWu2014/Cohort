import {
  AtSign,
  File,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  Image,
  Package,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { AgentIcon } from "./Brand";
import { Markdown } from "./Markdown";
import { FileContextTarget } from "./FileMenu";
import { IconButton } from "./components";
import { useI18n } from "./i18n";
import {
  changeLabels,
  ChangeStats,
  DiffText,
  FilePatch,
  folderHasChanges,
  useProjectChanges,
  type ChangeScope,
  type ParsedChange,
} from "./ChangePanel";
import { native, nativeAvailable, type Project } from "./api";
import {
  agentOwnerLabel,
  agentSourceKind,
  agentStatusKind,
  isLocalMemberEmail,
  memberDisplayName,
  sortRosterAgents,
  sortTeamMembers,
} from "./roster";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { artifactKind, type Artifact, type ArtifactKind } from "./artifacts";
import { bytes, label as formatAgentLabel, time as formatTime } from "./helpers";
import type { FileEntry, InspectorTab, Preview } from "./model";
import type { TeamMember, WorkspaceAgent, WorkspaceMessage } from "../lib/types";
import type { CollabApi } from "./collab/collab-api";
import type {
  CollabPlanDetail,
  TruthEntry,
  TruthKind,
  WorkbenchTab,
} from "./collab/collab-types";
import { TruthPanel } from "./collab/TruthPanel";
import { ReviewMatrixPanel } from "./collab/ReviewMatrixPanel";

export interface CollabInspectorProps {
  api: CollabApi | null;
  activeTab: WorkbenchTab | null;
  tabRevision: number;
  truthVersion: number;
  truthEntries: TruthEntry[];
  activePlan: CollabPlanDetail | null;
  selectedWorkItemId: string | null;
  onSelectWorkItem: (id: string) => void;
  busy: boolean;
  onCreateTruth: (input: { kind: TruthKind; title: string; content: string }) => Promise<void>;
  onUpdateTruth: (
    entryId: string,
    input: { title: string; content: string; create_revision: boolean },
  ) => Promise<void>;
  onArchiveTruth: (entryId: string) => Promise<void>;
}

const INSPECTOR_SPLIT_KEY = "agentteams:inspector-split";
const DEFAULT_INSPECTOR_SPLIT = 38;
const MIN_INSPECTOR_SPLIT = 15;
const MAX_INSPECTOR_SPLIT = 80;

export function clampInspectorSplit(value: number) {
  if (!Number.isFinite(value)) return DEFAULT_INSPECTOR_SPLIT;
  return Math.max(
    MIN_INSPECTOR_SPLIT,
    Math.min(MAX_INSPECTOR_SPLIT, Math.round(value)),
  );
}

function readInspectorSplit() {
  if (typeof window === "undefined") return DEFAULT_INSPECTOR_SPLIT;
  try {
    const raw = window.localStorage.getItem(INSPECTOR_SPLIT_KEY);
    if (!raw) return DEFAULT_INSPECTOR_SPLIT;
    return clampInspectorSplit(Number(raw));
  } catch {
    return DEFAULT_INSPECTOR_SPLIT;
  }
}

export const ArtifactPanel = memo(function ArtifactPanel({
  artifacts,
  preview,
  project,
  messages = [],
  session = "",
  collab,
  activeTab,
  onTabChange,
  members = [],
  agents = [],
  selfEmail = "",
  selfName = "",
  onMentionAgent,
  onOpenAgents,
  onInvite,
  onOpen,
  onPreview,
  onDismissPreview,
  onClose,
}: {
  artifacts: Artifact[];
  preview: Preview | null;
  project?: Project;
  messages?: WorkspaceMessage[];
  session?: string;
  collab?: CollabInspectorProps;
  activeTab?: InspectorTab;
  onTabChange?: (tab: InspectorTab) => void;
  members?: TeamMember[];
  agents?: WorkspaceAgent[];
  selfEmail?: string;
  selfName?: string;
  onMentionAgent?: (agentName: string) => void;
  onOpenAgents?: () => void;
  onInvite?: () => void;
  onOpen: (file: Artifact) => void;
  onPreview?: (preview: Preview) => void;
  onDismissPreview?: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const directory = project?.directory || "";
  const local = !!directory && !project?.endpoint && nativeAvailable();
  const [internalTab, setInternalTab] = useState<InspectorTab>(
    activeTab || collab?.activeTab || preview?.tab || "artifacts",
  );
  const tab = activeTab ?? internalTab;
  const setTab = (next: InspectorTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };
  const [fileMode, setFileMode] = useState<"all" | "changes">("all");
  const [viewMode, setViewMode] = useState<"diff" | "full">("diff");
  const [splitRatio, setSplitRatio] = useState<number>(readInspectorSplit);
  const [folder, setFolder] = useState(() =>
    preview?.tab === "files" && preview.relativePath
      ? preview.kind === "folder"
        ? preview.relativePath
        : preview.relativePath.split("/").slice(0, -1).join("/")
      : "",
  );
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const splitDrag = useRef<{ y: number; ratio: number; height: number } | null>(
    null,
  );
  const [note, setNote] = useState("");

  const changes = useProjectChanges(project, messages, session);
  const activeChange: ParsedChange | undefined =
    tab === "files" && preview?.relativePath && preview.kind !== "folder"
      ? changes.scopedMap.get(preview.relativePath) ||
        changes.workspaceMap.get(preview.relativePath)
      : undefined;

  useEffect(() => {
    if (collab?.activeTab) setTab(collab.activeTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collab?.activeTab, collab?.tabRevision]);

  useEffect(() => {
    setFolder("");
  }, [directory]);

  useEffect(() => {
    if (!preview) return;
    setNote("");
    if (preview.tab === "files") {
      setTab("files");
      if (preview.relativePath !== undefined) {
        const parent =
          preview.kind === "folder"
            ? preview.relativePath
            : preview.relativePath.split("/").slice(0, -1).join("/");
        setFolder(parent);
        if (
          preview.kind === "folder" ||
          (fileMode === "changes" &&
            !changes.scopedMap.has(preview.relativePath))
        ) {
          setFileMode("all");
        }
      }
    } else if (preview.tab === "artifacts") {
      setTab("artifacts");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview?.revision, preview?.tab, preview?.relativePath, preview?.kind]);

  useEffect(() => {
    if (
      activeItemRef.current &&
      typeof activeItemRef.current.scrollIntoView === "function"
    ) {
      activeItemRef.current.scrollIntoView({ block: "nearest" });
    }
  }, [entries, changes.scopedChanges, preview?.relativePath, preview?.fileId, tab, fileMode]);

  useEffect(() => {
    if (!local) return;
    let stop = false;
    setNote("");
    void native<FileEntry[]>("list_files", {
      root: directory,
      relative: folder,
    })
      .then((rows) => {
        if (!stop) setEntries(rows);
      })
      .catch((error) => {
        if (!stop)
          setNote(error instanceof Error ? error.message : String(error));
      });
    return () => {
      stop = true;
    };
  }, [local, directory, folder]);

  const openPath = async (path: string, change?: ParsedChange) => {
    if (!onPreview || !local) return;
    setNote("");
    const name = path.split("/").pop() || path;
    if (change?.kind === "deleted") {
      setViewMode("diff");
      onPreview({
        name,
        text: "",
        source: t("本地目录 · {0}", { "0": path }),
        tab: "files",
        relativePath: path,
        revision: Date.now(),
      });
      return;
    }
    const text = await native<string>("read_file", {
      root: directory,
      relative: path,
    });
    onPreview({
      name,
      text,
      source: t("本地目录 · {0}", { "0": path }),
      tab: "files",
      relativePath: path,
      revision: Date.now(),
    });
  };

  const changeTotals = changes.scopedChanges.reduce(
    (sum, f) => ({
      added: sum.added + f.diff.addedLines,
      removed: sum.removed + f.diff.deletedLines,
    }),
    { added: 0, removed: 0 },
  );

  const stopSplitDrag = () => {
    splitDrag.current = null;
    if (typeof document !== "undefined") {
      document.documentElement.classList.remove("resizing-inspector");
    }
  };

  useEffect(() => stopSplitDrag, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(INSPECTOR_SPLIT_KEY, String(splitRatio));
    } catch {
      // Ignore storage failures in restricted environments.
    }
  }, [splitRatio]);

  const updateSplit = (next: number) =>
    setSplitRatio(clampInspectorSplit(next));
  const resetSplit = () => setSplitRatio(DEFAULT_INSPECTOR_SPLIT);

  const sortedMembers = useMemo(
    () => sortTeamMembers(members, selfEmail),
    [members, selfEmail],
  );
  const sortedAgents = useMemo(() => sortRosterAgents(agents), [agents]);
  const rosterCount = sortedMembers.length + sortedAgents.length;
  const hostLabel = t("主机");
  const isRemoteProject = !!project?.endpoint;
  const canInviteMembers = !isRemoteProject && !!project?.directory && !!onInvite;
  const canAddAgents = !isRemoteProject && !!onOpenAgents;
  const roleLabel = (member: TeamMember) => {
    if (member.role === "owner") return t("主机 / 所有者");
    if (member.role === "admin") return t("管理员");
    if (member.role === "viewer") return t("访客");
    if (isLocalMemberEmail(member.email)) return t("局域网成员");
    return t("成员");
  };

  const hasPreview =
    (tab === "artifacts" || tab === "files") &&
    !!preview &&
    preview.kind !== "folder";
  const showDiff =
    !!activeChange && (activeChange.kind === "deleted" || viewMode === "diff");
  const desktopHint = t(
    "请在 Tauri 桌面应用中访问本地文件。附件与产物可在浏览器中查看。",
  );

  return (
    <aside
      className={hasPreview ? "inspector inspector-split" : "inspector"}
      aria-label={t("产物")}
    >
      <header>
        <div className="inspector-tabs" role="tablist">
          {collab && (
            <>
              <button
                type="button"
                aria-pressed={tab === "truth"}
                onClick={() => setTab("truth")}
              >
                {t("真相")}
                {collab.truthEntries.length > 0 && (
                  <span className="inspector-badge">
                    {collab.truthEntries.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-pressed={tab === "review"}
                onClick={() => setTab("review")}
              >
                {t("验收")}
                {collab.activePlan &&
                  collab.activePlan.plan.status === "ready_for_acceptance" && (
                    <span className="inspector-badge">!</span>
                  )}
              </button>
            </>
          )}
          <button
            type="button"
            aria-pressed={tab === "artifacts"}
            onClick={() => setTab("artifacts")}
          >
            {t("产物")} ({artifacts.length})
          </button>
          <button
            type="button"
            aria-pressed={tab === "files"}
            onClick={() => setTab("files")}
          >
            {t("文件")}
            {changes.workspaceChanges.length > 0 && (
              <span className="inspector-badge">
                {changes.workspaceChanges.length}
              </span>
            )}
          </button>
          <button
            type="button"
            aria-pressed={tab === "members"}
            onClick={() => setTab("members")}
          >
            {t("成员")}
            {rosterCount > 0 && (
              <span className="inspector-count">{rosterCount}</span>
            )}
          </button>
        </div>
        <IconButton title={t("关闭侧边栏")} onClick={onClose}>
          <X />
        </IconButton>
      </header>

      <div className="inspector-body" ref={bodyRef}>
        {tab === "truth" && collab ? (
          <div className="inspector-collab-pane">
            <TruthPanel
              truthVersion={collab.truthVersion}
              entries={collab.truthEntries}
              busy={collab.busy}
              onCreate={collab.onCreateTruth}
              onUpdate={collab.onUpdateTruth}
              onArchive={collab.onArchiveTruth}
            />
          </div>
        ) : tab === "review" && collab ? (
          <div className="inspector-collab-pane">
            <ReviewMatrixPanel
              api={collab.api}
              detail={collab.activePlan}
              selectedWorkItemId={collab.selectedWorkItemId}
              onSelectWorkItem={collab.onSelectWorkItem}
            />
          </div>
        ) : (
          <>
            <div
              className="inspector-list-pane"
              style={hasPreview ? { height: `${splitRatio}%` } : undefined}
            >
              {tab === "artifacts" &&
                (artifacts.length ? (
                  <div className="artifact-list" aria-label={t("当前会话产物")}>
                    {artifacts.map((file) => {
                      const active =
                        (!!file.fileId && preview?.fileId === file.fileId) ||
                        (!file.fileId && preview?.name === file.filename);
                      const kind: ArtifactKind =
                        file.kind ||
                        artifactKind(file.filename, file.contentType);
                      const Icon =
                        kind === "web"
                          ? Globe
                          : kind === "image"
                            ? Image
                            : kind === "data"
                              ? FileSpreadsheet
                              : kind === "archive"
                                ? Package
                                : kind === "document"
                                  ? FileText
                                  : File;
                      const producerLabel = file.producer
                        ? formatAgentLabel(
                            agents.find((a) => a.agentName === file.producer)
                              ?.displayName || file.producer,
                          )
                        : "";
                      const metaParts = [
                        producerLabel,
                        typeof file.size === "number" && file.size > 0
                          ? bytes(file.size)
                          : "",
                        file.createdAt ? formatTime(file.createdAt) : "",
                      ].filter(Boolean);
                      return (
                        <FileContextTarget
                          key={file.fileId || file.filename}
                          target={{
                            fileId: file.fileId,
                            href: file.fileId ? undefined : file.filename,
                            name: file.filename,
                          }}
                        >
                      <button
                        ref={active ? activeItemRef : undefined}
                        className={
                          active
                            ? "artifact-item artifact-deliverable active"
                            : "artifact-item artifact-deliverable"
                        }
                        aria-current={active ? "true" : undefined}
                        title={file.filename}
                        onClick={() => onOpen(file)}
                      >
                        <Icon size={16} />
                        <span className="artifact-deliverable-body">
                          <span className="artifact-deliverable-name">
                            {file.filename.split("/").pop()}
                          </span>
                          {metaParts.length > 0 && (
                            <span className="artifact-deliverable-meta">
                              {metaParts.join(" · ")}
                            </span>
                          )}
                        </span>
                      </button>
                    </FileContextTarget>
                  );
                })}
              </div>
            ) : (
              <p className="muted inspector-empty">
                {t("当前会话暂无产物，智能体交付的文档、图片或文件会显示在这里。")}
              </p>
            ))}

          {tab === "files" &&
            (local ? (
              <>
                <div className="files-toolbar">
                  <div
                    className="files-mode"
                    role="group"
                    aria-label={t("文件")}
                  >
                    <button
                      type="button"
                      aria-pressed={fileMode === "all"}
                      onClick={() => setFileMode("all")}
                    >
                      {t("全部文件")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={fileMode === "changes"}
                      onClick={() => setFileMode("changes")}
                    >
                      {t("仅变更")}
                      {changes.scopedChanges.length > 0 && (
                        <span className="inspector-badge">
                          {changes.scopedChanges.length}
                        </span>
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    className="files-refresh"
                    title={t("刷新状态")}
                    aria-label={t("刷新状态")}
                    disabled={changes.loading}
                    onClick={changes.refresh}
                  >
                    <RefreshCw size={13} />
                  </button>
                </div>

                {fileMode === "all" ? (
                  <>
                    <div className="inspector-source inspector-folder">
                      <FolderOpen size={14} />
                      <span title={folder || undefined}>
                        {folder || t("项目根目录")}
                      </span>
                      {folder && (
                        <button
                          type="button"
                          onClick={() =>
                            setFolder(folder.split("/").slice(0, -1).join("/"))
                          }
                        >
                          {t("上一级")}
                        </button>
                      )}
                    </div>
                    <div className="artifact-list" aria-label={t("文件")}>
                      {entries.map((entry) => {
                        const active =
                          !entry.directory &&
                          preview?.relativePath === entry.path &&
                          preview?.kind !== "folder";
                        const change = !entry.directory
                          ? changes.workspaceMap.get(entry.path)
                          : undefined;
                        const dirtyDir =
                          entry.directory &&
                          folderHasChanges(
                            entry.path,
                            changes.workspaceMap.keys(),
                          );
                        return (
                          <button
                            key={entry.path}
                            ref={active ? activeItemRef : undefined}
                            className={
                              active ? "artifact-item active" : "artifact-item"
                            }
                            aria-current={active ? "true" : undefined}
                            title={entry.path}
                            onClick={() =>
                              entry.directory
                                ? setFolder(entry.path)
                                : void openPath(entry.path, change).catch(
                                    (error) => setNote(String(error)),
                                  )
                            }
                          >
                            {entry.directory ? (
                              <Folder size={16} />
                            ) : (
                              <FileText size={16} />
                            )}
                            <span className="artifact-item-name">
                              {entry.name}
                            </span>
                            {dirtyDir && (
                              <span
                                className="change-dot"
                                aria-hidden="true"
                              />
                            )}
                            {change && (
                              <span className="artifact-item-git">
                                <span className={`git-tag ${change.kind}`}>
                                  {t(changeLabels[change.kind])}
                                </span>
                                {!change.diff.isBinary && (
                                  <ChangeStats
                                    added={change.diff.addedLines}
                                    removed={change.diff.deletedLines}
                                  />
                                )}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <section className="changes-panel">
                    <div className="changes-tools">
                      <select
                        aria-label={t("比较范围")}
                        value={changes.scope}
                        onChange={(e) =>
                          changes.setScope(e.target.value as ChangeScope)
                        }
                      >
                        {changes.hasBaseline && (
                          <option value="turn">{t("本轮发送后")}</option>
                        )}
                        <option value="session">{t("会话相关文件")}</option>
                        <option value="workspace">{t("工作区")}</option>
                      </select>
                      <ChangeStats {...changeTotals} />
                    </div>
                    <p className="change-summary">
                      {changes.scope === "turn"
                        ? t("发送前与当前目录对比，包含同期其他修改")
                        : changes.scope === "session"
                          ? t("会话中提及的文件 · 与上次提交对比")
                          : t("全部未提交的修改")}
                    </p>
                    {changes.scopedChanges.length > 0 && (
                      <div className="change-counts">
                        {(["added", "modified", "deleted"] as const).map(
                          (kind) => (
                            <span key={kind} className={kind}>
                              {t(changeLabels[kind])}{" "}
                              {
                                changes.scopedChanges.filter(
                                  (f) => f.kind === kind,
                                ).length
                              }
                            </span>
                          ),
                        )}
                      </div>
                    )}
                    {changes.error ? (
                      <p className="inspector-empty">{t(changes.error)}</p>
                    ) : !changes.repo ? (
                      <p className="inspector-empty">
                        {changes.loading
                          ? t("正在读取变更…")
                          : t("此目录不是 Git 仓库，无法比较差异。")}
                      </p>
                    ) : !changes.scopedChanges.length ? (
                      <p className="inspector-empty">
                        {t("当前范围没有文件变更")}
                      </p>
                    ) : (
                      <div className="artifact-list" aria-label={t("变更")}>
                        {changes.scopedChanges.map((change) => {
                          const active =
                            preview?.relativePath === change.path &&
                            preview?.kind !== "folder";
                          const index = change.path.lastIndexOf("/") + 1;
                          return (
                            <button
                              key={change.path}
                              ref={active ? activeItemRef : undefined}
                              className={
                                active
                                  ? "artifact-item active"
                                  : "artifact-item"
                              }
                              aria-current={active ? "true" : undefined}
                              title={change.path}
                              onClick={() => {
                                setViewMode("diff");
                                void openPath(change.path, change).catch(
                                  (error) => setNote(String(error)),
                                );
                              }}
                            >
                              <span className={`git-tag ${change.kind}`}>
                                {t(changeLabels[change.kind])}
                              </span>
                              <span className="change-path">
                                <span>{change.path.slice(0, index)}</span>
                                <strong>{change.path.slice(index)}</strong>
                              </span>
                              {!change.diff.isBinary && (
                                <ChangeStats
                                  added={change.diff.addedLines}
                                  removed={change.diff.deletedLines}
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}
              </>
            ) : (
              <p className="muted inspector-empty">{desktopHint}</p>
            ))}

          {tab === "members" && (
            <div className="roster-panel" aria-label={t("项目成员与智能体")}>
              <section className="roster-section">
                <div className="roster-section-head">
                  <span>
                    {t("人员")} ({sortedMembers.length})
                  </span>
                  {canInviteMembers && (
                    <button
                      type="button"
                      className="roster-section-action"
                      onClick={onInvite}
                    >
                      <Plus size={12} />
                      <span>{t("邀请")}</span>
                    </button>
                  )}
                </div>
                {sortedMembers.length ? (
                  <div className="roster-list">
                    {sortedMembers.map((member) => {
                      const display = memberDisplayName(member, {
                        selfEmail,
                        selfName,
                        hostLabel,
                      });
                      const isSelf =
                        !!selfEmail &&
                        member.email.trim().toLowerCase() ===
                          selfEmail.trim().toLowerCase();
                      const initial =
                        Array.from(display.trim())[0]?.toUpperCase() || "?";
                      return (
                        <div className="roster-row" key={member.email}>
                          <div className="roster-avatar" aria-hidden="true">
                            {initial}
                          </div>
                          <div className="roster-info">
                            <div className="roster-name-row">
                              <span className="roster-name" title={display}>
                                {display}
                              </span>
                              {isSelf && (
                                <span className="roster-self-tag">
                                  {t("我")}
                                </span>
                              )}
                            </div>
                            <span className="roster-meta">
                              {roleLabel(member)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="muted roster-empty">{t("暂无成员信息")}</p>
                )}
              </section>

              <section className="roster-section">
                <div className="roster-section-head">
                  <span>
                    {t("智能体")} ({sortedAgents.length})
                  </span>
                  {canAddAgents && (
                    <button
                      type="button"
                      className="roster-section-action"
                      onClick={onOpenAgents}
                    >
                      <Plus size={12} />
                      <span>{t("添加")}</span>
                    </button>
                  )}
                </div>
                {sortedAgents.length ? (
                  <div className="roster-list">
                    {sortedAgents.map((agent) => {
                      const status = agentStatusKind(agent);
                      const statusText =
                        status === "working"
                          ? t("工作中")
                          : status === "online"
                            ? t("在线")
                            : t("离线");
                      const owner = agentOwnerLabel(agent, sortedMembers, {
                        selfEmail,
                        selfName,
                        hostLabel,
                      });
                      const sourceKind = agentSourceKind(agent);
                      const sourceText =
                        sourceKind === "cloud"
                          ? t("云端 API")
                          : sourceKind === "device"
                            ? t("设备智能体")
                            : t("本机 CLI");
                      const metaParts = [owner, sourceText];
                      if (agent.model) metaParts.push(agent.model);
                      const display = agent.displayName || agent.agentName;
                      return (
                        <div className="roster-row" key={agent.agentName}>
                          <div
                            className="roster-agent-icon"
                            aria-hidden="true"
                          >
                            <AgentIcon type={agent.agentType} size={18} />
                            <span
                              className={`roster-status-dot ${status}`}
                            />
                          </div>
                          <div className="roster-info">
                            <div className="roster-name-row">
                              <span
                                className="roster-name"
                                title={agent.agentName}
                              >
                                {display}
                              </span>
                              <span className={`roster-state ${status}`}>
                                {statusText}
                              </span>
                            </div>
                            <span
                              className="roster-meta"
                              title={metaParts.join(" · ")}
                            >
                              {metaParts.join(" · ")}
                            </span>
                          </div>
                          {onMentionAgent && (
                            <button
                              type="button"
                              className="roster-mention-btn"
                              title={t("在对话中点名 {0}", { "0": display })}
                              aria-label={t("在对话中点名 {0}", {
                                "0": display,
                              })}
                              onClick={() => onMentionAgent(agent.agentName)}
                            >
                              <AtSign size={13} />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="roster-empty-block">
                    <p className="muted roster-empty">
                      {isRemoteProject
                        ? t("主机暂未开启或共享智能体。")
                        : t("当前项目暂无可用智能体。")}
                    </p>
                    {canAddAgents && (
                      <button
                        type="button"
                        className="subtle-button"
                        onClick={onOpenAgents}
                      >
                        <Plus size={13} />
                        <span>{t("连接智能体")}</span>
                      </button>
                    )}
                  </div>
                )}
              </section>
            </div>
          )}

          {note && <p className="muted inspector-empty">{note}</p>}
        </div>

        {hasPreview && (
          <>
            <div
              className="inspector-resizer"
              role="separator"
              aria-label={t("调整预览区域比例")}
              aria-orientation="horizontal"
              aria-valuenow={splitRatio}
              aria-valuemin={MIN_INSPECTOR_SPLIT}
              aria-valuemax={MAX_INSPECTOR_SPLIT}
              tabIndex={0}
              onDoubleClick={resetSplit}
              onKeyDown={(event) => {
                if (event.key === "Home") {
                  event.preventDefault();
                  resetSplit();
                  return;
                }
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
                  return;
                }
                event.preventDefault();
                updateSplit(
                  splitRatio +
                    (event.key === "ArrowDown" ? 1 : -1) *
                      (event.shiftKey ? 10 : 3),
                );
              }}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const height = bodyRef.current?.getBoundingClientRect().height;
                if (!height) return;
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                splitDrag.current = {
                  y: event.clientY,
                  ratio: splitRatio,
                  height,
                };
                document.documentElement.classList.add("resizing-inspector");
              }}
              onPointerMove={(event) => {
                if (!splitDrag.current) return;
                const delta =
                  ((event.clientY - splitDrag.current.y) /
                    splitDrag.current.height) *
                  100;
                updateSplit(splitDrag.current.ratio + delta);
              }}
              onPointerUp={(event) => {
                stopSplitDrag();
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                }
              }}
              onPointerCancel={stopSplitDrag}
              onLostPointerCapture={stopSplitDrag}
            />
            <div className="inspector-preview-pane">
              <div className="inspector-source">
                <div className="preview-header-row">
                  <strong>{preview.name}</strong>
                  <div className="preview-header-actions">
                    {tab === "files" && activeChange && (
                      <div className="preview-view-switch" role="group">
                        <button
                          type="button"
                          aria-pressed={showDiff}
                          onClick={() => setViewMode("diff")}
                        >
                          {t("差异")}
                        </button>
                        <button
                          type="button"
                          aria-pressed={!showDiff}
                          disabled={activeChange.kind === "deleted"}
                          onClick={() => setViewMode("full")}
                        >
                          {t("全文")}
                        </button>
                      </div>
                    )}
                    {onDismissPreview && (
                      <IconButton
                        title={t("关闭预览")}
                        onClick={onDismissPreview}
                      >
                        <X size={14} />
                      </IconButton>
                    )}
                  </div>
                </div>
                <div className="preview-meta-row">
                  <span>{preview.source}</span>
                  {tab === "files" && activeChange ? (
                    <span className="preview-git-status">
                      <span className={`git-tag ${activeChange.kind}`}>
                        {t(changeLabels[activeChange.kind])}
                      </span>
                      {!activeChange.diff.isBinary && (
                        <ChangeStats
                          added={activeChange.diff.addedLines}
                          removed={activeChange.diff.deletedLines}
                        />
                      )}
                    </span>
                  ) : (
                    tab === "files" &&
                    changes.repo &&
                    preview.relativePath && (
                      <span className="git-tag clean">{t("无未提交变更")}</span>
                    )
                  )}
                </div>
              </div>
              <div className="inspector-preview-content">
                {showDiff && activeChange ? (
                  <FilePatch file={activeChange.diff} />
                ) : preview.imageUrl ? (
                  <div className="preview-image-wrap">
                    <img
                      className="preview-image"
                      src={preview.imageUrl}
                      alt={preview.name}
                    />
                  </div>
                ) : preview.kind === "diff" ? (
                  <DiffText text={preview.text} empty={t("没有未提交的差异")} />
                ) : /\.(md|markdown)$/i.test(preview.name) ? (
                  <Markdown content={preview.text || t("此文件为空")} />
                ) : (
                  <pre
                    className={
                      /\.(txt|text)$/i.test(preview.name)
                        ? "preview-text"
                        : undefined
                    }
                  >
                    {preview.text || t("此文件为空")}
                  </pre>
                )}
              </div>
            </div>
          </>
        )}
          </>
        )}
      </div>
    </aside>
  );
});
