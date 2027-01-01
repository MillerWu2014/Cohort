import type { NetworkChannel } from "../lib/types";
import { readPreference, remember } from "./helpers";
import { sessionTimestampMs } from "./sidebar-tree";

export const READ_MARKERS_KEY = "oa:minimal:read-markers";
const MAX_STORED_MARKERS = 300;

export type ReadMarkers = Record<string, number>;

export interface UnreadCompletion {
  key: string;
  projectKey: string;
  channel: string;
  title: string;
  eventAt: number;
}

export function sessionUnreadKey(projectKey: string, channel: string): string {
  return `${projectKey}:${channel}`;
}

export function channelIdFromAddress(address: string): string {
  return address.replace(/^channel\//, "");
}

export function readStoredReadMarkers(): ReadMarkers {
  const raw = readPreference<unknown>(READ_MARKERS_KEY, {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: ReadMarkers = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      result[key] = Math.round(value);
    }
  }
  return result;
}

export function saveReadMarkers(markers: ReadMarkers): void {
  const entries = Object.entries(markers)
    .filter(([, ts]) => Number.isFinite(ts) && ts > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_STORED_MARKERS);
  remember(READ_MARKERS_KEY, Object.fromEntries(entries));
}

export function markSessionReadInMap(
  markers: ReadMarkers,
  key: string,
  atMs: number,
): ReadMarkers {
  const safeAt = Math.max(1, Math.round(atMs));
  const prev = markers[key] || 0;
  if (safeAt <= prev) return markers;
  return { ...markers, [key]: safeAt };
}

export function readMarkersForProject(
  markers: ReadMarkers,
  projectKey: string,
): Record<string, number> {
  const prefix = `${projectKey}:`;
  const result: Record<string, number> = {};
  for (const [key, ts] of Object.entries(markers)) {
    if (key.startsWith(prefix) && ts > 0) {
      result[key.slice(prefix.length)] = ts;
    }
  }
  return result;
}

export function isChannelUnread(
  channel: Pick<NetworkChannel, "last_event_at" | "created_at" | "unread_count">,
  readAtMs: number | undefined,
): boolean {
  if (readAtMs === undefined) return false;
  if (typeof channel.unread_count === "number" && channel.unread_count > 0) {
    return true;
  }
  const latest = sessionTimestampMs(channel);
  return latest > readAtMs;
}

export function reconcileProjectUnread(params: {
  projectKey: string;
  channels: NetworkChannel[];
  markers: ReadMarkers;
  notifiedAt: Record<string, number>;
  activeKey: string | null;
  windowFocused: boolean;
  now?: number;
  fallbackTitle?: string;
}): {
  nextMarkers: ReadMarkers;
  markersChanged: boolean;
  unreadMap: Record<string, number>;
  newlyCompleted: UnreadCompletion[];
} {
  const {
    projectKey,
    channels,
    markers,
    notifiedAt,
    activeKey,
    windowFocused,
    now = Date.now(),
    fallbackTitle = "新会话",
  } = params;

  let nextMarkers = markers;
  let markersChanged = false;
  const unreadMap: Record<string, number> = {};
  const newlyCompleted: UnreadCompletion[] = [];

  for (const ch of channels) {
    const chId = channelIdFromAddress(ch.address);
    const key = sessionUnreadKey(projectKey, chId);
    const latest = sessionTimestampMs(ch);
    const prevMarker = nextMarkers[key];

    // Seed newly seen historical sessions as already read so old threads do not light up.
    if (prevMarker === undefined) {
      nextMarkers = { ...nextMarkers, [key]: latest || now };
      markersChanged = true;
      continue;
    }

    if (key === activeKey && windowFocused) {
      if (latest > prevMarker) {
        nextMarkers = { ...nextMarkers, [key]: latest };
        markersChanged = true;
      }
      continue;
    }

    if (isChannelUnread(ch, prevMarker)) {
      const eventAt = latest || now;
      unreadMap[key] = eventAt;
      const lastNotified = notifiedAt[key] || 0;
      if (eventAt > lastNotified && eventAt > prevMarker) {
        newlyCompleted.push({
          key,
          projectKey,
          channel: chId,
          title: (ch.title || "").trim() || fallbackTitle,
          eventAt,
        });
      }
    }
  }

  return { nextMarkers, markersChanged, unreadMap, newlyCompleted };
}

export function previewNotificationText(text: string, maxChars = 72): string {
  const cleaned = (text || "")
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#>*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trimEnd()}…`;
}
