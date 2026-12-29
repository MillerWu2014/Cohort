import type { TeamMember, WorkspaceAgent } from "../lib/types";

export type AgentStatusKind = "working" | "online" | "offline";

const ROLE_ORDER: Record<string, number> = {
  owner: 0,
  admin: 1,
  member: 2,
  viewer: 3,
  guest: 4,
};

function normEmail(email?: string | null): string {
  return (email || "").trim().toLowerCase();
}

export function isLocalMemberEmail(email?: string | null): boolean {
  return normEmail(email).endsWith("@members.local");
}

export function memberDisplayName(
  member: Pick<TeamMember, "email" | "displayName">,
  options: { selfEmail?: string; selfName?: string; hostLabel: string },
): string {
  const email = normEmail(member.email);
  const self = normEmail(options.selfEmail);
  const raw = (member.displayName || "").trim();
  const isDefaultLocal = email === "local@localhost" && (!raw || raw === "Local");
  if (email && email === self) {
    if (!isDefaultLocal && raw) return raw;
    if (options.selfName?.trim()) return options.selfName.trim();
  }
  if (!isDefaultLocal && raw) return raw;
  if (email === "local@localhost") return options.hostLabel;
  return email.split("@")[0] || member.email;
}

export function sortTeamMembers(
  members: TeamMember[],
  selfEmail?: string,
): TeamMember[] {
  const self = normEmail(selfEmail);
  return [...members].sort((a, b) => {
    const rankA = ROLE_ORDER[a.role] ?? 9;
    const rankB = ROLE_ORDER[b.role] ?? 9;
    if (rankA !== rankB) return rankA - rankB;
    const selfA = normEmail(a.email) === self ? 0 : 1;
    const selfB = normEmail(b.email) === self ? 0 : 1;
    if (selfA !== selfB) return selfA - selfB;
    return (a.joinedAt || "").localeCompare(b.joinedAt || "") ||
      a.email.localeCompare(b.email);
  });
}

export function agentStatusKind(agent: WorkspaceAgent): AgentStatusKind {
  if (agent.status !== "online") return "offline";
  if (
    agent.presenceState === "working" ||
    (Array.isArray(agent.busyChannels) && agent.busyChannels.length > 0)
  ) {
    return "working";
  }
  return "online";
}

export function sortRosterAgents(agents: WorkspaceAgent[]): WorkspaceAgent[] {
  const order: Record<AgentStatusKind, number> = {
    working: 0,
    online: 1,
    offline: 2,
  };
  return [...agents].sort((a, b) => {
    const diff = order[agentStatusKind(a)] - order[agentStatusKind(b)];
    if (diff !== 0) return diff;
    const labelA = (a.displayName || a.agentName).toLowerCase();
    const labelB = (b.displayName || b.agentName).toLowerCase();
    return labelA.localeCompare(labelB);
  });
}

export function agentOwnerLabel(
  agent: WorkspaceAgent,
  members: TeamMember[],
  options: { selfEmail?: string; selfName?: string; hostLabel: string },
): string {
  const owner = normEmail(agent.ownerEmail);
  if (!owner || owner === "local@localhost") {
    const hostMember = members.find(
      (m) => normEmail(m.email) === "local@localhost",
    );
    if (hostMember) {
      return memberDisplayName(hostMember, options);
    }
    return options.hostLabel;
  }
  const matched = members.find((m) => normEmail(m.email) === owner);
  if (matched) return memberDisplayName(matched, options);
  return owner.split("@")[0] || owner;
}

export function agentSourceKind(agent: WorkspaceAgent): "cloud" | "device" | "cli" {
  if ((agent.agentType || "").startsWith("cloud:")) return "cloud";
  if (agent.nodeId) return "device";
  return "cli";
}

export function appendMentionText(draft: string, agentName: string): string {
  const name = agentName.trim();
  if (!name) return draft;
  const tag = `@${name}`;
  if (!draft.trim()) return `${tag} `;
  const trimmedEnd = draft.replace(/[ \t]+$/, "");
  if (
    trimmedEnd === tag ||
    new RegExp(`(^|\\s)@${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`).test(
      trimmedEnd,
    )
  ) {
    return `${trimmedEnd} `;
  }
  const sep = /[\s\n]$/.test(draft) ? "" : " ";
  return `${draft}${sep}${tag} `;
}
