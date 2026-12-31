import type { NetworkChannel } from "../lib/types";
import type { Project } from "./api";
import { channelName, projectKey } from "./helpers";
import { formatRelativeAge, sessionTimestampMs } from "./sidebar-tree";

export type SearchScope = "all" | "current" | "conversations";

export interface SessionSearchHit {
  kind: "session";
  key: string;
  project: Project;
  channel: NetworkChannel;
  channelId: string;
  title: string;
  projectName: string;
  isFreeConversation: boolean;
  timestampMs: number;
  age: string;
}

export interface LocalSearchMessageRow {
  projectSlug: string;
  projectName: string;
  projectDirectory: string;
  channel: string;
  channelTitle: string;
  messageId: string;
  senderName: string;
  senderType: string;
  content: string;
  timestamp: number;
}

export interface MessageSearchHit {
  kind: "message";
  key: string;
  project: Project;
  channelId: string;
  channelTitle: string;
  projectName: string;
  isFreeConversation: boolean;
  messageId: string;
  senderName: string;
  senderType: string;
  content: string;
  snippet: string;
  timestampMs: number;
  age: string;
}

export type ChatSearchHit = SessionSearchHit | MessageSearchHit;

export interface HighlightSegment {
  text: string;
  match: boolean;
}

export function isFreeConversationProject(project: Project): boolean {
  return !project.directory && !project.endpoint;
}

export function projectMatchesScope(
  project: Project,
  scope: SearchScope,
  activeProjectKey: string,
): boolean {
  if (scope === "current") {
    return projectKey(project) === activeProjectKey;
  }
  if (scope === "conversations") {
    return isFreeConversationProject(project);
  }
  return true;
}

export function filterSessionsForSearch(params: {
  projects: Project[];
  sessionsByProject: Record<string, NetworkChannel[]>;
  activeProjectKey: string;
  activeSessions?: NetworkChannel[];
  query: string;
  scope: SearchScope;
  fallbackTitle: string;
  freeConversationLabel: string;
  recentLimit?: number;
  matchLimit?: number;
  now?: number;
}): SessionSearchHit[] {
  const {
    projects,
    sessionsByProject,
    activeProjectKey,
    activeSessions,
    query,
    scope,
    fallbackTitle,
    freeConversationLabel,
    recentLimit = 8,
    matchLimit = 20,
    now = Date.now(),
  } = params;
  const trimmed = query.trim().toLowerCase();
  const hits: SessionSearchHit[] = [];

  for (const project of projects) {
    if (!projectMatchesScope(project, scope, activeProjectKey)) continue;
    const pKey = projectKey(project);
    const rows =
      pKey === activeProjectKey && activeSessions?.length
        ? activeSessions
        : sessionsByProject[pKey] || [];
    const free = isFreeConversationProject(project);
    const projectLabel = free ? freeConversationLabel : project.name;
    for (const ch of rows) {
      if (ch.status === "archived" || ch.status === "deleted") continue;
      const chId = channelName(ch);
      const title = (ch.title || "").trim() || fallbackTitle;
      if (trimmed) {
        const hay = `${title}\n${projectLabel}\n${chId}`.toLowerCase();
        if (!hay.includes(trimmed)) continue;
      }
      const ts = sessionTimestampMs(ch);
      hits.push({
        kind: "session",
        key: `session:${pKey}:${chId}`,
        project,
        channel: ch,
        channelId: chId,
        title,
        projectName: projectLabel,
        isFreeConversation: free,
        timestampMs: ts,
        age: formatRelativeAge(ch, now),
      });
    }
  }

  hits.sort((a, b) => {
    if (trimmed) {
      const aTitleMatch = a.title.toLowerCase().includes(trimmed) ? 1 : 0;
      const bTitleMatch = b.title.toLowerCase().includes(trimmed) ? 1 : 0;
      if (aTitleMatch !== bTitleMatch) return bTitleMatch - aTitleMatch;
    }
    return b.timestampMs - a.timestampMs || a.title.localeCompare(b.title);
  });

  return hits.slice(0, trimmed ? matchLimit : recentLimit);
}

export function buildSnippet(
  content: string,
  query: string,
  maxLen = 110,
): string {
  const flat = content.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  if (flat.length <= maxLen) return flat;

  const q = query.trim().toLowerCase();
  const idx = q ? flat.toLowerCase().indexOf(q) : -1;
  if (idx < 0) {
    return `${flat.slice(0, maxLen - 1).trimEnd()}…`;
  }

  const leadingContext = Math.max(18, Math.floor((maxLen - q.length) * 0.35));
  let start = Math.max(0, idx - leadingContext);
  let end = Math.min(flat.length, start + maxLen);
  if (end - start < maxLen && start > 0) {
    start = Math.max(0, end - maxLen);
  }
  const prefix = start > 0 ? "…" : "";
  const suffix = end < flat.length ? "…" : "";
  return `${prefix}${flat.slice(start, end).trim()}${suffix}`;
}

export function splitHighlightSegments(
  text: string,
  query: string,
): HighlightSegment[] {
  const q = query.trim();
  if (!q || !text) return [{ text, match: false }];
  const lowerText = text.toLowerCase();
  const lowerQuery = q.toLowerCase();
  const segments: HighlightSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const found = lowerText.indexOf(lowerQuery, cursor);
    if (found < 0) {
      segments.push({ text: text.slice(cursor), match: false });
      break;
    }
    if (found > cursor) {
      segments.push({ text: text.slice(cursor, found), match: false });
    }
    segments.push({
      text: text.slice(found, found + q.length),
      match: true,
    });
    cursor = found + q.length;
  }

  return segments.length ? segments : [{ text, match: false }];
}

export function normalizeTimestampMs(value: number | string | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) {
      return n < 1_000_000_000_000 ? n * 1000 : n;
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

export function mergeMessageSearchHits(
  hits: MessageSearchHit[],
  limit = 30,
): MessageSearchHit[] {
  const seen = new Set<string>();
  const unique: MessageSearchHit[] = [];
  for (const hit of hits) {
    if (seen.has(hit.key)) continue;
    seen.add(hit.key);
    unique.push(hit);
  }
  unique.sort((a, b) => b.timestampMs - a.timestampMs);
  return unique.slice(0, limit);
}
