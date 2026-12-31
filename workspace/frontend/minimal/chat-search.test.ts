import { describe, expect, it } from "vitest";
import type { NetworkChannel } from "../lib/types";
import type { Project } from "./api";
import {
  buildSnippet,
  filterSessionsForSearch,
  mergeMessageSearchHits,
  splitHighlightSegments,
  type MessageSearchHit,
} from "./chat-search";

function makeChannel(
  id: string,
  overrides: Partial<NetworkChannel> = {},
): NetworkChannel {
  return {
    address: `channel/${id}`,
    title: id,
    master: null,
    participants: [],
    created_at: null,
    last_event_at: null,
    status: "active",
    starred: false,
    ...overrides,
  };
}

describe("chat-search helpers", () => {
  const boundA: Project = {
    slug: "cohort",
    name: "Cohort",
    token: "t1",
    directory: "/tmp/cohort",
  };
  const boundB: Project = {
    slug: "docs",
    name: "Docs",
    token: "t2",
    directory: "/tmp/docs",
  };
  const freeChat: Project = {
    slug: "project",
    name: "Project",
    token: "t0",
    directory: "",
  };

  it("filters sessions across scopes and returns recent sessions when query is empty", () => {
    const now = Date.UTC(2026, 11, 31, 12, 0, 0);
    const sessionsByProject: Record<string, NetworkChannel[]> = {
      cohort: [
        makeChannel("s1", { title: "Logo 扁平化改造", last_event_at: now - 60_000 }),
        makeChannel("s2", { title: "已归档会话", status: "archived", last_event_at: now - 10_000 }),
      ],
      docs: [
        makeChannel("s3", { title: "Release checklist", last_event_at: now - 120_000 }),
      ],
      project: [
        makeChannel("s4", { title: "随手记 Logo 配色", last_event_at: now - 30_000 }),
      ],
    };

    const recent = filterSessionsForSearch({
      projects: [boundA, boundB, freeChat],
      sessionsByProject,
      activeProjectKey: "cohort",
      query: "",
      scope: "all",
      fallbackTitle: "未命名会话",
      freeConversationLabel: "自由对话",
      now,
    });
    expect(recent.map((h) => h.channelId)).toEqual(["s4", "s1", "s3"]);
    expect(recent[0].projectName).toBe("自由对话");

    const logoHits = filterSessionsForSearch({
      projects: [boundA, boundB, freeChat],
      sessionsByProject,
      activeProjectKey: "cohort",
      query: "logo",
      scope: "all",
      fallbackTitle: "未命名会话",
      freeConversationLabel: "自由对话",
      now,
    });
    expect(logoHits.map((h) => h.channelId)).toEqual(["s4", "s1"]);

    const currentOnly = filterSessionsForSearch({
      projects: [boundA, boundB, freeChat],
      sessionsByProject,
      activeProjectKey: "cohort",
      query: "logo",
      scope: "current",
      fallbackTitle: "未命名会话",
      freeConversationLabel: "自由对话",
      now,
    });
    expect(currentOnly.map((h) => h.channelId)).toEqual(["s1"]);

    const convOnly = filterSessionsForSearch({
      projects: [boundA, boundB, freeChat],
      sessionsByProject,
      activeProjectKey: "cohort",
      query: "logo",
      scope: "conversations",
      fallbackTitle: "未命名会话",
      freeConversationLabel: "自由对话",
      now,
    });
    expect(convOnly.map((h) => h.channelId)).toEqual(["s4"]);
  });

  it("builds centered readable snippets around matches and splits highlight segments", () => {
    const longText =
      "这是一段很长的前置说明文本，用来验证搜索摘要会在命中的关键词附近进行居中裁剪，避免只显示消息最前面无关的段落。" +
      "这里提到了核心关键词 CohortOverlayTitlebar 的具体实现方案，以及后续的跨平台验证步骤和收尾说明。";
    const snippet = buildSnippet(longText, "CohortOverlayTitlebar", 60);
    expect(snippet).toContain("CohortOverlayTitlebar");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);

    const segments = splitHighlightSegments("Hello Cohort and cohort!", "cohort");
    expect(segments).toEqual([
      { text: "Hello ", match: false },
      { text: "Cohort", match: true },
      { text: " and ", match: false },
      { text: "cohort", match: true },
      { text: "!", match: false },
    ]);
  });

  it("deduplicates and sorts merged message hits newest-first", () => {
    const base: MessageSearchHit = {
      kind: "message",
      key: "msg:cohort:m1",
      project: boundA,
      channelId: "s1",
      channelTitle: "T1",
      projectName: "Cohort",
      isFreeConversation: false,
      messageId: "m1",
      senderName: "Miller",
      senderType: "human",
      content: "hello",
      snippet: "hello",
      timestampMs: 1000,
      age: "1m",
    };
    const merged = mergeMessageSearchHits([
      base,
      { ...base },
      { ...base, key: "msg:cohort:m2", messageId: "m2", timestampMs: 2000 },
    ]);
    expect(merged.map((m) => m.messageId)).toEqual(["m2", "m1"]);
  });
});
