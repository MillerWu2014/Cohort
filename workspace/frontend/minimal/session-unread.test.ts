import { describe, expect, it } from "vitest";
import type { NetworkChannel } from "../lib/types";
import {
  isChannelUnread,
  markSessionReadInMap,
  previewNotificationText,
  readMarkersForProject,
  reconcileProjectUnread,
  sessionUnreadKey,
} from "./session-unread";

const BASE_MS = 1_770_000_000_000;

function makeChannel(
  id: string,
  overrides: Partial<NetworkChannel> = {},
): NetworkChannel {
  return {
    address: `channel/${id}`,
    title: id,
    master: null,
    participants: [],
    created_at: BASE_MS + 1000,
    last_event_at: BASE_MS + 1000,
    status: "active",
    starred: false,
    ...overrides,
  };
}

describe("session-unread", () => {
  it("seeds unseen historical sessions as read without false unread indicators", () => {
    const res = reconcileProjectUnread({
      projectKey: "p1",
      channels: [makeChannel("s1", { last_event_at: BASE_MS + 5000 })],
      markers: {},
      notifiedAt: {},
      activeKey: null,
      windowFocused: true,
      now: BASE_MS + 9000,
    });
    expect(res.markersChanged).toBe(true);
    expect(res.nextMarkers[sessionUnreadKey("p1", "s1")]).toBe(BASE_MS + 5000);
    expect(res.unreadMap).toEqual({});
    expect(res.newlyCompleted).toEqual([]);
  });

  it("marks background session unread and emits completion once when new event arrives", () => {
    const key = sessionUnreadKey("p1", "s1");
    const markers = { [key]: BASE_MS + 5000 };
    const first = reconcileProjectUnread({
      projectKey: "p1",
      channels: [
        makeChannel("s1", {
          title: "侧边栏重设计",
          last_event_at: BASE_MS + 8000,
        }),
      ],
      markers,
      notifiedAt: {},
      activeKey: sessionUnreadKey("p1", "s2"),
      windowFocused: true,
      now: BASE_MS + 8100,
    });
    expect(first.unreadMap[key]).toBe(BASE_MS + 8000);
    expect(first.newlyCompleted).toEqual([
      {
        key,
        projectKey: "p1",
        channel: "s1",
        title: "侧边栏重设计",
        eventAt: BASE_MS + 8000,
      },
    ]);

    // Subsequent poll for the same event does not re-notify
    const second = reconcileProjectUnread({
      projectKey: "p1",
      channels: [
        makeChannel("s1", {
          title: "侧边栏重设计",
          last_event_at: BASE_MS + 8000,
        }),
      ],
      markers,
      notifiedAt: { [key]: BASE_MS + 8000 },
      activeKey: sessionUnreadKey("p1", "s2"),
      windowFocused: true,
      now: BASE_MS + 9000,
    });
    expect(second.unreadMap[key]).toBe(BASE_MS + 8000);
    expect(second.newlyCompleted).toEqual([]);
  });

  it("keeps the currently viewed focused session read and bumps its marker", () => {
    const key = sessionUnreadKey("p1", "s1");
    const res = reconcileProjectUnread({
      projectKey: "p1",
      channels: [makeChannel("s1", { last_event_at: BASE_MS + 9000 })],
      markers: { [key]: BASE_MS + 5000 },
      notifiedAt: {},
      activeKey: key,
      windowFocused: true,
    });
    expect(res.unreadMap).toEqual({});
    expect(res.newlyCompleted).toEqual([]);
    expect(res.nextMarkers[key]).toBe(BASE_MS + 9000);
  });

  it("marks active session unread when window is not focused", () => {
    const key = sessionUnreadKey("p1", "s1");
    const res = reconcileProjectUnread({
      projectKey: "p1",
      channels: [
        makeChannel("s1", { title: "后台任务", last_event_at: BASE_MS + 9000 }),
      ],
      markers: { [key]: BASE_MS + 5000 },
      notifiedAt: {},
      activeKey: key,
      windowFocused: false,
    });
    expect(res.unreadMap[key]).toBe(BASE_MS + 9000);
    expect(res.newlyCompleted).toHaveLength(1);
  });

  it("advances read markers monotonically and extracts per-project markers", () => {
    let map = markSessionReadInMap({}, "p1:s1", BASE_MS + 5000);
    expect(markSessionReadInMap(map, "p1:s1", BASE_MS + 3000)).toBe(map);
    map = markSessionReadInMap(map, "p1:s2", BASE_MS + 7000);
    map = markSessionReadInMap(map, "p2:s3", BASE_MS + 9000);
    expect(readMarkersForProject(map, "p1")).toEqual({
      s1: BASE_MS + 5000,
      s2: BASE_MS + 7000,
    });
    expect(
      isChannelUnread(makeChannel("s1", { unread_count: 2 }), BASE_MS + 5000),
    ).toBe(true);
    expect(
      isChannelUnread(
        makeChannel("s1", { last_event_at: BASE_MS + 5000, unread_count: 0 }),
        BASE_MS + 5000,
      ),
    ).toBe(false);
  });

  it("formats markdown replies into clean notification previews", () => {
    expect(
      previewNotificationText("## 完成\n已更新 [styles.css](file:///a) 并通过 `vitest` 测试"),
    ).toBe("完成 已更新 styles.css 并通过 vitest 测试");
  });
});
