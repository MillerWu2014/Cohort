import { Composer, type ComposerHandle } from "./Composer";
import { SelectionPopover } from "./SelectionPopover";
import { ExecutionTrail } from "./ExecutionTrail";
import { ChatMessageActions } from "./ChatMessageActions";
import { waitingRequests, originalRequest } from "./execution";
import { ThinkingLoader } from "./vendor/affectui/thinking-loader";
import { PanelResizeHandle } from "./PanelResizeHandle";
import { DEFAULT_PANELS, panelLayout, readPanelWidths } from "./panel-layout";
import type { CSSProperties } from "react";
import { beforeSend, rememberChanges } from "./ChangePanel";
import { ArtifactPanel } from "./ArtifactPanel";
import { useCollabWorkspace } from "./collab/useCollabWorkspace";
import { PlanStatusBar } from "./collab/PlanStatusBar";
import { PlanLaunchBar } from "./collab/PlanLaunchBar";
import { PlanApprovalCard } from "./collab/PlanApprovalCard";
import { CollabProgressStrip } from "./collab/CollabProgressStrip";
import { EscalationCard } from "./collab/EscalationCard";
import { AcceptanceCard } from "./collab/AcceptanceCard";
import type { WorkbenchTab } from "./collab/collab-types";
import { sessionArtifacts, type Artifact } from "./artifacts";
import { FileMenuProvider, FileContextTarget, type FileTarget } from "./FileMenu";
import { MessageAssignment } from "./MessageAssignment";
import { BrandMark, AgentIcon } from "./Brand";
import {
  applyAppearance,
  readAppearanceSettings,
  saveAppearanceSettings,
  type AppearanceSettings,
} from "./themes";
import {
  detectedLocalAgents,
  shouldShowAgentOnboarding,
  shouldShowComposerAgentGuard,
  type AgentsDrawerTab,
} from "./onboarding";
import { useI18n } from "./i18n";
import { eventToMessage, type ONMEvent } from "../lib/types";
import {
  groupTranscript,
  isOwnMessage,
  mergeTranscript,
  sessionMarkdown,
  turnMarkers,
} from "./conversation";
import { SessionTranscriptCache } from "./session-cache";
import { isImageAttachment, writeClipboard } from "./clipboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AtSign,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  Globe,
  KeyRound,
  Link2,
  Lock,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Settings,
  Settings2,
  Share2,
  SlidersHorizontal,
  SquarePen,
  Terminal,
  Trash2,
  Users,
  X,
  Clock3,
  Zap,
} from "lucide-react";
import { ChatSearchModal } from "./ChatSearchModal";
import {
  clampSidebarSplit,
  DEFAULT_SIDEBAR_SPLIT,
  formatRelativeAge,
  groupProjectsForSidebar,
  MAX_SIDEBAR_SPLIT,
  MIN_SIDEBAR_SPLIT,
  isMacPlatform,
  isNewSessionShortcut,
  isSearchShortcut,
  isSidebarToggleShortcut,
  newSessionShortcutLabel,
  searchShortcutLabel,
  sessionTimestampMs,
  sidebarToggleShortcutLabel,
  sortProjectsForSidebar,
  sortSessionsByActivity,
  type ProjectSortMode,
} from "./sidebar-tree";
import {
  API_BASE,
  local,
  native,
  nativeAvailable,
  projectApi,
  type Project,
  type DeviceStatus,
} from "./api";
import {
  documentLink,
  matchingFile,
  projectRelativePath,
} from "./document-links";
import { Markdown, MarkdownLinkContext } from "./Markdown";
import { agentsForProject, canonicalizeMentions } from "./mentions";
import {
  activeTurnForViewport,
  isNearBottom,
  scrollTargetTop,
} from "./scroll";
import { deriveSessionTitle, isDefaultSessionTitle } from "./session-title";
import {
  markSessionReadInMap,
  previewNotificationText,
  readMarkersForProject,
  readStoredReadMarkers,
  reconcileProjectUnread,
  saveReadMarkers,
  sessionUnreadKey,
  type ReadMarkers,
  type UnreadCompletion,
} from "./session-unread";
import {
  canManageSessionVisibility,
  isProjectShareable,
  nextSessionVisibility,
  normalizeSessionVisibility,
  type SessionVisibility,
} from "./session-visibility";
import { runtimeGaps, type RuntimeProgress, type RuntimeStatus } from "./runtime";
import type {
  NetworkChannel,
  TeamMember,
  WorkspaceAgent,
  WorkspaceFile,
  WorkspaceMessage,
} from "../lib/types";
import type { View, Overlay, Preview, FileEntry, InspectorTab } from "./model";
import {
  titles,
  label,
  readPreference,
  remember,
  projectKey,
  channelName,
  time,
} from "./helpers";
import { IconButton, Empty } from "./components";
import { WorkspaceView } from "./Views";
import {
  ProjectModal,
  AgentsDrawer,
  SettingsModal,
  PairModal,
  RoutineModal,
  JoinModal,
} from "./Modals";

// History pages omit traces so the chat window stays a window of replies.
// Pull the traces that sit between those replies (and anything still running
// after the newest one). ponytail: one 500-event page; a busier gap keeps the
// newest traces and drops the older ones in that same page.
async function fillTraces(
  client: {
    pollEvents: (opts: {
      channel?: string;
      type?: string;
      after?: string;
      before?: string;
      sort?: "asc" | "desc";
      limit?: number;
    }) => Promise<{ events: ONMEvent[] }>;
  },
  channel: string,
  events: ONMEvent[],
  includeTrailing = true,
) {
  const chats = events.map(eventToMessage);
  if (!chats.length) return chats;
  const ordered = [...chats].sort(
    (a, b) =>
      (a.createdAt || "").localeCompare(b.createdAt || "") ||
      a.messageId.localeCompare(b.messageId),
  );
  const oldest = ordered[0];
  const newest = ordered[ordered.length - 1];
  const [between, trailing] = await Promise.all([
    oldest.messageId === newest.messageId
      ? Promise.resolve({ events: [] as ONMEvent[] })
      : client.pollEvents({
          channel,
          type: "workspace.message",
          after: oldest.messageId,
          before: newest.messageId,
          sort: "desc",
          limit: 500,
        }),
    includeTrailing
      ? client.pollEvents({
          channel,
          type: "workspace.message",
          after: newest.messageId,
          sort: "asc",
          limit: 200,
        })
      : Promise.resolve({ events: [] as ONMEvent[] }),
  ]);
  return mergeTranscript(chats, [
    ...between.events.map(eventToMessage),
    ...trailing.events.map(eventToMessage),
  ]);
}

export default function App() {
  const { t } = useI18n();
  const [joinUrl, setJoinUrl] = useState("");
  const [agentsDrawerTab, setAgentsDrawerTab] =
    useState<AgentsDrawerTab>("local");
  const openAgentsDrawer = useCallback((tab: AgentsDrawerTab = "local") => {
    setAgentsDrawerTab(tab);
    setOverlay("agents");
  }, []);
  const [sending, setSending] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeSlug, setActiveSlug] = useState<string>(() =>
    readPreference("oa:minimal:project", ""),
  );
  const project = projects.find((p) => projectKey(p) === activeSlug);
  const client = useMemo(
    () => (project ? projectApi(project) : null),
    [project?.slug, project?.token, project?.endpoint, project?.bearer],
  );
  const [view, setView] = useState<View>("chat");
  const [sessions, setSessions] = useState<NetworkChannel[]>([]);
  const [sessionsByProject, setSessionsByProject] = useState<
    Record<string, NetworkChannel[]>
  >({});
  const [session, setSession] = useState("");
  const [messages, setMessages] = useState<WorkspaceMessage[]>([]);
  const [hasEarlier, setHasEarlier] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingProject, setLoadingProject] = useState(false);
  const transcriptCacheRef = useRef(new SessionTranscriptCache(24));
  const sessionsByProjectRef = useRef(sessionsByProject);
  sessionsByProjectRef.current = sessionsByProject;
  const [resourceRevision, setResourceRevision] = useState(0);
  const [agents, setAgents] = useState<WorkspaceAgent[]>([]);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [device, setDevice] = useState<DeviceStatus | null>(null);
  const [apiOnline, setApiOnline] = useState(false);
  const [startingApi, setStartingApi] = useState(() => nativeAvailable());
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [preparingRuntime, setPreparingRuntime] = useState(false);
  const [runtimeProgress, setRuntimeProgress] = useState<RuntimeProgress | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const close = useCallback(() => setOverlay(null), []);
  const [projectsMenuOpen, setProjectsMenuOpen] = useState(false);
  const [projectSort, setProjectSort] = useState<ProjectSortMode>(() =>
    readPreference<ProjectSortMode>("oa:minimal:project-sort", "recent"),
  );
  const [collapsedProjects, setCollapsedProjects] = useState<
    Record<string, boolean>
  >({});
  const [sidebarSplit, setSidebarSplit] = useState<number>(() =>
    clampSidebarSplit(
      Number(readPreference("agentteams:sidebar-split", String(DEFAULT_SIDEBAR_SPLIT))),
    ),
  );
  const sidebarTreeRef = useRef<HTMLElement>(null);
  const sidebarSplitDrag = useRef<{
    y: number;
    ratio: number;
    height: number;
  } | null>(null);
  const stopSidebarSplitDrag = useCallback(() => {
    sidebarSplitDrag.current = null;
    document.documentElement.classList.remove("resizing-sidebar-split");
  }, []);
  useEffect(() => stopSidebarSplitDrag, [stopSidebarSplitDrag]);
  useEffect(() => {
    remember("agentteams:sidebar-split", String(sidebarSplit));
  }, [sidebarSplit]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [completionAlert, setCompletionAlert] =
    useState<UnreadCompletion | null>(null);
  const [windowFocused, setWindowFocused] = useState<boolean>(() =>
    typeof document === "undefined"
      ? true
      : document.visibilityState === "visible" && document.hasFocus(),
  );
  const windowFocusedRef = useRef(windowFocused);
  windowFocusedRef.current = windowFocused;
  const readMarkersRef = useRef<ReadMarkers>(readStoredReadMarkers());
  const notifiedAtRef = useRef<Record<string, number>>({});
  const [unreadSessions, setUnreadSessions] = useState<Record<string, number>>(
    {},
  );
  const [sessionMenu, setSessionMenu] = useState<{
    x: number;
    y: number;
    project: Project;
    channel: string;
    title: string;
    participants: string[];
    visibility: SessionVisibility;
    canManageVisibility: boolean;
    renaming: boolean;
  } | null>(null);
  const [draftVisibility, setDraftVisibility] =
    useState<SessionVisibility>("private");
  const [busy, setBusy] = useState(false);
  const composerRef = useRef<ComposerHandle>(null);
  const pendingReference = useRef("");
  const pendingMention = useRef("");
  const pendingSessionRef = useRef<{ projectKey: string; channel: string } | null>(
    null,
  );
  const macPlatform = useMemo(() => isMacPlatform(), []);
  const newSessionShortcut = useMemo(
    () => newSessionShortcutLabel(macPlatform),
    [macPlatform],
  );
  const searchShortcut = useMemo(
    () => searchShortcutLabel(macPlatform),
    [macPlatform],
  );
  const sidebarShortcut = useMemo(
    () => sidebarToggleShortcutLabel(macPlatform),
    [macPlatform],
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readPreference<boolean>("cohort:sidebar-collapsed", false),
  );
  useEffect(() => {
    remember("cohort:sidebar-collapsed", sidebarCollapsed);
  }, [sidebarCollapsed]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    if (!nativeAvailable() || !macPlatform) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        const sync = async () => {
          try {
            const full = await win.isFullscreen();
            if (!cancelled) setIsFullscreen(full);
          } catch {
            // Keep default inset when fullscreen state is unavailable.
          }
        };
        await sync();
        const dispose = await win.onResized(() => {
          void sync();
        });
        if (cancelled) dispose();
        else unlisten = dispose;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [macPlatform]);
  const pendingJumpRef = useRef<{
    projectKey: string;
    channel: string;
    messageId: string;
    pagesLoaded: number;
  } | null>(null);
  const jumpInFlightRef = useRef(false);
  const [highlightedMessageId, setHighlightedMessageId] = useState("");
  useEffect(() => {
    if (!highlightedMessageId) return;
    const timer = setTimeout(() => setHighlightedMessageId(""), 2600);
    return () => clearTimeout(timer);
  }, [highlightedMessageId]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const previewObjectUrl = useRef<string | null>(null);
  const setPreviewSafe = useCallback((next: Preview | null) => {
    if (
      previewObjectUrl.current &&
      previewObjectUrl.current !== next?.imageUrl
    ) {
      URL.revokeObjectURL(previewObjectUrl.current);
      previewObjectUrl.current = null;
    }
    if (next?.imageUrl?.startsWith("blob:")) {
      previewObjectUrl.current = next.imageUrl;
    }
    setPreview(next);
  }, []);
  useEffect(
    () => () => {
      if (previewObjectUrl.current) URL.revokeObjectURL(previewObjectUrl.current);
    },
    [],
  );
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("artifacts");
  const [sessionFiles, setSessionFiles] = useState<WorkspaceFile[]>([]);
  const [appearance, setAppearance] = useState<AppearanceSettings>(() =>
    readAppearanceSettings(),
  );
  const [displayName, setDisplayName] = useState(() =>
    readPreference("oa:minimal:display-name", ""),
  );
  const selfName = displayName.trim() || t("我");
  const selfEmail = project?.memberEmail || "local@localhost";
  const end = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const pinnedToBottom = useRef(true);
  const scrollRaf = useRef(0);
  const [activeTurn, setActiveTurn] = useState("");
  const activeTurnRef = useRef("");
  activeTurnRef.current = activeTurn;
  const projectRef = useRef(project);
  projectRef.current = project;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const fail = useCallback(
    (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    [],
  );
  const run = async (work: () => Promise<void>) => {
    setError("");
    setBusy(true);
    try {
      await work();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyAppearance(appearance, media.matches);
    apply();
    media.addEventListener("change", apply);
    saveAppearanceSettings(appearance);
    return () => media.removeEventListener("change", apply);
  }, [appearance]);
  useEffect(() => {
    if (!nativeAvailable()) return;
    let dispose: (() => void) | undefined,
      cancelled = false;
    const receive = (urls: string[]) => {
      const value = urls.find((url) =>
        /^(cohort-v2|cohort|agentteams-v2|agentteams|openagents):\/\/join(?:\?|$)/i.test(url),
      );
      if (value && !cancelled) {
        setJoinUrl(value);
        setOverlay("join");
      }
    };
    void import("@tauri-apps/plugin-deep-link")
      .then(async (api) => {
        receive((await api.getCurrent()) || []);
        const unlisten = await api.onOpenUrl(receive);
        if (cancelled) unlisten();
        else dispose = unlisten;
      })
      .catch(fail);
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [fail]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 3500);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    if (!completionAlert) return;
    const t = setTimeout(() => setCompletionAlert(null), 6000);
    return () => clearTimeout(t);
  }, [completionAlert]);
  useEffect(() => {
    const syncFocus = () => {
      const focused =
        document.visibilityState === "visible" && document.hasFocus();
      windowFocusedRef.current = focused;
      setWindowFocused(focused);
    };
    window.addEventListener("focus", syncFocus);
    window.addEventListener("blur", syncFocus);
    document.addEventListener("visibilitychange", syncFocus);
    return () => {
      window.removeEventListener("focus", syncFocus);
      window.removeEventListener("blur", syncFocus);
      document.removeEventListener("visibilitychange", syncFocus);
    };
  }, []);
  const sendDesktopNotification = useCallback((title: string, body: string) => {
    const cleanTitle = title.trim() || "Cohort";
    const cleanBody = body.trim();
    if (!cleanBody) return;
    if (nativeAvailable()) {
      void native("send_notification", {
        title: cleanTitle,
        body: cleanBody,
      }).catch(() => {});
      return;
    }
    if (typeof Notification !== "undefined") {
      if (Notification.permission === "granted") {
        try {
          new Notification(cleanTitle, { body: cleanBody });
        } catch {
          // Ignore browser notification errors in restricted contexts.
        }
      }
    }
  }, []);
  const markSessionRead = useCallback(
    (pKey: string, channel: string, atMs = Date.now()) => {
      if (!pKey || !channel) return;
      const key = sessionUnreadKey(pKey, channel);
      const next = markSessionReadInMap(readMarkersRef.current, key, atMs);
      if (next !== readMarkersRef.current) {
        readMarkersRef.current = next;
        saveReadMarkers(next);
      }
      setUnreadSessions((current) => {
        if (!(key in current)) return current;
        const copy = { ...current };
        delete copy[key];
        return copy;
      });
      setCompletionAlert((current) => (current?.key === key ? null : current));
    },
    [],
  );
  const reconcileUnreadForProject = useCallback(
    (pKey: string, rows: NetworkChannel[]) => {
      const currentProjectKey = projectRef.current
        ? projectKey(projectRef.current)
        : "";
      const activeKey =
        view === "chat" && currentProjectKey && sessionRef.current
          ? sessionUnreadKey(currentProjectKey, sessionRef.current)
          : null;
      const res = reconcileProjectUnread({
        projectKey: pKey,
        channels: rows,
        markers: readMarkersRef.current,
        notifiedAt: notifiedAtRef.current,
        activeKey,
        windowFocused: windowFocusedRef.current,
        fallbackTitle: t("新会话"),
      });
      if (res.markersChanged) {
        readMarkersRef.current = res.nextMarkers;
        saveReadMarkers(res.nextMarkers);
      }
      setUnreadSessions((current) => {
        const prefix = `${pKey}:`;
        let changed = false;
        const next: Record<string, number> = {};
        for (const [k, ts] of Object.entries(current)) {
          if (!k.startsWith(prefix)) {
            next[k] = ts;
          } else if (res.unreadMap[k] !== ts) {
            changed = true;
          }
        }
        for (const [k, ts] of Object.entries(res.unreadMap)) {
          next[k] = ts;
          if (current[k] !== ts) changed = true;
        }
        return changed ? next : current;
      });
      if (res.newlyCompleted.length > 0) {
        const latest = res.newlyCompleted.sort((a, b) => b.eventAt - a.eventAt)[0];
        for (const item of res.newlyCompleted) {
          notifiedAtRef.current[item.key] = Math.max(
            notifiedAtRef.current[item.key] || 0,
            item.eventAt,
          );
        }
        if (!windowFocusedRef.current) {
          sendDesktopNotification(latest.title, t("已有新回复"));
        } else if (latest.key !== activeKey) {
          setCompletionAlert(latest);
        }
      }
    },
    [sendDesktopNotification, t, view],
  );
  useEffect(() => {
    if (view !== "chat" || !windowFocused || !activeSlug || !session) return;
    const activeRow = (
      sessions.length ? sessions : sessionsByProjectRef.current[activeSlug] || []
    ).find((row) => channelName(row) === session);
    const ts = Math.max(
      Date.now(),
      activeRow ? sessionTimestampMs(activeRow) : 0,
    );
    markSessionRead(activeSlug, session, ts);
  }, [activeSlug, session, view, windowFocused, sessions, markSessionRead]);
  useEffect(() => {
    if (!sessionMenu && !projectsMenuOpen) return;
    const closeMenus = () => {
      setSessionMenu(null);
      setProjectsMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenus();
    };
    window.addEventListener("mousedown", closeMenus);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("mousedown", closeMenus);
      window.removeEventListener("keydown", escape);
    };
  }, [sessionMenu, projectsMenuOpen]);
  useEffect(() => {
    remember("oa:minimal:project-sort", projectSort);
  }, [projectSort]);
  const updateProjectSessions = useCallback(
    (key: string, rows: NetworkChannel[]) => {
      setSessionsByProject((current) => ({ ...current, [key]: rows }));
      if (projectRef.current && projectKey(projectRef.current) === key) {
        setSessions(rows);
      }
    },
    [],
  );
  useEffect(() => {
    if (!projects.length || !apiOnline) return;
    let stopped = false;
    const refreshAll = async () => {
      const results = await Promise.allSettled(
        projects.map(async (item) => {
          const pKey = projectKey(item);
          const markers = readMarkersForProject(readMarkersRef.current, pKey);
          const discovery = await projectApi(item).discover(
            Object.keys(markers).length ? markers : undefined,
          );
          const rows = discovery.channels.filter(
            (c) => c.status !== "archived" && c.status !== "deleted",
          );
          return [pKey, rows] as const;
        }),
      );
      if (stopped) return;
      setSessionsByProject((current) => {
        const next = { ...current };
        for (const result of results) {
          if (result.status === "fulfilled") {
            const [key, rows] = result.value;
            next[key] = rows;
          }
        }
        return next;
      });
      for (const result of results) {
        if (result.status === "fulfilled") {
          const [key, rows] = result.value;
          reconcileUnreadForProject(key, rows);
        }
      }
    };
    void refreshAll();
    const timer = setInterval(refreshAll, 5000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [projects, apiOnline, reconcileUnreadForProject]);
  const refreshProjects = useCallback(async () => {
    const localRows = await local<Project[]>("/projects");
    const rows = [
      ...localRows,
      ...readPreference<Project[]>("oa:minimal:remote-projects", []),
    ];
    setProjects(rows);
    setActiveSlug((current) =>
      rows.some((p) => projectKey(p) === current)
        ? current
        : rows[0]
          ? projectKey(rows[0])
          : "",
    );
    setApiOnline(true);
    setStartingApi(false);
    setError("");
  }, []);
  useEffect(() => {
    void refreshProjects()
      .catch((e) => {
        if (!nativeAvailable()) fail(e);
      })
      .finally(() => setLoading(false));
  }, [refreshProjects, fail]);
  useEffect(() => {
    if (!startingApi) return;
    const timer = setTimeout(() => setStartingApi(false), 12000);
    return () => clearTimeout(timer);
  }, [startingApi]);
  const refreshRuntime = useCallback(async () => {
    if (!nativeAvailable()) return;
    setRuntime(await native<RuntimeStatus>("runtime_status"));
  }, []);
  useEffect(() => {
    void refreshRuntime().catch(() => setRuntime(null));
  }, [refreshRuntime]);
  useEffect(() => {
    if (!nativeAvailable()) return;
    const unlisteners: Array<() => void> = [];
    let cancelled = false;
    void import("@tauri-apps/api/event")
      .then(async ({ listen }) => {
        const list = await Promise.all([
          listen<RuntimeProgress>("runtime-setup-progress", (event) => {
            if (!cancelled) setRuntimeProgress(event.payload);
          }),
          listen("api-ready", () => {
            if (!cancelled) {
              setStartingApi(false);
              void refreshProjects().catch(fail);
            }
          }),
          listen<string>("api-error", (event) => {
            if (!cancelled) {
              setStartingApi(false);
              if (event.payload) setError(event.payload);
            }
          }),
          listen("connector-ready", () => {
            if (!cancelled) {
              void native<DeviceStatus>("connector", {
                action: "status",
                payload: { slug: projectRef.current?.slug },
              })
                .then((state) => {
                  if (!cancelled) setDevice(state);
                })
                .catch(() => {});
            }
          }),
        ]);
        if (cancelled) {
          for (const dispose of list) dispose();
        } else {
          unlisteners.push(...list);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      for (const dispose of unlisteners) dispose();
    };
  }, [refreshProjects, fail]);
  const recheckRuntime = () =>
    void run(async () => {
      if (!nativeAvailable()) return;
      const status = await native<RuntimeStatus>("runtime_status");
      setRuntime(status);
      if (status.pythonReady) {
        await native("start_api");
        await refreshProjects();
      }
      if (status.node) {
        try {
          await native("connector", { action: "start", payload: {} });
        } catch {
          // The connector row stays until a later check sees Node.
        }
      }
    });
  const installRuntime = () =>
    void run(async () => {
      setPreparingRuntime(true);
      setRuntimeProgress({
        stage: "detect",
        message: t("正在检测 Python 运行环境…"),
      });
      try {
        await native("prepare_python");
        setNotice(t("后端依赖已安装"));
        setRuntimeProgress(null);
        await refreshRuntime();
        await native("start_api");
        await refreshProjects();
      } finally {
        setPreparingRuntime(false);
      }
    });
  const openRuntime = (target: "python" | "node") =>
    void run(async () => {
      await native("open_runtime_install", { target });
    });
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let offlineAttempts = 0;
    const pollHealth = async () => {
      let online = false;
      try {
        const res = await fetch(`${API_BASE}/health`, {
          signal: AbortSignal.timeout(2000),
        });
        online = res.ok;
      } catch {
        online = false;
      }
      if (stopped) return;
      setApiOnline(online);
      if (online) {
        offlineAttempts = 0;
        setStartingApi(false);
        if (!projectRef.current) {
          void refreshProjects().catch(fail);
        }
      } else {
        offlineAttempts += 1;
      }
      const nextDelay = online
        ? 10000
        : offlineAttempts <= 10
          ? 250
          : offlineAttempts <= 20
            ? 800
            : 3000;
      timer = setTimeout(() => void pollHealth(), nextDelay);
    };
    void pollHealth();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [refreshProjects, fail]);
  useEffect(() => {
    if (!nativeAvailable()) return;
    let stopped = false;
    let checking = false;
    const checkConnector = async () => {
      if (checking) return;
      checking = true;
      try {
        const state = await native<DeviceStatus>("connector", {
          action: "status",
          payload: { slug: projectRef.current?.slug },
        });
        if (!stopped) setDevice(state);
      } catch {
        if (!stopped) setDevice(null);
      } finally {
        checking = false;
      }
    };
    void checkConnector();
    const t = setInterval(checkConnector, 10000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [project?.slug]);
  useEffect(() => {
    if (!client || !project) return;
    const key = projectKey(project);
    remember("oa:minimal:project", key);
    const pending =
      pendingSessionRef.current?.projectKey === key
        ? pendingSessionRef.current.channel
        : "";
    if (pending) pendingSessionRef.current = null;
    const cachedSessions = sessionsByProjectRef.current[key] || [];
    const targetSession =
      pending ||
      readPreference(`oa:minimal:session:${key}`, "") ||
      (cachedSessions[0] ? channelName(cachedSessions[0]) : "");
    setSession(targetSession);
    setSessions(cachedSessions);
    const cachedTranscript = targetSession
      ? transcriptCacheRef.current.get(key, targetSession)
      : undefined;
    setMessages(cachedTranscript ? cachedTranscript.messages : []);
    setHasEarlier(cachedTranscript ? cachedTranscript.hasEarlier : false);
    setLoadingMessages(!!targetSession && !cachedTranscript);
    setLoadingProject(true);
    setAgents([]);
    setTeamMembers([]);
    setDraftVisibility("private");
    composerRef.current?.clear();
    setPreviewSafe(null);
    let stopped = false;
    const refresh = async () => {
      try {
        const markers = readMarkersForProject(readMarkersRef.current, key);
        const [discovery, members, team] = await Promise.all([
          client.discover(Object.keys(markers).length ? markers : undefined),
          client.listAgents(),
          client.getTeam().catch(() => [] as TeamMember[]),
        ]);
        if (!stopped) {
          const rows = discovery.channels.filter(
            (c) => c.status !== "archived" && c.status !== "deleted",
          );
          setSessions(rows);
          setSessionsByProject((current) => ({ ...current, [key]: rows }));
          reconcileUnreadForProject(key, rows);
          setAgents(members);
          setTeamMembers(team);
          setLoadingProject(false);
          setSession((current) =>
            rows.some((c) => channelName(c) === current)
              ? current
              : rows[0]
                ? channelName(rows[0])
                : "",
          );
        }
      } catch (e) {
        if (!stopped) {
          setLoadingProject(false);
          fail(e);
        }
      }
    };
    void refresh();
    const timer = setInterval(refresh, 10000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [client, project?.slug, project?.endpoint, fail]);
  useEffect(() => {
    pinnedToBottom.current = true;
    if (!client || !session || !project) {
      setMessages([]);
      setHasEarlier(false);
      setLoadingMessages(false);
      return;
    }
    const pKey = projectKey(project);
    remember(`oa:minimal:session:${pKey}`, session);
    const cached = transcriptCacheRef.current.get(pKey, session);
    if (cached) {
      setMessages(cached.messages);
      setHasEarlier(cached.hasEarlier);
      setLoadingMessages(false);
    } else {
      setMessages((current) =>
        current.filter((message) => message.sessionId === session),
      );
      setHasEarlier(false);
      setLoadingMessages(true);
    }
    let stopped = false,
      inFlight = false,
      initialized = false,
      latest = "";
    const knownIds = new Set<string>();
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        if (!initialized) {
          const result = await client.loadMessageHistory(session, {
            limit: 100,
          });
          const chats = mergeTranscript([], result.events.map(eventToMessage));
          for (const m of chats) knownIds.add(m.messageId);
          if (!stopped) {
            setMessages(chats);
            setHasEarlier(result.has_more);
            setLoadingMessages(false);
            latest = chats.at(-1)?.messageId || "";
            initialized = true;
          }
          transcriptCacheRef.current.set(pKey, session, {
            messages: chats,
            hasEarlier: result.has_more,
          });
          if (result.events.length > 0) {
            const rows = await fillTraces(client, session, result.events);
            for (const m of rows) knownIds.add(m.messageId);
            transcriptCacheRef.current.set(pKey, session, {
              messages: rows,
              hasEarlier: result.has_more,
            });
            if (!stopped) {
              setMessages((current) => mergeTranscript(current, rows));
              latest = rows.at(-1)?.messageId || latest;
            }
          }
        } else {
          const result = await client.pollMessages(
            session,
            latest || undefined,
          );
          if (!stopped && result.messages.length > 0) {
            const rows = mergeTranscript([], result.messages);
            if (rows.length) {
              latest = rows.at(-1)!.messageId;
              const sessionKey = sessionUnreadKey(pKey, session);
              const newlyArrivedAgents = rows.filter(
                (m) =>
                  !knownIds.has(m.messageId) &&
                  m.senderType === "agent" &&
                  m.content.trim().length > 0,
              );
              for (const m of rows) knownIds.add(m.messageId);
              setMessages((current) => {
                const merged = mergeTranscript(current, rows);
                if (
                  merged.length === current.length &&
                  merged.every(
                    (m, i) =>
                      m.messageId === current[i].messageId &&
                      m.content === current[i].content &&
                      m.metadata === current[i].metadata,
                  )
                )
                  return current;
                return merged;
              });
              const lastMsg = rows.at(-1);
              const lastTs = lastMsg?.createdAt
                ? Date.parse(lastMsg.createdAt) || Date.now()
                : Date.now();
              if (windowFocusedRef.current) {
                markSessionRead(pKey, session, Math.max(Date.now(), lastTs));
              } else if (newlyArrivedAgents.length > 0) {
                const reply = newlyArrivedAgents.at(-1)!;
                const replyTs = reply.createdAt
                  ? Date.parse(reply.createdAt) || Date.now()
                  : Date.now();
                const prevNotified = notifiedAtRef.current[sessionKey] || 0;
                if (replyTs > prevNotified) {
                  notifiedAtRef.current[sessionKey] = replyTs;
                  setUnreadSessions((current) => ({
                    ...current,
                    [sessionKey]: replyTs,
                  }));
                  const currentChannel = (
                    sessionsByProjectRef.current[pKey] || []
                  ).find((row) => channelName(row) === session);
                  const notifTitle = currentChannel?.title || t("新会话");
                  const preview = previewNotificationText(reply.content);
                  const body = preview
                    ? `${reply.senderName}: ${preview}`
                    : t("已有新回复");
                  sendDesktopNotification(notifTitle, body);
                }
              }
            }
          }
        }
      } catch (e) {
        if (!stopped) {
          setLoadingMessages(false);
          fail(e);
        }
      } finally {
        inFlight = false;
      }
    };
    void refresh();
    const stream = new EventSource(client.getSSEUrl(session));
    let frame = 0;
    const onEvent = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void refresh());
    };
    stream.onmessage = onEvent;
    stream.addEventListener("event", onEvent);
    stream.addEventListener("workspace.message.posted", onEvent);
    const timer = setInterval(refresh, 3500);
    return () => {
      stopped = true;
      stream.close();
      cancelAnimationFrame(frame);
      clearInterval(timer);
    };
  }, [client, session, project?.slug, fail]);
  useEffect(() => {
    if (!project || !session || loadingMessages) return;
    if (messages.some((m) => m.sessionId !== session)) return;
    transcriptCacheRef.current.set(projectKey(project), session, {
      messages,
      hasEarlier,
    });
  }, [project, session, messages, hasEarlier, loadingMessages]);
  useEffect(() => {
    if (!pinnedToBottom.current) return;
    const conversation = scroll.current;
    if (!conversation) return;
    conversation.scrollTo({ top: conversation.scrollHeight, behavior: "auto" });
  }, [session, messages.at(-1)?.messageId, messages.at(-1)?.content]);
  const selectProject = (slug: string) => {
    setActiveSlug(slug);
    setView("chat");
    setProjectsMenuOpen(false);
  };
  const openSessionInProject = (target: Project, channel: string) => {
    const key = projectKey(target);
    markSessionRead(key, channel, Date.now());
    setView("chat");
    if (key === activeSlug) {
      setSession(channel);
      return;
    }
    pendingSessionRef.current = { projectKey: key, channel };
    setActiveSlug(key);
  };
  const openMessageInProject = (
    target: Project,
    channel: string,
    messageId: string,
  ) => {
    pendingJumpRef.current = {
      projectKey: projectKey(target),
      channel,
      messageId,
      pagesLoaded: 0,
    };
    openSessionInProject(target, channel);
  };
  useEffect(() => {
    const target = pendingJumpRef.current;
    if (!target || view !== "chat") return;
    if (target.projectKey !== activeSlug || target.channel !== session) return;

    const root = scroll.current;
    const node = root?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(target.messageId)}"]`,
    );
    if (root && node) {
      pendingJumpRef.current = null;
      pinnedToBottom.current = false;
      requestAnimationFrame(() => {
        const currentRoot = scroll.current;
        const currentNode = currentRoot?.querySelector<HTMLElement>(
          `[data-message-id="${CSS.escape(target.messageId)}"]`,
        );
        if (!currentRoot || !currentNode) return;
        const top = scrollTargetTop(
          currentRoot.getBoundingClientRect().top,
          currentRoot.scrollTop,
          currentNode.getBoundingClientRect().top,
          84,
        );
        currentRoot.scrollTo({ top, behavior: "smooth" });
      });
      setHighlightedMessageId(target.messageId);
      return;
    }

    if (!messages.length) return;
    if (
      !hasEarlier ||
      !client ||
      jumpInFlightRef.current ||
      target.pagesLoaded >= 8
    ) {
      if (!jumpInFlightRef.current) pendingJumpRef.current = null;
      return;
    }

    const beforeId = messages[0]?.messageId;
    if (!beforeId) {
      pendingJumpRef.current = null;
      return;
    }
    target.pagesLoaded += 1;
    jumpInFlightRef.current = true;
    void (async () => {
      try {
        const result = await client.loadMessageHistory(session, {
          before: beforeId,
          limit: 100,
        });
        const rows = await fillTraces(client, session, result.events, false);
        if (
          projectRef.current &&
          projectKey(projectRef.current) === target.projectKey &&
          sessionRef.current === target.channel
        ) {
          setMessages((current) => mergeTranscript(current, rows));
          setHasEarlier(result.has_more);
        }
      } catch {
        pendingJumpRef.current = null;
      } finally {
        jumpInFlightRef.current = false;
      }
    })();
  }, [activeSlug, session, view, messages, hasEarlier, client]);
  const newSession = useCallback(
    async (targetProject?: Project) => {
      const target = targetProject || project;
      if (!target) return;
      const targetClient =
        targetProject && projectKey(targetProject) !== activeSlug
          ? projectApi(target)
          : client || projectApi(target);
      const key = projectKey(target);
      await run(async () => {
        const created = await targetClient.createChannel({
          title: t("新会话"),
          participants: [],
          creatorId: target.memberEmail || "local@localhost",
        });
        const discovery = await targetClient.discover();
        const rows = discovery.channels.filter(
          (c) => c.status !== "archived" && c.status !== "deleted",
        );
        updateProjectSessions(key, rows);
        markSessionRead(key, created.sessionId, Date.now());
        setCollapsedProjects((current) =>
          current[key] ? { ...current, [key]: false } : current,
        );
        if (key === activeSlug) {
          setSession(created.sessionId);
        } else {
          pendingSessionRef.current = {
            projectKey: key,
            channel: created.sessionId,
          };
          setActiveSlug(key);
        }
        setView("chat");
        requestAnimationFrame(() => composerRef.current?.focus());
      });
    },
    [activeSlug, client, project, run, t, updateProjectSessions],
  );
  const newFreeConversation = async () => {
    const existing = projects.find((p) => !p.directory && !p.endpoint);
    if (existing) {
      await newSession(existing);
      return;
    }
    await run(async () => {
      const createdProject = await local<Project>("/projects", "POST", {
        name: t("自由对话"),
      });
      await refreshProjects();
      const targetClient = projectApi(createdProject);
      const created = await targetClient.createChannel({
        title: t("新会话"),
        participants: [],
        creatorId: createdProject.memberEmail || "local@localhost",
      });
      const discovery = await targetClient.discover();
      const rows = discovery.channels.filter(
        (c) => c.status !== "archived" && c.status !== "deleted",
      );
      const key = projectKey(createdProject);
      updateProjectSessions(key, rows);
      pendingSessionRef.current = {
        projectKey: key,
        channel: created.sessionId,
      };
      setActiveSlug(key);
      setView("chat");
      requestAnimationFrame(() => composerRef.current?.focus());
    });
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isSearchShortcut(event, macPlatform)) {
        if (overlay && overlay !== "search") return;
        event.preventDefault();
        setOverlay((current) => (current === "search" ? null : "search"));
        return;
      }
      if (isSidebarToggleShortcut(event, macPlatform)) {
        if (overlay) return;
        event.preventDefault();
        setSidebarCollapsed((current) => !current);
        return;
      }
      if (overlay || busy || !apiOnline || !project) return;
      if (!isNewSessionShortcut(event, macPlatform)) return;
      event.preventDefault();
      void newSession();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [overlay, busy, apiOnline, project, macPlatform, newSession]);
  const reloadSession = async (
    target: Project,
    channel: string,
    participants: string[],
  ) => {
    const targetClient =
      projectKey(target) === activeSlug && client ? client : projectApi(target);
    setSessionMenu(null);
    await run(async () => {
      const targetAgents =
        projectKey(target) === activeSlug
          ? agents
          : await targetClient.listAgents();
      const known = targetAgents
        .map((agent) => agent.agentName)
        .filter(Boolean);
      const named = participants.filter((name) => known.includes(name));
      const targets = named.length ? named : known;
      if (!targets.length) throw new Error(t("没有可重新加载的智能体"));
      await Promise.all(
        targets.map((name) =>
          targetClient.sendAgentControl(name, "restart", { channel }),
        ),
      );
      setNotice(t("会话已重新加载"));
    });
  };
  const renameSession = async (
    target: Project,
    channel: string,
    title: string,
  ) => {
    const targetClient =
      projectKey(target) === activeSlug && client ? client : projectApi(target);
    const key = projectKey(target);
    const name = title.trim();
    if (!name) return;
    setSessionMenu(null);
    await run(async () => {
      await targetClient.updateChannel(channel, { title: name });
      const renameRows = (rows: NetworkChannel[]) =>
        rows.map((row) =>
          channelName(row) === channel ? { ...row, title: name } : row,
        );
      setSessionsByProject((current) => ({
        ...current,
        [key]: renameRows(current[key] || []),
      }));
      if (key === activeSlug) {
        setSessions((current) => renameRows(current));
      }
      setNotice(t("名称已更新"));
    });
  };
  const setSessionVisibility = async (
    target: Project,
    channel: string,
    visibility: SessionVisibility,
  ) => {
    const targetClient =
      projectKey(target) === activeSlug && client ? client : projectApi(target);
    const key = projectKey(target);
    setSessionMenu(null);
    await run(async () => {
      await targetClient.updateChannelAccess(channel, { visibility });
      const patchRows = (rows: NetworkChannel[]) =>
        rows.map((row) =>
          channelName(row) === channel ? { ...row, visibility } : row,
        );
      setSessionsByProject((current) => ({
        ...current,
        [key]: patchRows(current[key] || []),
      }));
      if (key === activeSlug) {
        setSessions((current) => patchRows(current));
      }
      setNotice(
        visibility === "public"
          ? t("已对项目成员公开")
          : t("已设为仅自己可见"),
      );
    });
  };
  const copySession = async (
    target: Project,
    channel: string,
    title: string,
  ) => {
    const targetClient =
      projectKey(target) === activeSlug && client ? client : projectApi(target);
    setSessionMenu(null);
    await run(async () => {
      const events: ONMEvent[] = [];
      let before: string | undefined;
      for (let page = 0; page < 50; page++) {
        const result = await targetClient.loadMessageHistory(channel, {
          before,
          limit: 100,
        });
        events.push(...result.events);
        const oldest = result.oldest_id || result.events.at(-1)?.id;
        if (!result.has_more || !result.events.length || !oldest || oldest === before)
          break;
        before = oldest;
      }
      events.reverse();
      await writeClipboard(
        sessionMarkdown(title, events.map((event) => eventToMessage(event))),
      );
      setNotice(t("已复制为 Markdown"));
    });
  };
  const removeSession = async (target: Project, name: string) => {
    const targetClient =
      projectKey(target) === activeSlug && client ? client : projectApi(target);
    const key = projectKey(target);
    if (!window.confirm(t("永久删除此会话？消息和附件会一并删除。"))) return;
    setSessionMenu(null);
    await run(async () => {
      await targetClient.updateChannel(name, { status: "deleted" });
      transcriptCacheRef.current.delete(key, name);
      const discovery = await targetClient.discover();
      const rows = discovery.channels.filter(
        (c) => c.status !== "archived" && c.status !== "deleted",
      );
      updateProjectSessions(key, rows);
      if (key === activeSlug) {
        setSession((current) => {
          if (current !== name) return current;
          return rows[0] ? channelName(rows[0]) : "";
        });
      }
      setNotice(t("会话已删除"));
    });
  };
  const removeProject = async (target: Project) => {
    await run(async () => {
      transcriptCacheRef.current.clearProject(projectKey(target));
      if (target.endpoint) {
        remember(
          "oa:minimal:remote-projects",
          readPreference<Project[]>("oa:minimal:remote-projects", []).filter(
            (row) => projectKey(row) !== projectKey(target),
          ),
        );
      } else await local(`/projects/${target.slug}`, "DELETE");
      await refreshProjects();
      setNotice(t("项目已移除"));
    });
  };
  const send = async (
    text: string,
    attached: WorkspaceFile[],
  ): Promise<boolean> => {
    if (!client || !project || (!text && attached.length === 0) || busy)
      return false;
    const targetProject = projectKey(project);
    const activeAgents = agents.filter((agent) => agent.status !== "removed");
    const addressed = canonicalizeMentions(
      text,
      activeAgents.map((agent) => ({
        agentName: agent.agentName,
        displayName: agent.displayName,
      })),
    );
    const knownAgentNames = activeAgents.flatMap((agent) =>
      [agent.agentName, agent.displayName].filter((v): v is string => !!v),
    );
    const autoTitle = deriveSessionTitle(addressed.text, attached, {
      knownAgents: knownAgentNames,
      fallback: t("附件"),
    });
    let sentOk = false;
    setSending(true);
    try { await run(async () => {
      let channel = session;
      let shouldAutoTitle = false;
      if (!channel) {
        const created = await client.createChannel({
          title: autoTitle || t("新会话"),
          participants: addressed.names,
          creatorId: project?.memberEmail || "local@localhost",
          ...(isProjectShareable(project)
            ? { visibility: draftVisibility }
            : {}),
        });
        channel = created.sessionId;
      } else {
        const current = sessions.find((s) => channelName(s) === channel);
        shouldAutoTitle = !!autoTitle && isDefaultSessionTitle(current?.title);
        for (const agent of addressed.names)
          if (!current?.participants.includes(agent))
            await client.addChannelParticipant(channel, agent);
      }
      if (addressed.names.length && nativeAvailable())
        await native("connector", { action: "start", payload: {} });
      const baseline = await beforeSend(project);
      const sent = await client.sendMessage(
        channel,
        addressed.text,
        selfName,
        addressed.names,
        attached.map((f) => ({
          fileId: f.id,
          filename: f.filename,
          contentType: f.contentType,
          url: client.getFileUrl(f.id),
        })),
        project.memberEmail || "local@localhost",
      );
      rememberChanges(sent.id, baseline);
      markSessionRead(
        targetProject,
        channel,
        Math.max(Date.now(), sent.timestamp || 0),
      );
      sentOk = true;
      setSending(false);
      if (
        projectRef.current &&
        projectKey(projectRef.current) !== targetProject
      )
        return;
      setMessages(current => mergeTranscript(current, [eventToMessage(sent)]));
      pinnedToBottom.current = true;
      setSession(channel);
      const [result, discovery] = await Promise.all([
        client.loadMessageHistory(channel, { limit: 100 }),
        client.discover(),
      ]);
      if (
        projectRef.current &&
        projectKey(projectRef.current) === targetProject
      ) {
        setMessages((current) =>
          mergeTranscript(current, result.events.map(eventToMessage)),
        );
        let nextSessions = discovery.channels.filter(
          (c) => c.status !== "archived" && c.status !== "deleted",
        );
        if (shouldAutoTitle) {
          const refreshed = nextSessions.find(
            (c) => channelName(c) === channel,
          );
          if (refreshed && isDefaultSessionTitle(refreshed.title)) {
            try {
              await client.updateChannel(channel, {
                title: autoTitle,
                autoTitle: true,
              });
              nextSessions = nextSessions.map((row) =>
                channelName(row) === channel
                  ? { ...row, title: autoTitle }
                  : row,
              );
            } catch {
              // Keep server title when the user lacks permission to update it.
            }
          }
        }
        setSessions(nextSessions);
        setSessionsByProject((current) => ({
          ...current,
          [targetProject]: nextSessions,
        }));
      }
    }); } finally { setSending(false); }
    return sentOk;
  };
  useEffect(() => {
    if (view !== "chat") return;
    if (pendingReference.current) {
      const name = pendingReference.current;
      pendingReference.current = "";
      requestAnimationFrame(() => composerRef.current?.appendReference(name));
    }
    if (pendingMention.current) {
      const agentName = pendingMention.current;
      pendingMention.current = "";
      requestAnimationFrame(() => composerRef.current?.appendMention(agentName));
    }
  }, [view]);
  const mentionAgentFromRoster = useCallback(
    (agentName: string) => {
      if (view === "chat") {
        composerRef.current?.appendMention(agentName);
      } else {
        pendingMention.current = agentName;
        setView("chat");
      }
    },
    [view],
  );
  const activeSession = sessions.find((s) => channelName(s) === session);
  const available = agentsForProject(agents, {
    remote: !!project?.endpoint,
    slug: project?.slug,
    boundNames:
      !project?.endpoint &&
      device?.projectSlug === project?.slug &&
      Array.isArray(device?.projectAgents)
        ? device.projectAgents
        : null,
  });
  const mentionAgentsKey = available
    .map((agent) => `${agent.agentName}\0${agent.displayName || ""}`)
    .join("\n");
  const mentionAgents = useMemo(
    () =>
      available.map((agent) => ({
        agentName: agent.agentName,
        displayName: agent.displayName,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mentionAgentsKey],
  );
  const selectedLabel = (name: string) =>
    label(agents.find((a) => a.agentName === name)?.displayName || name);

  const collab = useCollabWorkspace({ project, session, apiOnline });
  const [planLaunchOpen, setPlanLaunchOpen] = useState(false);
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab | null>(null);
  const [workbenchTabRev, setWorkbenchTabRev] = useState(0);
  const [selectedWorkItemId, setSelectedWorkItemId] = useState<string | null>(
    null,
  );
  const openWorkbenchTab = useCallback(
    (nextTab: WorkbenchTab, workItemId?: string) => {
      if (workItemId) setSelectedWorkItemId(workItemId);
      setWorkbenchTab(nextTab);
      setWorkbenchTabRev((n) => n + 1);
      setInspectorTab(nextTab);
      setArtifactsOpen(true);
    },
    [],
  );
  useEffect(() => {
    setPlanLaunchOpen(false);
    setSelectedWorkItemId(null);
  }, [activeSlug, session]);
  const hideWait = async (agent: string, messageId: string) => {
    if (!client || !session) return;
    await run(async () => {
      const event = await client.sendEvent({
        type: "workspace.message.posted",
        source: `human:${selfEmail}`,
        target: `channel/${session}`,
        payload: {
          content: "",
          message_type: "status",
          sender_name: selfName,
          sender_type: "human",
        },
        metadata: {
          cancelled_message_id: messageId,
          cancelled_agent: agent,
          target_agents: ["__no_response__"],
        },
        visibility: "channel",
      });
      setMessages((current) => mergeTranscript(current, [eventToMessage(event)]));
      setNotice(t("已隐藏等待提示"));
    });
  };
  const stopExecution = async (agent: string, messageId: string) => {
    if (!client || !session) return;
    await run(async () => {
      await client.sendAgentControl(agent, "stop", { channel: session });
      const event = await client.sendEvent({
        type: "workspace.message.posted",
        source: `human:${selfEmail}`,
        target: `channel/${session}`,
        payload: {
          content: "",
          message_type: "status",
          sender_name: selfName,
          sender_type: "human",
        },
        metadata: {
          stop_requested_message_id: messageId,
          stop_requested_agent: agent,
          stop_scope: "channel",
          target_agents: ["__no_response__"],
        },
        visibility: "channel",
      });
      setMessages((current) => mergeTranscript(current, [eventToMessage(event)]));
      setNotice(t("已发送停止请求（作用于本会话）"));
    });
  };
  const documentRequest = useRef(0);
  const openDocument = (href: string) => {
    if (href.startsWith("#")) return;
    const owner = project;
    const request = ++documentRequest.current;
    void run(async () => {
      const link = documentLink(href, owner?.endpoint || API_BASE);
      if (!link || !client || !owner) throw new Error(t("无法打开此文档"));
      const root = owner.directory || device?.defaultDirectory;
      const localRoot =
        nativeAvailable() && !owner.endpoint && root ? root : undefined;
      const relPath =
        !link.fileId && localRoot
          ? projectRelativePath(localRoot, link.path)
          : null;
      const displayName =
        (relPath || link.path).split("/").pop() || relPath || link.path;
      setInspectorTab(relPath !== null ? "files" : "artifacts");
      setArtifactsOpen(true);
      setPreviewSafe({
        name: displayName,
        text: t("正在加载文档…"),
        source:
          relPath !== null
            ? t("本地目录 · {0}", { "0": relPath || "." })
            : t("项目文件存储"),
        tab: relPath !== null ? "files" : "artifacts",
        relativePath: relPath !== null ? relPath : undefined,
        fileId: link.fileId,
        revision: request,
      });
      const stillCurrent = () =>
        request === documentRequest.current &&
        projectRef.current &&
        projectKey(projectRef.current) === projectKey(owner);
      const previewBlob = async (
        blob: Blob,
        filename: string,
        fileId: string,
      ) => {
        const isImg = isImageAttachment({ filename, contentType: blob.type });
        const limit = isImg ? 20 * 1024 * 1024 : 2 * 1024 * 1024;
        if (blob.size > limit) throw new Error(t("文件过大，无法预览"));
        if (isImg) {
          const imageUrl = URL.createObjectURL(blob);
          if (stillCurrent()) {
            setPreviewSafe({
              name: filename,
              text: "",
              imageUrl,
              source: t("项目文件存储"),
              tab: "artifacts",
              fileId,
              revision: request,
            });
          } else {
            URL.revokeObjectURL(imageUrl);
          }
          return;
        }
        const text = await blob.text();
        if (stillCurrent()) {
          setPreviewSafe({
            name: filename,
            text: text || t("此文件为空"),
            source: t("项目文件存储"),
            tab: "artifacts",
            fileId,
            revision: request,
          });
        }
      };
      try {
        // Prefer local project file when the link resolves inside the workspace directory.
        if (relPath !== null && localRoot) {
          try {
            const text = await native<string>("read_file", {
              root: localRoot,
              relative: relPath,
            });
            if (stillCurrent()) {
              setPreviewSafe({
                name: displayName,
                text: text || t("此文件为空"),
                source: t("本地目录 · {0}", { "0": relPath }),
                tab: "files",
                relativePath: relPath,
                revision: request,
              });
            }
            return;
          } catch (localErr) {
            // If the link points to a directory inside the project, open it in the Files tab.
            try {
              await native<FileEntry[]>("list_files", {
                root: localRoot,
                relative: relPath,
              });
              if (stillCurrent()) {
                setPreviewSafe({
                  name: displayName || t("项目根目录"),
                  text: "",
                  source: t("本地目录 · {0}", { "0": relPath || "." }),
                  kind: "folder",
                  tab: "files",
                  relativePath: relPath,
                  revision: request,
                });
              }
              return;
            } catch {
              // Fall through to check uploaded project storage files before failing.
              const stored = await client
                .listFiles()
                .then((res) => matchingFile(res.files, link.path))
                .catch(() => undefined);
              if (stored) {
                const response = await client.fetchFile(
                  stored.id,
                  AbortSignal.timeout(15000),
                );
                await previewBlob(await response.blob(), stored.filename, stored.id);
                return;
              }
              throw localErr;
            }
          }
        }
        const file = link.fileId
          ? undefined
          : matchingFile((await client.listFiles()).files, link.path);
        if (link.fileId || file) {
          const id = link.fileId || file!.id;
          const response = await client.fetchFile(
            id,
            AbortSignal.timeout(15000),
          );
          await previewBlob(await response.blob(), file?.filename || link.path, id);
        } else {
          if (!localRoot) throw new Error(t("当前项目中未找到此文档"));
          const text = await native<string>("read_file", {
            root: localRoot,
            relative: link.path,
          });
          if (stillCurrent())
            setPreviewSafe({
              name: displayName,
              text: text || t("此文件为空"),
              source: t("本地项目目录"),
              tab: "files",
              revision: request,
            });
        }
      } catch (error) {
        if (stillCurrent())
          setPreviewSafe({
            name: displayName,
            text: error instanceof Error ? error.message : String(error),
            source: t("无法打开此文档"),
            tab: relPath !== null ? "files" : "artifacts",
            relativePath: relPath !== null ? relPath : undefined,
            revision: request,
          });
        throw error;
      }
    });
  };
  const openDocumentRef = useRef(openDocument);
  openDocumentRef.current = openDocument;
  const stableOpenDocument = useCallback((href: string) => {
    openDocumentRef.current(href);
  }, []);
  const resolveMenuFile = async (target: FileTarget): Promise<string> => {
    if (!project || !client) throw new Error(t("当前项目中未找到此文档"));
    if (target.relative !== undefined) return native<string>("file_path", { root: project.directory || device?.defaultDirectory, relative: target.relative });
    const link = target.href ? documentLink(target.href, project.endpoint || API_BASE) : null;
    const fileId = target.fileId || link?.fileId;
    const available = (await client.listFiles()).files;
    const file = fileId ? available.find(file => file.id === fileId) : matchingFile(available, link?.path || "");
    const id = fileId || file?.id;
    if (id) {
      if (!project.endpoint) return native<string>("file_path", { fileId: id });
      const response = await client.fetchFile(id, AbortSignal.timeout(30000));
      const blob = await response.blob();
      if (blob.size > 64 * 1024 * 1024) throw new Error(t("文件过大，无法预览"));
      const name = (target.name || file?.filename || id).split("/").pop() || id;
      const path = await native<string>("cache_remote_file", { fileId: id, name, data: Array.from(new Uint8Array(await blob.arrayBuffer())) });
      setNotice(t("已保存远程文件的本地副本"));
      return path;
    }
    if (!link || project.endpoint) throw new Error(t("当前项目中未找到此文档"));
    return native<string>("file_path", { root: project.directory || device?.defaultDirectory, relative: link.path });
  };
  const artifacts = useMemo(
    () => sessionArtifacts(session, messages, sessionFiles),
    [session, messages, sessionFiles],
  );
  const attachmentStamp = artifacts.map(file => file.fileId || file.filename).join("\n");
  useEffect(() => {
    setPreviewSafe(null);
    ++documentRequest.current;
    setSessionFiles([]);
  }, [session, client, setPreviewSafe]);
  useEffect(() => {
    if (!client || !session) return;
    let stopped = false;
    const refresh = async () => {
      try {
        const result = await client.listFiles();
        if (!stopped) setSessionFiles(result.files.filter(file => file.channelName === session));
      } catch { /* Message attachments remain usable when storage is unavailable. */ }
    };
    void refresh();
    const timer = setInterval(refresh, 10000);
    return () => { stopped = true; clearInterval(timer); };
  }, [client, session, attachmentStamp]);
  const openArtifact = (file: Artifact) => {
    if (!file.fileId) { openDocument(file.filename); return; }
    const request = ++documentRequest.current;
    const owner = project;
    setInspectorTab("artifacts");
    setArtifactsOpen(true);
    setPreviewSafe({ name: file.filename, text: t("正在加载文档…"), source: t("项目文件存储"), tab: "artifacts", fileId: file.fileId, revision: request });
    void run(async () => {
      try {
        const response = await client!.fetchFile(file.fileId!, AbortSignal.timeout(15000));
        const blob = await response.blob();
        const isImg = isImageAttachment({ filename: file.filename, contentType: blob.type });
        if (blob.size > (isImg ? 20 : 2) * 1024 * 1024) throw new Error(t("文件过大，无法预览"));
        const stillCurrent =
          request === documentRequest.current &&
          owner &&
          projectRef.current &&
          projectKey(projectRef.current) === projectKey(owner);
        if (isImg) {
          const imageUrl = URL.createObjectURL(blob);
          if (stillCurrent)
            setPreviewSafe({ name: file.filename, text: "", imageUrl, source: t("项目文件存储"), tab: "artifacts", fileId: file.fileId, revision: request });
          else URL.revokeObjectURL(imageUrl);
          return;
        }
        const text = await blob.text();
        if (stillCurrent)
          setPreviewSafe({ name: file.filename, text, source: t("项目文件存储"), tab: "artifacts", fileId: file.fileId, revision: request });
      } catch (error) {
        if (request === documentRequest.current)
          setPreviewSafe({ name: file.filename, text: error instanceof Error ? error.message : String(error), source: t("无法打开此文档"), tab: "artifacts", fileId: file.fileId, revision: request });
        throw error;
      }
    });
  };
  const [preferredPanels, setPreferredPanels] = useState(() => readPanelWidths(readPreference("agentteams:panel-widths", DEFAULT_PANELS)));
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => remember("agentteams:panel-widths", preferredPanels), 150);
    return () => clearTimeout(timer);
  }, [preferredPanels]);
  const panels = panelLayout(
    preferredPanels,
    viewportWidth,
    artifactsOpen || !!preview,
    sidebarCollapsed,
  );
  const waiting = useMemo(
    () => waitingRequests(messages, available),
    [messages, available],
  );
  const runtimeNeed = runtimeGaps(runtime, apiOnline);
  const needsRuntime =
    runtimeNeed.node || runtimeNeed.python || runtimeNeed.packages;
  useEffect(() => {
    if (!needsRuntime) return;
    const timer = setInterval(() => {
      void refreshRuntime().catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [needsRuntime, refreshRuntime]);
  const requestAgain = async (response: WorkspaceMessage) => {
    const original = originalRequest(messages, response, selfEmail);
    if (!original || !client || !project) throw new Error(t("找不到可重新请求的原始消息"));
    const owner = projectKey(project);
    if (nativeAvailable() && !project.endpoint) await native("connector", { action: "start", payload: {} });
    const files = Array.isArray(original.metadata?.attachments) ? original.metadata.attachments : [];
    const attachments = files.flatMap((value: unknown) => {
      if (!value || typeof value !== "object") return [];
      const file = value as Record<string, unknown>;
      const id = file.fileId || file.file_id;
      return typeof id === "string" && typeof file.filename === "string" ? [{fileId: id, filename: file.filename, contentType: typeof file.contentType === "string" ? file.contentType : "application/octet-stream", url: client.getFileUrl(id)}] : [];
    });
    const baseline = await beforeSend(project);
    const event = await client.sendMessage(original.sessionId, `@${response.senderName}\n${original.content}`, selfName, [response.senderName], attachments, selfEmail);
    rememberChanges(event.id, baseline);
    if (projectRef.current && projectKey(projectRef.current) === owner && sessionRef.current === original.sessionId) setMessages(current => mergeTranscript(current, [eventToMessage(event)]));
  };
  const turns = useMemo(() => groupTranscript(messages), [messages]);
  const markers = useMemo(() => turnMarkers(turns), [turns]);
  const markerIds = useMemo(() => new Set(markers.map((turn) => turn.id)), [markers]);
  const syncActiveTurn = useCallback(() => {
    const root = scroll.current;
    if (!root || markers.length < 2) return;
    const rootTop = root.getBoundingClientRect().top;
    const nodes = [...root.querySelectorAll<HTMLElement>("[data-turn]")].map(
      (node) => ({
        id: node.dataset.turn || "",
        top: node.getBoundingClientRect().top,
      }),
    );
    const next = activeTurnForViewport(rootTop, nodes);
    if (next && next !== activeTurnRef.current) setActiveTurn(next);
  }, [markers.length]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => syncActiveTurn());
    return () => cancelAnimationFrame(frame);
  }, [markers, session, syncActiveTurn]);
  useEffect(
    () => () => {
      if (scrollRaf.current) cancelAnimationFrame(scrollRaf.current);
    },
    [],
  );
  const agentCount = agents.filter((a) => a.status === "online").length;
  const { boundProjects, conversationProjects } = useMemo(
    () => groupProjectsForSidebar(projects),
    [projects],
  );
  const sortedBoundProjects = useMemo(
    () =>
      sortProjectsForSidebar(
        boundProjects,
        projectKey,
        sessionsByProject,
        projectSort,
      ),
    [boundProjects, sessionsByProject, projectSort],
  );
  const freeConversationItems = useMemo(() => {
    const items: Array<{ project: Project; channel: NetworkChannel }> = [];
    for (const convProject of conversationProjects) {
      const key = projectKey(convProject);
      const rows =
        key === activeSlug
          ? sessions.length
            ? sessions
            : sessionsByProject[key] || []
          : sessionsByProject[key] || [];
      for (const ch of rows) {
        items.push({ project: convProject, channel: ch });
      }
    }
    return items.sort(
      (a, b) => sessionTimestampMs(b.channel) - sessionTimestampMs(a.channel),
    );
  }, [conversationProjects, activeSlug, sessions, sessionsByProject]);
  const renderSessionItem = (
    targetProject: Project,
    s: NetworkChannel,
    indented: boolean,
  ) => {
    const key = projectKey(targetProject);
    const name = channelName(s);
    const isActive = key === activeSlug && name === session && view === "chat";
    const planStatus =
      key === activeSlug ? collab.sessionPlanStatus.get(name) : undefined;
    const isUnread = !isActive && Boolean(unreadSessions[sessionUnreadKey(key, name)]);
    const age = formatRelativeAge(s);
    const shareable = isProjectShareable(targetProject);
    const visibility = normalizeSessionVisibility(s.visibility);
    const canToggleVis = canManageSessionVisibility(s, targetProject);
    return (
      <div
        className={`session-row${indented ? " indented" : ""}${isUnread ? " unread" : ""}`}
        key={`${key}:${name}`}
        onContextMenu={(event) => {
          event.preventDefault();
          setSessionMenu({
            x: Math.min(event.clientX, window.innerWidth - 288),
            y: Math.min(event.clientY, window.innerHeight - 236),
            project: targetProject,
            channel: name,
            title: s.title || t("未命名会话"),
            participants: s.participants || [],
            visibility,
            canManageVisibility: canToggleVis,
            renaming: false,
          });
        }}
      >
        <button
          type="button"
          className={isActive ? "active" : ""}
          onClick={() => openSessionInProject(targetProject, name)}
          title={s.title || name}
        >
          {isUnread && (
            <span
              className="session-unread-dot"
              title={t("有新回复")}
              aria-label={t("有新回复")}
            />
          )}
          {shareable && (
            <span
              className={`session-vis-icon ${visibility}`}
              title={
                visibility === "public"
                  ? t("对项目成员公开")
                  : t("仅自己可见")
              }
              aria-hidden="true"
            >
              {visibility === "public" ? (
                <Globe size={11} />
              ) : (
                <Lock size={11} />
              )}
            </span>
          )}
          <span className="session-title-text">
            {s.title || t("未命名会话")}
          </span>
          {planStatus && (
            <span
              className={`collab-session-dot status-${planStatus}`}
              title={t("包含协作计划")}
            />
          )}
          {age && <span className="session-age">{age}</span>}
        </button>
        <IconButton
          title={t("删除会话")}
          onClick={() => void removeSession(targetProject, name)}
        >
          <Trash2 />
        </IconButton>
      </div>
    );
  };
  return (
    <FileMenuProvider key={activeSlug} resolve={resolveMenuFile}>
    <MarkdownLinkContext.Provider value={stableOpenDocument}>
    <div
      className="app-shell"
      style={
        {
          "--sidebar-width": `${panels.sidebar}px`,
          "--artifacts-width": `${panels.artifacts}px`,
        } as CSSProperties
      }
    >
      <header
        className={`app-topbar${!sidebarCollapsed ? " with-sidebar" : ""}${macPlatform && nativeAvailable() && !isFullscreen ? " mac-overlay" : ""}`}
        data-tauri-drag-region="deep"
      >
        <div className="topbar-left">
          <IconButton
            title={`${t(sidebarCollapsed ? "展开侧边栏" : "收起侧边栏")} (${sidebarShortcut})`}
            onClick={() => setSidebarCollapsed((current) => !current)}
          >
            <PanelLeft />
          </IconButton>
          <IconButton
            title={`${t("搜索会话与消息")} (${searchShortcut})`}
            onClick={() => setOverlay("search")}
          >
            <Search />
          </IconButton>
        </div>
        <div className="topbar-center">
          <div className="topbar-breadcrumb">
            <span
              className="topbar-session-title"
              title={
                view === "chat"
                  ? activeSession?.title || t("新会话")
                  : t(titles[view])
              }
            >
              {view === "chat"
                ? activeSession?.title || t("新会话")
                : t(titles[view])}
            </span>
          </div>
          {view === "chat" &&
            isProjectShareable(project) &&
            (() => {
              const currentVis = activeSession
                ? normalizeSessionVisibility(activeSession.visibility)
                : draftVisibility;
              const canToggle = canManageSessionVisibility(
                activeSession,
                project,
              );
              const labelText =
                currentVis === "public"
                  ? t("对项目成员公开")
                  : t("仅自己可见");
              const Icon = currentVis === "public" ? Globe : Lock;
              if (!canToggle) {
                return (
                  <span
                    className={`visibility-pill readonly ${currentVis}`}
                    title={labelText}
                  >
                    <Icon size={11} />
                    <span>{labelText}</span>
                  </span>
                );
              }
              return (
                <button
                  type="button"
                  className={`visibility-pill ${currentVis}`}
                  disabled={busy}
                  title={
                    currentVis === "private"
                      ? t("点击切换为对项目成员公开")
                      : t("点击切换为仅自己可见")
                  }
                  onClick={() => {
                    const next = nextSessionVisibility(currentVis);
                    if (activeSession && project) {
                      void setSessionVisibility(
                        project,
                        channelName(activeSession),
                        next,
                      );
                    } else {
                      setDraftVisibility(next);
                    }
                  }}
                >
                  <Icon size={11} />
                  <span>{labelText}</span>
                </button>
              );
            })()}
        </div>
        <div className="topbar-right">
          {project &&
            (shouldShowAgentOnboarding({
              loading: loading || loadingProject,
              apiOnline,
              availableCount: available.length,
              project,
            }) ? (
              <button
                type="button"
                className="header-add-agent-pill"
                onClick={() => openAgentsDrawer("local")}
              >
                <Plus size={13} />
                <span>{t("添加智能体")}</span>
              </button>
            ) : (
              <button
                type="button"
                className="roster-pill"
                aria-pressed={
                  (artifactsOpen || !!preview) && inspectorTab === "members"
                }
                title={t("成员 {0} · 智能体 {1}", {
                  "0": teamMembers.length,
                  "1": available.length,
                })}
                aria-label={t(
                  "查看项目成员与智能体（成员 {0}，智能体 {1}）",
                  {
                    "0": teamMembers.length,
                    "1": available.length,
                  },
                )}
                onClick={() => {
                  const openMembers =
                    (artifactsOpen || !!preview) && inspectorTab === "members";
                  if (openMembers) {
                    setArtifactsOpen(false);
                    setPreviewSafe(null);
                  } else {
                    setInspectorTab("members");
                    setArtifactsOpen(true);
                  }
                }}
              >
                <span className="roster-pill-item">
                  <Users size={13} />
                  <span>{teamMembers.length}</span>
                </span>
                <span className="roster-pill-sep" aria-hidden="true">
                  ·
                </span>
                <span className="roster-pill-item">
                  <Bot size={13} />
                  <span>{available.length}</span>
                </span>
              </button>
            ))}
          {!project?.directory && !project?.endpoint ? (
            <button
              className="subtle-button"
              disabled={!project}
              onClick={() => setOverlay("convert")}
            >
              <FolderOpen size={14} />
              {" " + t("转为项目") + " "}
            </button>
          ) : (
            <>
              <button
                className="subtle-button"
                onClick={() => setOverlay("agents")}
              >
                <Settings2 size={14} />
                {" " + t("项目配置") + " "}
              </button>
              {!!project?.directory && !project?.endpoint && (
                <button
                  className="subtle-button"
                  onClick={() => setOverlay("settings")}
                >
                  <Share2 size={14} />
                  {" " + t("局域网邀请") + " "}
                </button>
              )}
            </>
          )}
          <IconButton
            title={t("右侧信息栏")}
            onClick={() => {
              const open = artifactsOpen || !!preview;
              setArtifactsOpen(!open);
              if (open) setPreviewSafe(null);
            }}
          >
            <PanelRight />
          </IconButton>
        </div>
      </header>
      <div className="app-body">
      {!sidebarCollapsed && (
      <aside className="sidebar">
        <div className="new-chat-area">
          <button
            type="button"
            className="new-chat-button"
            onClick={() => void newSession()}
            disabled={!project || busy || !apiOnline}
            title={`${t("新建会话")} (${newSessionShortcut})`}
          >
            <span className="new-chat-lead">
              <SquarePen size={15} className="new-chat-icon" />
              <span>{t("新建会话")}</span>
            </span>
            <kbd className="shortcut-badge" aria-hidden="true">
              {newSessionShortcut}
            </kbd>
          </button>
        </div>
        {collab.attentionItems.length > 0 && (
          <div className="collab-inbox" role="region" aria-label={t("待我处理")}>
            <div className="section-label">
              <span>
                {t("待我处理")} ({collab.attentionItems.length})
              </span>
            </div>
            <div className="collab-inbox-list">
              {collab.attentionItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`collab-inbox-item kind-${item.kind}`}
                  onClick={() => {
                    setSession(item.channel);
                    setView("chat");
                    if (item.kind === "gate3_accept") {
                      openWorkbenchTab("review");
                    }
                  }}
                  title={item.title}
                >
                  <span className="collab-inbox-dot" />
                  <span className="collab-inbox-text">{item.title}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <nav
          className="sessions sessions-tree"
          aria-label={t("会话列表")}
          ref={sidebarTreeRef}
        >
          <div
            className="sidebar-split-projects"
            style={{ height: `${sidebarSplit}%` }}
          >
            <div className="tree-section-head">
              <span>{t("项目")}</span>
              <div className="tree-section-actions">
                <IconButton
                  title={t("新建项目")}
                  onClick={() => setOverlay("project")}
                >
                  <Plus />
                </IconButton>
                <IconButton
                  title={t("加入局域网项目")}
                  onClick={() => setOverlay("join")}
                >
                  <Link2 />
                </IconButton>
                <div
                  className="tree-menu-anchor"
                  onMouseDown={(event) => event.stopPropagation()}
                >
                  <IconButton
                    title={t("项目排序")}
                    onClick={() => setProjectsMenuOpen((open) => !open)}
                  >
                    <SlidersHorizontal />
                  </IconButton>
                  {projectsMenuOpen && (
                    <div className="tree-popover-menu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setProjectSort("recent");
                          setProjectsMenuOpen(false);
                        }}
                      >
                        <span>{t("按最近活跃排序")}</span>
                        {projectSort === "recent" && <Check size={13} />}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setProjectSort("name");
                          setProjectsMenuOpen(false);
                        }}
                      >
                        <span>{t("按名称排序")}</span>
                        {projectSort === "name" && <Check size={13} />}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
            <div className="project-groups">
              {sortedBoundProjects.map((p) => {
                const key = projectKey(p);
                const isCollapsed = !!collapsedProjects[key];
                const isCurrentProject = key === activeSlug;
                const rawRows =
                  isCurrentProject && sessions.length
                    ? sessions
                    : sessionsByProject[key] || [];
                const projectSessions = sortSessionsByActivity(rawRows);
                const hasProjectUnread = projectSessions.some((row) => {
                  const rowName = channelName(row);
                  const rowActive =
                    key === activeSlug &&
                    rowName === session &&
                    view === "chat";
                  return (
                    !rowActive &&
                    Boolean(unreadSessions[sessionUnreadKey(key, rowName)])
                  );
                });
                return (
                  <div className="project-group" key={key}>
                    <div
                      className={`project-group-head${isCurrentProject ? " active" : ""}`}
                    >
                      <button
                        type="button"
                        className="project-group-toggle"
                        aria-expanded={!isCollapsed}
                        onClick={() => {
                          if (!isCurrentProject) {
                            selectProject(key);
                            if (isCollapsed) {
                              setCollapsedProjects((current) => ({
                                ...current,
                                [key]: false,
                              }));
                            }
                          } else {
                            setCollapsedProjects((current) => ({
                              ...current,
                              [key]: !current[key],
                            }));
                          }
                        }}
                        title={p.directory || p.name}
                      >
                        <span className="project-chevron" aria-hidden="true">
                          {isCollapsed ? (
                            <ChevronRight size={13} />
                          ) : (
                            <ChevronDown size={13} />
                          )}
                        </span>
                        <span className="project-name">{p.name}</span>
                      </button>
                      {isCollapsed && hasProjectUnread && (
                        <span
                          className="project-unread-dot"
                          title={t("有新回复")}
                          aria-label={t("有新回复")}
                        />
                      )}
                      {projectSessions.length > 0 && (
                        <span className="project-count" aria-hidden="true">
                          {projectSessions.length}
                        </span>
                      )}
                      <div className="project-group-actions">
                        <IconButton
                          title={t("在此项目中新建会话")}
                          onClick={() => void newSession(p)}
                          disabled={busy}
                        >
                          <Plus />
                        </IconButton>
                        <IconButton
                          title={t("项目配置")}
                          onClick={() => {
                            if (!isCurrentProject) selectProject(key);
                            setOverlay("agents");
                          }}
                        >
                          <Settings2 />
                        </IconButton>
                        <IconButton
                          title={t("删除项目")}
                          onClick={() => void removeProject(p)}
                        >
                          <Trash2 />
                        </IconButton>
                      </div>
                    </div>
                    {!isCollapsed && (
                      <div className="project-group-sessions">
                        {projectSessions.map((s) =>
                          renderSessionItem(p, s, true),
                        )}
                        {!projectSessions.length && (
                          <p className="sidebar-subhint">{t("暂无会话")}</p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              {!sortedBoundProjects.length && (
                <p className="sidebar-subhint">{t("点击 + 绑定项目目录")}</p>
              )}
            </div>
          </div>
          <div
            className="sidebar-resizer"
            role="separator"
            aria-label={t("调整项目与自由对话比例")}
            aria-orientation="horizontal"
            aria-valuenow={sidebarSplit}
            aria-valuemin={MIN_SIDEBAR_SPLIT}
            aria-valuemax={MAX_SIDEBAR_SPLIT}
            tabIndex={0}
            onDoubleClick={() => setSidebarSplit(DEFAULT_SIDEBAR_SPLIT)}
            onKeyDown={(event) => {
              if (event.key === "Home") {
                event.preventDefault();
                setSidebarSplit(DEFAULT_SIDEBAR_SPLIT);
                return;
              }
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              setSidebarSplit((current) =>
                clampSidebarSplit(
                  current +
                    (event.key === "ArrowDown" ? 1 : -1) *
                      (event.shiftKey ? 10 : 3),
                ),
              );
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              const height =
                sidebarTreeRef.current?.getBoundingClientRect().height;
              if (!height) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              sidebarSplitDrag.current = {
                y: event.clientY,
                ratio: sidebarSplit,
                height,
              };
              document.documentElement.classList.add("resizing-sidebar-split");
            }}
            onPointerMove={(event) => {
              if (!sidebarSplitDrag.current) return;
              const delta =
                ((event.clientY - sidebarSplitDrag.current.y) /
                  sidebarSplitDrag.current.height) *
                100;
              setSidebarSplit(
                clampSidebarSplit(sidebarSplitDrag.current.ratio + delta),
              );
            }}
            onPointerUp={(event) => {
              stopSidebarSplitDrag();
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
            }}
            onPointerCancel={stopSidebarSplitDrag}
            onLostPointerCapture={stopSidebarSplitDrag}
          />
          <div className="sidebar-split-conversations">
            <div className="tree-section-head tree-section-conversations">
              <span>{t("自由对话")}</span>
              <div className="tree-section-actions">
                <IconButton
                  title={t("新建自由对话")}
                  onClick={() => void newFreeConversation()}
                  disabled={busy || !apiOnline}
                >
                  <Plus />
                </IconButton>
              </div>
            </div>
            <div className="conversation-group-sessions">
              {freeConversationItems.map(
                ({ project: convProject, channel: s }) =>
                  renderSessionItem(convProject, s, false),
              )}
              {!freeConversationItems.length && (
                <p className="sidebar-hint">
                  {loading ? t("正在读取会话…") : t("从一个新会话开始")}
                </p>
              )}
            </div>
          </div>
        </nav>
        {sessionMenu && (
          <div
            className="file-context-menu"
            role="menu"
            style={{ left: sessionMenu.x, top: sessionMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            {sessionMenu.renaming ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void renameSession(
                    sessionMenu.project,
                    sessionMenu.channel,
                    sessionMenu.title,
                  );
                }}
              >
                <input
                  autoFocus
                  aria-label={t("会话名称")}
                  value={sessionMenu.title}
                  onChange={(event) =>
                    setSessionMenu({ ...sessionMenu, title: event.target.value })
                  }
                />
              </form>
            ) : (
              <>
                <button
                  role="menuitem"
                  onClick={() =>
                    void reloadSession(
                      sessionMenu.project,
                      sessionMenu.channel,
                      sessionMenu.participants,
                    )
                  }
                >
                  {t("重新加载")}
                </button>
                <button
                  role="menuitem"
                  onClick={() =>
                    setSessionMenu({ ...sessionMenu, renaming: true })
                  }
                >
                  {t("重命名")}
                </button>
                {sessionMenu.canManageVisibility && (
                  <button
                    role="menuitem"
                    onClick={() =>
                      void setSessionVisibility(
                        sessionMenu.project,
                        sessionMenu.channel,
                        nextSessionVisibility(sessionMenu.visibility),
                      )
                    }
                  >
                    {sessionMenu.visibility === "private"
                      ? t("对项目成员公开")
                      : t("设为仅自己可见")}
                  </button>
                )}
                <button
                  role="menuitem"
                  onClick={() =>
                    void copySession(
                      sessionMenu.project,
                      sessionMenu.channel,
                      sessionMenu.title,
                    )
                  }
                >
                  {t("复制为 Markdown")}
                </button>
                <button
                  role="menuitem"
                  className="session-menu-danger"
                  onClick={() =>
                    void removeSession(sessionMenu.project, sessionMenu.channel)
                  }
                >
                  {t("永久删除")}
                </button>
              </>
            )}
          </div>
        )}
        {project?.directory && (
          <section className="workspace-dock" aria-label={t("工作区")}>
            <div className="workspace-card">
              <div className="workspace-card-head" title={project.directory}>
                <span className="workspace-card-eyebrow">{t("工作区")}</span>
                <span className="workspace-card-sep" aria-hidden="true">·</span>
                <span className="workspace-card-project">{project.name}</span>
              </div>
              <nav className="workspace-grid" aria-label={t("工作区")}>
                {(
                  [
                    { id: "files", icon: FolderOpen, text: t("文件") },
                    {
                      id: "routines",
                      icon: Clock3,
                      text: t("定时任务"),
                    },
                    { id: "skills", icon: Zap, text: t("技能") },
                  ] as const
                ).map(({ id, icon: Icon, text }) => (
                  <button
                    key={id}
                    type="button"
                    className={`workspace-tile${view === id ? " active" : ""}`}
                    aria-current={view === id ? "page" : undefined}
                    onClick={() => setView(id)}
                  >
                    <Icon size={15} />
                    <span>{text}</span>
                  </button>
                ))}
              </nav>
            </div>
          </section>
        )}
        <div className="sidebar-bottom">
          {(() => {
            const needsAgent =
              nativeAvailable() && !loading && agentCount === 0 && !project?.endpoint;
            return (
              <button
                type="button"
                className={
                  needsAgent
                    ? "connection-pill needs-agent"
                    : "connection-pill"
                }
                onClick={() => openAgentsDrawer("local")}
              >
                <span className="connection-pill-lead">
                  <span
                    className={`status-dot ${device?.running ? "online" : ""}`}
                  />
                  <span>
                    {needsAgent ? (
                      <>
                        <strong>{t("智能体")}</strong> · {t("未接入")}
                      </>
                    ) : device?.running ? (
                      t("智能体 · {0} 在线", { "0": agentCount })
                    ) : nativeAvailable() ? (
                      agentCount > 0
                        ? t("连接器未运行 · {0} 智能体", { "0": agentCount })
                        : t("本机连接器未运行")
                    ) : (
                      t("浏览器预览 · 无原生连接")
                    )}
                  </span>
                </span>
                {needsAgent && (
                  <span className="connection-pill-add">+ {t("添加")}</span>
                )}
              </button>
            );
          })()}
          <IconButton
            title={t("应用设置")}
            onClick={() => setOverlay("settings")}
          >
            <Settings />
          </IconButton>
        </div>
        <PanelResizeHandle side="right" label={t("调整会话栏宽度")} value={panels.sidebar} min={panels.sidebarMin} max={panels.sidebarMax} onChange={sidebar => setPreferredPanels(current => ({ ...current, sidebar }))} onReset={() => setPreferredPanels(current => ({ ...current, sidebar: DEFAULT_PANELS.sidebar }))} />
      </aside>
      )}
      <main className="main-stage">
        {!apiOnline && (
          <div className="connection-banner">
            <span className="status-dot" />
            {" " +
              (startingApi
                ? t("正在启动本地服务…")
                : t("本地 API 未连接 · 127.0.0.1:18766"))}{" "}
            {!startingApi && (
              <button
                onClick={() =>
                  void run(async () => {
                    if (nativeAvailable()) await native("start_api");
                    await refreshProjects();
                  })
                }
              >
                {" " + t("重新连接") + " "}
              </button>
            )}
          </div>
        )}
        {needsRuntime && (
          <section className="runtime-setup">
            <div>
              <h2>{t("还需要本机运行环境")}</h2>
              <p>
                {t(
                  "会话和项目保存在本机，需要 Python 3.12 或更新版本。连接本机智能体需要 Node.js 18 或更新版本。安装完成后点重新检测。",
                )}
              </p>
            </div>
            {runtimeNeed.python && (
              <div className="runtime-row">
                <span>{t("未找到 Python 3.12 或更新版本")}</span>
                <button
                  className="primary-button"
                  onClick={() => openRuntime("python")}
                >
                  {t("下载 Python")}
                </button>
              </div>
            )}
            {runtimeNeed.packages && (
              <>
                <div className="runtime-row">
                  <span>
                    {t(
                      "Python 已安装，还没有本应用需要的库。安装需要网络，可能要几分钟。",
                    )}
                  </span>
                  <button
                    className="primary-button"
                    disabled={preparingRuntime || busy}
                    onClick={installRuntime}
                  >
                    {preparingRuntime
                      ? t("正在安装后端依赖…")
                      : t("安装后端依赖")}
                  </button>
                </div>
                {runtimeProgress?.message && (
                  <div className="runtime-progress" role="status">
                    <span>{runtimeProgress.message}</span>
                    {runtimeProgress.detail && (
                      <pre className="runtime-progress-detail">
                        {runtimeProgress.detail}
                      </pre>
                    )}
                  </div>
                )}
              </>
            )}
            {runtimeNeed.node && (
              <div className="runtime-row">
                <span>{t("未找到 Node.js 18 或更新版本")}</span>
                <button
                  className="primary-button"
                  onClick={() => openRuntime("node")}
                >
                  {t("下载 Node.js")}
                </button>
              </div>
            )}
            <button className="subtle-button" onClick={recheckRuntime}>
              {t("重新检测")}
            </button>
          </section>
        )}
        {(error || collab.collabError) && (
          <div role="alert" className="error-banner">
            <span>{t(error || collab.collabError)}</span>
            <IconButton
              title={t("关闭错误")}
              onClick={() => {
                setError("");
                collab.clearCollabError();
              }}
            >
              <X />
            </IconButton>
          </div>
        )}
        <div className="stage-body">
          <div className="primary-pane">
            {view === "chat" ? (
              <>
                {collab.activePlan && (
                  <PlanStatusBar
                    detail={collab.activePlan}
                    busy={collab.collabBusy}
                    onOpenReview={() => openWorkbenchTab("review")}
                    onOpenTruth={() => openWorkbenchTab("truth")}
                    onStopActive={(workItemId) => {
                      if (!collab.api) return;
                      void collab.runAction(async () => {
                        await collab.api!.stopWorkItem(workItemId);
                        setNotice(t("已发送停止请求（作用于本会话）"));
                      });
                    }}
                    onCancelPlan={() => {
                      if (!collab.api || !collab.activePlan) return;
                      void collab.runAction(async () => {
                        await collab.api!.cancelPlan(collab.activePlan!.plan.id);
                        setNotice(t("已取消协作计划"));
                      });
                    }}
                  />
                )}
                <div className="message-stage">
                  {markers.length > 1 && (
                    <nav className="turn-rail" aria-label={t("对话定位")}>
                      <div
                        className="turn-rail-track"
                        style={{ "--turns": markers.length } as CSSProperties}
                      >
                      {markers.map((turn) => (
                        <button
                          key={turn.id}
                          type="button"
                          className={activeTurn === turn.id ? "is-active" : undefined}
                          title={t("跳到此轮")}
                          aria-current={activeTurn === turn.id ? "true" : undefined}
                          onClick={() => {
                            pinnedToBottom.current = false;
                            setActiveTurn(turn.id);
                            const root = scroll.current;
                            const target = root?.querySelector<HTMLElement>(
                              `[data-turn="${CSS.escape(turn.id)}"]`,
                            );
                            if (root && target) {
                              const top = scrollTargetTop(
                                root.getBoundingClientRect().top,
                                root.scrollTop,
                                target.getBoundingClientRect().top,
                                12,
                              );
                              root.scrollTo({ top, behavior: "smooth" });
                            }
                          }}
                        >
                          <span className="turn-card">
                            <strong>
                              {turn.senderType === "human"
                                ? turn.senderName || t("我")
                                : selectedLabel(turn.senderName)}
                            </strong>
                            <span>{turn.text}</span>
                          </span>
                        </button>
                      ))}
                      </div>
                    </nav>
                  )}
                  <div
                    className="message-scroll"
                    ref={scroll}
                    onWheel={(e) => {
                      if (e.deltaY < 0) pinnedToBottom.current = false;
                    }}
                    onScroll={() => {
                      if (scrollRaf.current) cancelAnimationFrame(scrollRaf.current);
                      scrollRaf.current = requestAnimationFrame(() => {
                        scrollRaf.current = 0;
                        const root = scroll.current;
                        if (root) pinnedToBottom.current = isNearBottom(root);
                        syncActiveTurn();
                      });
                    }}
                  >
                  <div className="message-stream">
                    {!messages.length &&
                      !loadingMessages &&
                      (shouldShowAgentOnboarding({
                        loading: loading || loadingProject,
                        apiOnline,
                        availableCount: available.length,
                        project,
                      }) ? (
                        (() => {
                          const detected = detectedLocalAgents(device);
                          const localPreviewTags =
                            detected.labels.length > 0
                              ? detected.labels
                              : ["Claude Code", "Codex", "Gemini CLI"];
                          return (
                            <div className="agent-onboarding">
                              <BrandMark size={40} />
                              <div className="agent-onboarding-head">
                                <h2>{t("接入你的第一个智能体，开始协作")}</h2>
                                <p>
                                  {t(
                                    "选择一个本机 CLI 智能体或配置云端模型 API Key，即可在自由对话或项目中 @ 点名协作。",
                                  )}
                                </p>
                              </div>
                              <div className="onboarding-path-grid">
                                <button
                                  type="button"
                                  className={
                                    detected.count > 0
                                      ? "onboarding-path-card highlight"
                                      : "onboarding-path-card"
                                  }
                                  onClick={() => openAgentsDrawer("local")}
                                >
                                  <div className="onboarding-path-top">
                                    <span className="onboarding-path-icon">
                                      <Terminal size={16} />
                                    </span>
                                    <span
                                      className={
                                        detected.count > 0
                                          ? "onboarding-badge detected"
                                          : "onboarding-badge"
                                      }
                                    >
                                      {detected.count > 0
                                        ? t("检测到 {0} 个已安装", {
                                            "0": detected.count,
                                          })
                                        : t("支持一键安装")}
                                    </span>
                                  </div>
                                  <h3>{t("接入本机 CLI 智能体")}</h3>
                                  <p>
                                    {t(
                                      "支持 Claude Code、Codex、Gemini CLI、Cursor 等 27 款本机工具，自动检测环境并支持一键安装。",
                                    )}
                                  </p>
                                  <div className="onboarding-mini-tags">
                                    {localPreviewTags.map((label) => (
                                      <span key={label}>{label}</span>
                                    ))}
                                  </div>
                                  <span className="onboarding-path-cta">
                                    {t("接入本机智能体 →")}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  className="onboarding-path-card"
                                  onClick={() => openAgentsDrawer("cloud")}
                                >
                                  <div className="onboarding-path-top">
                                    <span className="onboarding-path-icon">
                                      <KeyRound size={16} />
                                    </span>
                                    <span className="onboarding-badge">
                                      {t("零安装即用")}
                                    </span>
                                  </div>
                                  <h3>{t("使用云端 API Key")}</h3>
                                  <p>
                                    {t(
                                      "直接填入 OpenAI、Anthropic、DeepSeek、OpenRouter 等模型 API Key，无需安装本机 CLI。",
                                    )}
                                  </p>
                                  <div className="onboarding-mini-tags">
                                    <span>OpenAI</span>
                                    <span>Anthropic</span>
                                    <span>DeepSeek</span>
                                  </div>
                                  <span className="onboarding-path-cta">
                                    {t("配置云端 API Key →")}
                                  </span>
                                </button>
                              </div>
                              <button
                                type="button"
                                className="primary-button onboarding-primary-cta"
                                onClick={() => openAgentsDrawer("local")}
                              >
                                <Plus size={15} />
                                <span>{t("添加智能体")}</span>
                              </button>
                            </div>
                          );
                        })()
                      ) : (
                        <Empty
                          icon={<BrandMark size={36} />}
                          title={
                            loading
                              ? t("正在打开工作台")
                              : project?.directory
                                ? t("从这里，开始协作。")
                                : t("想一起解决什么？")
                          }
                          description={
                            project?.directory
                              ? t("点名一个智能体，围绕当前项目展开工作。")
                              : t("直接开始对话，或绑定目录将它转为项目。")
                          }
                        >
                          <button
                            className="subtle-button"
                            onClick={() => openAgentsDrawer("local")}
                          >
                            <AtSign size={15} />
                            {" " + t("连接智能体") + " "}
                          </button>
                        </Empty>
                      ))}
                    {hasEarlier && (
                      <button
                        className="history-button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const root = scroll.current;
                            const prevHeight = root?.scrollHeight ?? 0;
                            const prevTop = root?.scrollTop ?? 0;
                            pinnedToBottom.current = false;
                            const result = await client!.loadMessageHistory(
                              session,
                              { before: messages[0]?.messageId, limit: 100 },
                            );
                            const rows = await fillTraces(
                              client!,
                              session,
                              result.events,
                              false,
                            );
                            setMessages((current) =>
                              mergeTranscript(current, rows),
                            );
                            setHasEarlier(result.has_more);
                            if (root) {
                              requestAnimationFrame(() => {
                                root.scrollTop =
                                  prevTop + (root.scrollHeight - prevHeight);
                              });
                            }
                          })
                        }
                      >
                        {" " + t("加载更早的消息") + " "}
                      </button>
                    )}
                    {turns.map((item) =>
                      item.kind === "working" ? (
                        <div key={item.id} className="thought-pending">
                          <div className="message-avatar">
                            <AgentIcon
                              type={
                                agents.find(
                                  (a) => a.agentName === item.senderName,
                                )?.agentType
                              }
                              size={20}
                            />
                          </div>
                          <ExecutionTrail
                            live
                            liveName={selectedLabel(item.senderName)}
                            traces={item.traces}
                            agents={mentionAgents}
                          />
                        </div>
                      ) : item.message.metadata?.routing_assignment ? (
                        <div key={item.message.messageId} className="assignment-event">
                          <AtSign size={13} />
                          {t("已交给 {0}", {
                            0: selectedLabel(
                              String(
                                (
                                  item.message.metadata.routing_assignment as {
                                    agent?: string;
                                  }
                                ).agent || "Agent",
                              ),
                            ),
                          })}
                          <span>{time(item.message.createdAt)}</span>
                        </div>
                      ) : (() => {
                        const own = isOwnMessage(item.message, selfEmail);
                        const speaker =
                          item.message.senderType === "human"
                            ? own
                              ? selfName
                              : item.message.senderName || t("我")
                            : selectedLabel(item.message.senderName);
                        const attachments = Array.isArray(
                          item.message.metadata?.attachments,
                        )
                          ? (item.message.metadata.attachments as {
                              fileId?: string;
                              file_id?: string;
                              filename: string;
                            }[])
                          : [];
                        const hasText = item.message.content.trim().length > 0;
                        const isHuman = item.message.senderType === "human";
                        const attachmentList =
                          attachments.length > 0 ? (
                            <div
                              className={`message-attachments${hasText ? " has-text" : ""}`}
                            >
                              {attachments.map((f, i) => {
                                const displayName =
                                  f.filename.split("/").pop() || f.filename;
                                return (
                                  <FileContextTarget
                                    key={i}
                                    target={{
                                      fileId: f.fileId || f.file_id,
                                      name: f.filename,
                                    }}
                                  >
                                    <button
                                      type="button"
                                      className="attachment"
                                      title={f.filename}
                                      onClick={() =>
                                        openArtifact({
                                          fileId: f.fileId || f.file_id,
                                          filename: f.filename,
                                        })
                                      }
                                    >
                                      <FileText size={14} />
                                      <span className="attachment-name">
                                        {displayName}
                                      </span>
                                    </button>
                                  </FileContextTarget>
                                );
                              })}
                            </div>
                          ) : null;
                        return (
                        <article
                          key={item.message.messageId}
                          data-ui-message
                          data-message-id={item.message.messageId}
                          data-message-speaker={speaker}
                          data-turn={markerIds.has(item.message.messageId) ? item.message.messageId : undefined}
                          className={`message ${
                            isHuman
                              ? own
                                ? "human own"
                                : "human peer"
                              : "agent"
                          }${highlightedMessageId === item.message.messageId ? " is-search-target" : ""}`}
                        >
                          <div className="message-avatar">
                            {isHuman ? (
                              Array.from(speaker.trim())[0]
                            ) : (
                              <AgentIcon
                                type={
                                  agents.find(
                                    (a) => a.agentName === item.message.senderName,
                                  )?.agentType
                                }
                                size={20}
                              />
                            )}
                          </div>
                          <div className="message-body">
                            <div className="message-meta">
                              <strong>{speaker}</strong>
                              <span>
                                {!isHuman &&
                                  (agents.find(
                                    (a) => a.agentName === item.message.senderName,
                                  )?.nodeId
                                    ? t("设备 ·") + " "
                                    : t("智能体 ·") + " ")}
                                {time(item.message.createdAt)}
                              </span>
                            </div>
                            <ExecutionTrail
                              traces={item.traces}
                              until={item.message.createdAt}
                              agents={mentionAgents}
                            />
                            {isHuman ? (
                              <div className="message-bubble">
                                {attachmentList}
                                {(hasText || !attachmentList) && (
                                  <Markdown
                                    content={item.message.content}
                                    agents={mentionAgents}
                                  />
                                )}
                              </div>
                            ) : (
                              <>
                                <Markdown
                                  content={item.message.content}
                                  agents={mentionAgents}
                                />
                                {attachmentList}
                              </>
                            )}
                            {(item.message.messageType || "chat") === "chat" && !item.message.metadata?.recalled && <ChatMessageActions
                              message={item.message}
                              onQuote={() =>
                                composerRef.current?.appendQuote(
                                  item.message.content,
                                  {
                                    speaker,
                                    messageId: item.message.messageId,
                                  },
                                )
                              }
                              onRegenerate={!isHuman && originalRequest(messages, item.message, selfEmail) ? () => requestAgain(item.message) : undefined}
                            />}
                            <MessageAssignment
                              key={`${projectKey(project!)}/${item.message.messageId}`}
                              message={item.message}
                              agents={agents}
                              client={client!}
                              senderEmail={
                                project?.memberEmail || "local@localhost"
                              }
                              participants={activeSession?.participants || []}
                            />
                          </div>
                        </article>
                        );
                      })(),
                    )}
                    {waiting.map(({ agent, message, stopState }) => <div key={`${message.messageId}/${agent}`} className="agent-waiting">
                      <ThinkingLoader
                        phases={[
                          stopState === "requested"
                            ? t("已向{0}发送停止请求，等待确认…", { 0: selectedLabel(agent) })
                            : stopState === "failed"
                              ? t("{0}停止失败，可能仍在运行", { 0: selectedLabel(agent) })
                              : t("已发送，等待{0}的执行状态", { 0: selectedLabel(agent) }),
                        ]}
                        phase={0}
                        size="sm"
                      />
                      <button
                        type="button"
                        className="wait-cancel"
                        disabled={busy || stopState === "requested"}
                        aria-label={t("停止 {0} 在本会话的执行", { 0: selectedLabel(agent) })}
                        onClick={() => void stopExecution(agent, message.messageId)}
                      >
                        {stopState === "failed" ? t("重试停止") : t("停止本会话执行")}
                      </button>
                      <button
                        type="button"
                        className="wait-cancel"
                        disabled={busy}
                        aria-label={t("隐藏等待 {0}", { 0: selectedLabel(agent) })}
                        onClick={() => void hideWait(agent, message.messageId)}
                      >
                        {t("隐藏")}
                      </button>
                    </div>)}
                    {sending && <div className="agent-waiting"><ThinkingLoader phases={[t("正在发送消息…")]} phase={0} size="sm" /></div>}
                    {collab.activePlan && collab.api && (
                      <div className="collab-stream-stack">
                        <PlanApprovalCard
                          detail={collab.activePlan}
                          agents={available}
                          busy={collab.collabBusy}
                          onSaveDraft={async (patch) => {
                            await collab.runAction(() =>
                              collab.api!.updatePlan(collab.activePlan!.plan.id, patch),
                            );
                          }}
                          onApprove={async (opts) => {
                            const res = await collab.runAction(() =>
                              collab.api!.approvePlan(collab.activePlan!.plan.id, opts),
                            );
                            if (res) setNotice(t("计划已确认并开始执行"));
                          }}
                          onCancel={() => {
                            void collab.runAction(async () => {
                              await collab.api!.cancelPlan(collab.activePlan!.plan.id);
                              setNotice(t("已取消协作计划"));
                            });
                          }}
                          onOpenTruth={() => openWorkbenchTab("truth")}
                        />
                        <CollabProgressStrip
                          detail={collab.activePlan}
                          agentLabel={selectedLabel}
                          busy={collab.collabBusy}
                          onOpenReview={(wiId) => openWorkbenchTab("review", wiId)}
                          onRetry={(wiId) => {
                            void collab.runAction(() => collab.api!.retryWorkItem(wiId));
                          }}
                        />
                        {collab.activePlan.open_escalations.map((esc) => (
                          <EscalationCard
                            key={esc.id}
                            escalation={esc}
                            agents={available}
                            busy={collab.collabBusy}
                            onResolve={async (escId, input) => {
                              const res = await collab.runAction(() =>
                                collab.api!.resolveEscalation(escId, input),
                              );
                              if (res) setNotice(t("已提交裁决，任务恢复推进"));
                            }}
                          />
                        ))}
                        <AcceptanceCard
                          detail={collab.activePlan}
                          busy={collab.collabBusy}
                          onOpenReview={(wiId) => openWorkbenchTab("review", wiId)}
                          onAccept={async (input) => {
                            const res = await collab.runAction(() =>
                              collab.api!.acceptPlan(collab.activePlan!.plan.id, input),
                            );
                            if (res) setNotice(t("已完成验收并沉淀项目真相"));
                          }}
                          onRequestRevision={async (input) => {
                            const res = await collab.runAction(() =>
                              collab.api!.requestRevision(collab.activePlan!.plan.id, input),
                            );
                            if (res) setNotice(t("已发起定向修订"));
                          }}
                        />
                      </div>
                    )}
                    <div ref={end} />
                  </div>
                  </div>
                  <SelectionPopover
                    containerRef={scroll}
                    onAddToChat={(quote) =>
                      composerRef.current?.appendQuote(quote.text, quote)
                    }
                    onAskAgent={(quote) =>
                      composerRef.current?.askWithQuote(quote.text, quote)
                    }
                    onCopy={() => setNotice(t("已复制选中内容"))}
                  />
                </div>
                {planLaunchOpen && collab.api && (
                  <PlanLaunchBar
                    agents={available}
                    busy={collab.collabBusy}
                    onClose={() => setPlanLaunchOpen(false)}
                    onLaunch={async (input) => {
                      let targetChannel = session;
                      if (!targetChannel && client) {
                        const created = await client.createChannel({
                          title: input.title,
                          participants: available.map((a) => a.agentName),
                          creatorId: project?.memberEmail || "local@localhost",
                        });
                        targetChannel = created.sessionId;
                        setSession(targetChannel);
                        const discovery = await client.discover();
                        const rows = discovery.channels.filter(
                          (c) =>
                            c.status !== "archived" && c.status !== "deleted",
                        );
                        setSessions(rows);
                        if (project) {
                          setSessionsByProject((current) => ({
                            ...current,
                            [projectKey(project)]: rows,
                          }));
                        }
                      }
                      if (!targetChannel) return;
                      const res = await collab.runAction(() =>
                        collab.api!.createPlan({
                          channel: targetChannel,
                          ...input,
                        }),
                      );
                      if (res) setNotice(t("已创建协作计划草案"));
                    }}
                  />
                )}
                <Composer
                  ref={composerRef}
                  resetKey={activeSlug}
                  project={project}
                  device={device}
                  client={client}
                  session={session}
                  available={available}
                  mentionAgents={mentionAgents}
                  showNoAgentGuard={shouldShowComposerAgentGuard({
                    loading: loading || loadingProject,
                    apiOnline,
                    availableCount: available.length,
                    project,
                  })}
                  busy={busy}
                  apiOnline={apiOnline}
                  run={run}
                  onSend={send}
                  onOpenAgents={() => openAgentsDrawer("local")}
                  onPreview={setPreviewSafe}
                  onStartPlan={
                    project?.directory
                      ? () => setPlanLaunchOpen((open) => !open)
                      : undefined
                  }
                  canStartPlan={
                    !!project?.directory &&
                    !!collab.api &&
                    (!collab.activePlan ||
                      collab.activePlan.plan.status === "accepted" ||
                      collab.activePlan.plan.status === "cancelled")
                  }
                />
              </>
            ) : (
              client &&
              project && (
                <WorkspaceView
                  key={`${projectKey(project)}:${view}:${resourceRevision}`}
                  view={view}
                  project={project}
                  client={client}
                  busy={busy}
                  run={run}
                  preview={setPreviewSafe}
                  notice={setNotice}
                  onRoutine={() => setOverlay("routine")}
                  onReference={(name) => {
                    pendingReference.current = name;
                    setView("chat");
                  }}
                />
              )
            )}
          </div>
          {(artifactsOpen || preview) && (
            <div className="artifact-pane">
              <PanelResizeHandle side="left" label={t("调整产物栏宽度")} value={panels.artifacts} min={panels.artifactsMin} max={panels.artifactsMax} onChange={artifacts => setPreferredPanels(current => ({ ...current, artifacts }))} onReset={() => setPreferredPanels(current => ({ ...current, artifacts: DEFAULT_PANELS.artifacts }))} />
            <ArtifactPanel
              artifacts={artifacts}
              preview={preview}
              project={project}
              messages={messages}
              session={session}
              collab={
                project?.directory
                  ? {
                      api: collab.api,
                      activeTab: workbenchTab,
                      tabRevision: workbenchTabRev,
                      truthVersion: collab.truthVersion,
                      truthEntries: collab.truthEntries,
                      activePlan: collab.activePlan,
                      selectedWorkItemId,
                      onSelectWorkItem: setSelectedWorkItemId,
                      busy: collab.collabBusy,
                      onCreateTruth: async (input) => {
                        if (!collab.api) return;
                        await collab.runAction(() => collab.api!.createTruth(input));
                      },
                      onUpdateTruth: async (entryId, input) => {
                        if (!collab.api) return;
                        await collab.runAction(() =>
                          collab.api!.updateTruth(entryId, input),
                        );
                      },
                      onArchiveTruth: async (entryId) => {
                        if (!collab.api) return;
                        await collab.runAction(() => collab.api!.archiveTruth(entryId));
                      },
                    }
                  : undefined
              }
              activeTab={inspectorTab}
              onTabChange={setInspectorTab}
              members={teamMembers}
              agents={available}
              selfEmail={selfEmail}
              selfName={selfName}
              onMentionAgent={mentionAgentFromRoster}
              onOpenAgents={() => setOverlay("agents")}
              onInvite={() => setOverlay("settings")}
              onOpen={openArtifact}
              onPreview={setPreviewSafe}
              onDismissPreview={() => {
                setArtifactsOpen(true);
                setPreviewSafe(null);
                ++documentRequest.current;
              }}
              onClose={() => {
                setArtifactsOpen(false);
                setPreviewSafe(null);
                ++documentRequest.current;
              }}
            />
            </div>
          )}
        </div>
      </main>
      </div>
      {overlay === "search" && (
        <ChatSearchModal
          projects={projects}
          sessionsByProject={sessionsByProject}
          activeProject={project}
          activeSessions={sessions}
          apiOnline={apiOnline}
          onSelectSession={(targetProject, channelId) => {
            close();
            openSessionInProject(targetProject, channelId);
          }}
          onSelectMessage={(targetProject, channelId, messageId) => {
            close();
            openMessageInProject(targetProject, channelId, messageId);
          }}
          onClose={close}
        />
      )}
      {(overlay === "project" || overlay === "convert") && (
        <ProjectModal
          convert={overlay === "convert"}
          project={project}
          device={device}
          busy={busy}
          run={run}
          onClose={close}
          onSaved={async (p, enabled) => {
            await refreshProjects();
            selectProject(projectKey(p));
            setOverlay(null);
            if (nativeAvailable() && !p.endpoint) {
              await native("connector", {
                action: "rebind",
                payload: { project: p },
              });
              if (enabled.length)
                await native("connector", {
                  action: "enable",
                  payload: { project: p, types: enabled },
                });
            }
            setOverlay(null);
            setNotice(t("项目已就绪，会话与消息已保留"));
          }}
        />
      )}
      {overlay === "agents" && (
        <AgentsDrawer
          project={project}
          client={client}
          initialTab={agentsDrawerTab}
          busy={busy}
          run={run}
          onClose={close}
          onPair={() => setOverlay("pair")}
          onSaved={async (saved) => {
            const directoryChanged = saved.directory !== project?.directory;
            await refreshProjects();
            if (nativeAvailable() && !saved.endpoint && directoryChanged)
              await native("connector", {
                action: "rebind",
                payload: { project: saved },
              });
            setNotice(t("项目配置已保存"));
          }}
          onConvert={() => setOverlay("convert")}
          onRefresh={async () => {
            setDevice(
              await native<DeviceStatus>("connector", {
                action: "status",
                payload: { slug: project?.slug },
              }),
            );
            if (client) setAgents(await client.listAgents());
          }}
        />
      )}
      {overlay === "settings" && (
        <SettingsModal
          project={project}
          client={client}
          apiOnline={apiOnline}
          device={device}
          runtime={runtime}
          appearance={appearance}
          setAppearance={setAppearance}
          displayName={displayName}
          setDisplayName={(value) => {
            const next = value.slice(0, 32);
            setDisplayName(next);
            remember("oa:minimal:display-name", next.trim());
          }}
          busy={busy}
          run={run}
          onClose={close}
          onJoin={() => setOverlay("join")}
          notice={setNotice}
          onConnector={async (enabled) => {
            await native("connector", {
              action: enabled ? "start" : "stop",
              payload: {},
            });
            setDevice(
              await native<DeviceStatus>("connector", {
                action: "status",
                payload: {},
              }),
            );
          }}
        />
      )}
      {overlay === "pair" && (
        <PairModal client={client} busy={busy} run={run} onClose={close} />
      )}
      {overlay === "routine" && client && (
        <RoutineModal
          client={client}
          agents={agents}
          session={session}
          busy={busy}
          run={run}
          onClose={close}
          onSaved={() => {
            close();
            setView("routines");
            setResourceRevision((n) => n + 1);
            setNotice(t("定时任务已创建"));
          }}
        />
      )}
      {overlay === "join" && (
        <JoinModal
          initialUrl={joinUrl}
          busy={busy}
          run={run}
          onClose={close}
          onJoined={async (p) => {
            const saved = readPreference<Project[]>(
              "oa:minimal:remote-projects",
              [],
            ).filter(
              (row) => row.slug !== p.slug || row.endpoint !== p.endpoint,
            );
            remember("oa:minimal:remote-projects", [...saved, p]);
            await refreshProjects();
            selectProject(projectKey(p));
            close();
            setNotice(t("已加入项目会话；未授权设备执行"));
          }}
        />
      )}
      {completionAlert && (
        <div className="completion-toast" role="status">
          <span className="completion-toast-dot" aria-hidden="true" />
          <div className="completion-toast-copy">
            <strong>{completionAlert.title}</strong>
            <span>{t("已有新回复")}</span>
          </div>
          <button
            type="button"
            className="completion-toast-action"
            onClick={() => {
              const target = projects.find(
                (p) => projectKey(p) === completionAlert.projectKey,
              );
              if (target) {
                openSessionInProject(target, completionAlert.channel);
              }
              setCompletionAlert(null);
            }}
          >
            {t("查看")}
          </button>
          <IconButton
            title={t("关闭")}
            onClick={() => setCompletionAlert(null)}
          >
            <X size={13} />
          </IconButton>
        </div>
      )}
      {notice && (
        <div className="toast" role="status">
          <Check size={16} />
          {t(notice)}
        </div>
      )}
    </div>
    </MarkdownLinkContext.Provider>
    </FileMenuProvider>
  );
}
