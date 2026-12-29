import type { NetworkChannel } from "../lib/types";
import type { Project } from "./api";

export type SessionVisibility = "private" | "public";

export function normalizeSessionVisibility(
  visibility?: string | null,
): SessionVisibility {
  const value = (visibility || "").trim().toLowerCase();
  if (value === "private") return "private";
  return "public";
}

export function nextSessionVisibility(
  visibility?: string | null,
): SessionVisibility {
  return normalizeSessionVisibility(visibility) === "private"
    ? "public"
    : "private";
}

export function isProjectShareable(project?: Project | null): boolean {
  return Boolean(project && (project.directory || project.endpoint));
}

function channelOwnerEmail(channel?: NetworkChannel | null): string {
  const explicit = (channel?.owner_email || "").trim().toLowerCase();
  if (explicit) return explicit;
  const createdBy = (channel?.created_by || "").trim().toLowerCase();
  if (createdBy.startsWith("human:")) {
    const email = createdBy.slice("human:".length).trim();
    if (email.includes("@")) return email;
  }
  return "";
}

export function canManageSessionVisibility(
  channel: NetworkChannel | null | undefined,
  project: Project | null | undefined,
): boolean {
  if (!isProjectShareable(project)) return false;
  if (!project?.endpoint) return true;
  if (!channel) return true;
  const selfEmail = (project.memberEmail || "").trim().toLowerCase();
  const ownerEmail = channelOwnerEmail(channel);
  return Boolean(selfEmail && ownerEmail && selfEmail === ownerEmail);
}
