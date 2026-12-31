import { describe, expect, it } from "vitest";
import type { WorkspaceMessage } from "../lib/types";
import { SessionTranscriptCache } from "./session-cache";

function makeMessage(id: string, sessionId: string): WorkspaceMessage {
  return {
    messageId: id,
    sessionId,
    senderType: "human",
    senderName: "Miller",
    content: `msg ${id}`,
    createdAt: "2026-12-31T00:00:00.000Z",
    messageType: "chat",
    mentions: [],
    targetAgents: [],
    metadata: {},
  };
}

describe("SessionTranscriptCache", () => {
  it("stores, refreshes LRU order, and evicts oldest entries", () => {
    const cache = new SessionTranscriptCache(2);
    cache.set("p1", "c1", { messages: [makeMessage("m1", "c1")], hasEarlier: false });
    cache.set("p1", "c2", { messages: [makeMessage("m2", "c2")], hasEarlier: true });
    // Access c1 so c2 becomes least recently used.
    expect(cache.get("p1", "c1")?.messages[0].messageId).toBe("m1");
    cache.set("p2", "c3", { messages: [makeMessage("m3", "c3")], hasEarlier: false });

    expect(cache.get("p1", "c2")).toBeUndefined();
    expect(cache.get("p1", "c1")?.messages[0].messageId).toBe("m1");
    expect(cache.get("p2", "c3")?.messages[0].messageId).toBe("m3");
  });

  it("supports deleting one session or clearing a whole project", () => {
    const cache = new SessionTranscriptCache(5);
    cache.set("p1", "c1", { messages: [makeMessage("m1", "c1")], hasEarlier: false });
    cache.set("p1", "c2", { messages: [makeMessage("m2", "c2")], hasEarlier: false });
    cache.set("p2", "c1", { messages: [makeMessage("m3", "c1")], hasEarlier: false });

    cache.delete("p1", "c1");
    expect(cache.get("p1", "c1")).toBeUndefined();
    expect(cache.get("p1", "c2")).toBeDefined();

    cache.clearProject("p1");
    expect(cache.get("p1", "c2")).toBeUndefined();
    expect(cache.get("p2", "c1")).toBeDefined();
  });
});
