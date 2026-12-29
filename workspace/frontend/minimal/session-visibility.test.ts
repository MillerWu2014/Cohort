import { describe, expect, it } from "vitest";
import type { NetworkChannel } from "../lib/types";
import type { Project } from "./api";
import {
  canManageSessionVisibility,
  isProjectShareable,
  nextSessionVisibility,
  normalizeSessionVisibility,
} from "./session-visibility";

function makeProject(partial: Partial<Project> = {}): Project {
  return {
    slug: "proj-1",
    name: "AgentTeams",
    token: "tok",
    directory: "/tmp/proj",
    ...partial,
  };
}

function makeChannel(partial: Partial<NetworkChannel> = {}): NetworkChannel {
  return {
    address: "channel/session-1",
    title: "新会话",
    master: null,
    participants: [],
    created_at: 1,
    last_event_at: 1,
    status: "active",
    starred: false,
    visibility: "private",
    owner_email: "local@localhost",
    ...partial,
  };
}

describe("session visibility helpers", () => {
  it("normalizes and toggles visibility values", () => {
    expect(normalizeSessionVisibility("private")).toBe("private");
    expect(normalizeSessionVisibility("public")).toBe("public");
    expect(normalizeSessionVisibility("workspace")).toBe("public");
    expect(normalizeSessionVisibility(undefined)).toBe("public");

    expect(nextSessionVisibility("private")).toBe("public");
    expect(nextSessionVisibility("public")).toBe("private");
    expect(nextSessionVisibility("workspace")).toBe("private");
  });

  it("gates sharing on project workspaces rather than free conversations", () => {
    expect(isProjectShareable(makeProject())).toBe(true);
    expect(
      isProjectShareable(
        makeProject({ directory: "", endpoint: "http://192.168.1.10:18765" }),
      ),
    ).toBe(true);
    expect(isProjectShareable(makeProject({ directory: "", endpoint: undefined }))).toBe(
      false,
    );
  });

  it("allows host to manage any project session and remote members only their own", () => {
    const localProject = makeProject();
    const remoteProject = makeProject({
      token: "",
      endpoint: "http://192.168.1.10:18765",
      memberEmail: "m-alice@members.local",
    });
    const freeChat = makeProject({ directory: "" });

    const hostSession = makeChannel({ owner_email: "local@localhost" });
    const aliceSession = makeChannel({ owner_email: "m-alice@members.local" });
    const legacyAliceSession = makeChannel({
      owner_email: null,
      created_by: "human:m-alice@members.local",
    });

    expect(canManageSessionVisibility(hostSession, freeChat)).toBe(false);
    expect(canManageSessionVisibility(hostSession, localProject)).toBe(true);
    expect(canManageSessionVisibility(aliceSession, localProject)).toBe(true);
    expect(canManageSessionVisibility(hostSession, remoteProject)).toBe(false);
    expect(canManageSessionVisibility(aliceSession, remoteProject)).toBe(true);
    expect(canManageSessionVisibility(legacyAliceSession, remoteProject)).toBe(true);
    expect(canManageSessionVisibility(null, remoteProject)).toBe(true);
  });
});
