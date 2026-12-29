import { describe, expect, it } from "vitest";
import type { TeamMember, WorkspaceAgent } from "../lib/types";
import {
  agentOwnerLabel,
  agentSourceKind,
  agentStatusKind,
  appendMentionText,
  isLocalMemberEmail,
  memberDisplayName,
  sortRosterAgents,
  sortTeamMembers,
} from "./roster";

function makeMember(partial: Partial<TeamMember> & { email: string }): TeamMember {
  return {
    displayName: null,
    avatarUrl: null,
    role: "member",
    joinedAt: null,
    ...partial,
  };
}

function makeAgent(
  partial: Partial<WorkspaceAgent> & { agentName: string },
): WorkspaceAgent {
  return {
    displayName: null,
    role: "member",
    agentType: "codex",
    serverHost: null,
    workingDir: null,
    description: null,
    enabledSkills: null,
    model: null,
    status: "online",
    lastHeartbeatAt: null,
    joinedAt: null,
    ...partial,
  };
}

describe("roster helpers", () => {
  it("resolves host and self display names cleanly", () => {
    const host = makeMember({
      email: "local@localhost",
      displayName: "Local",
      role: "owner",
    });
    expect(
      memberDisplayName(host, {
        selfEmail: "local@localhost",
        selfName: "MIller",
        hostLabel: "主机",
      }),
    ).toBe("MIller");
    expect(
      memberDisplayName(host, {
        selfEmail: "m-abc@members.local",
        selfName: "周明",
        hostLabel: "主机",
      }),
    ).toBe("主机");
    expect(
      memberDisplayName(
        makeMember({
          email: "m-abc@members.local",
          displayName: "周明",
        }),
        { selfEmail: "local@localhost", selfName: "MIller", hostLabel: "主机" },
      ),
    ).toBe("周明");
    expect(isLocalMemberEmail("m-1234abcd@members.local")).toBe(true);
    expect(isLocalMemberEmail("local@localhost")).toBe(false);
  });

  it("sorts owners before members and working/online agents before offline", () => {
    const members = sortTeamMembers(
      [
        makeMember({ email: "m-2@members.local", displayName: "李四", role: "member", joinedAt: "2026-01-02" }),
        makeMember({ email: "m-1@members.local", displayName: "周明", role: "member", joinedAt: "2026-01-03" }),
        makeMember({ email: "local@localhost", displayName: "Local", role: "owner", joinedAt: "2026-01-01" }),
      ],
      "m-1@members.local",
    );
    expect(members.map((m) => m.email)).toEqual([
      "local@localhost",
      "m-1@members.local",
      "m-2@members.local",
    ]);

    const agents = sortRosterAgents([
      makeAgent({ agentName: "z-offline", status: "offline" }),
      makeAgent({ agentName: "b-online", status: "online" }),
      makeAgent({ agentName: "c-working", status: "online", presenceState: "working" }),
      makeAgent({ agentName: "a-online", status: "online" }),
    ]);
    expect(agents.map((a) => a.agentName)).toEqual([
      "c-working",
      "a-online",
      "b-online",
      "z-offline",
    ]);
    expect(agentStatusKind(agents[0])).toBe("working");
    expect(agentStatusKind(agents[1])).toBe("online");
    expect(agentStatusKind(agents[3])).toBe("offline");
  });

  it("resolves agent owner and source kind", () => {
    const members = [
      makeMember({ email: "local@localhost", displayName: "Local", role: "owner" }),
      makeMember({ email: "m-1@members.local", displayName: "陈晨", role: "member" }),
    ];
    expect(
      agentOwnerLabel(
        makeAgent({ agentName: "codex-1", ownerEmail: "local@localhost" }),
        members,
        { selfEmail: "m-1@members.local", selfName: "陈晨", hostLabel: "主机" },
      ),
    ).toBe("主机");
    expect(
      agentOwnerLabel(
        makeAgent({ agentName: "claude-2", ownerEmail: "m-1@members.local" }),
        members,
        { selfEmail: "local@localhost", selfName: "MIller", hostLabel: "主机" },
      ),
    ).toBe("陈晨");
    expect(agentSourceKind(makeAgent({ agentName: "g", agentType: "cloud:openai" }))).toBe("cloud");
    expect(agentSourceKind(makeAgent({ agentName: "d", nodeId: "node-1" }))).toBe("device");
    expect(agentSourceKind(makeAgent({ agentName: "c", agentType: "codex" }))).toBe("cli");
  });

  it("appends @agent mentions without duplicating trailing tags", () => {
    expect(appendMentionText("", "codex-1")).toBe("@codex-1 ");
    expect(appendMentionText("请看下", "codex-1")).toBe("请看下 @codex-1 ");
    expect(appendMentionText("请看下 ", "codex-1")).toBe("请看下 @codex-1 ");
    expect(appendMentionText("@codex-1 ", "codex-1")).toBe("@codex-1 ");
    expect(appendMentionText("hi @codex-1", "codex-1")).toBe("hi @codex-1 ");
  });
});
