import { BUILTIN_SKILLS } from "./skill-catalog";
import type {
  RegistrySkill,
  WorkspaceAgent,
  WorkspaceCustomSkill,
} from "../lib/types";

export interface HubSkill {
  id: string;
  installId: string;
  name: string;
  description: string;
  descriptionZh?: string;
  category: string;
  tags: string[];
  author: string;
  sourceRepo?: string;
  sourcePath?: string;
  version?: string;
  versionId?: string;
  license?: string;
  installCount?: number;
  packageType?: "md" | "zip";
  mirrored?: boolean;
  isProjectSkill?: boolean;
  localFileId?: string;
  localFilename?: string;
}

export function mergeSkillCatalog(registry: RegistrySkill[]): HubSkill[] {
  const rows: HubSkill[] = BUILTIN_SKILLS.map((row) => ({
    ...row,
    installId: row.id,
  }));
  for (const skill of registry) {
    const version = skill.latestVersion;
    const upstream = version?.sourceMode === "upstream_pointer";
    const index = upstream
      ? rows.findIndex((row) => row.id === skill.slug)
      : -1;
    const builtin = index >= 0 ? rows[index] : undefined;
    const row: HubSkill = {
      id: skill.id,
      installId: upstream ? skill.slug : skill.id,
      name: skill.name,
      description:
        skill.summary || skill.description || builtin?.description || "",
      descriptionZh: builtin?.descriptionZh,
      category: skill.category || "custom",
      tags: skill.tags?.length ? skill.tags : builtin?.tags || [],
      author: skill.namespaceName || skill.namespace,
      sourceRepo: version?.sourceRepo || builtin?.sourceRepo,
      sourcePath: version?.sourcePath || builtin?.sourcePath,
      version: version?.version || undefined,
      versionId: version?.id,
      license: version?.license || undefined,
      installCount:
        typeof skill.installCount === "number" ? skill.installCount : undefined,
      packageType: version?.packageType,
      mirrored: version?.sourceMode === "mirrored",
    };
    if (index >= 0) rows[index] = row;
    else rows.push(row);
  }
  return rows;
}

export function customSkillToHubSkill(skill: WorkspaceCustomSkill): HubSkill {
  return {
    id: skill.id,
    installId: skill.id,
    name: skill.name,
    description: skill.description || "",
    category: "custom",
    tags: skill.tags || [],
    author: skill.author || "",
    version: skill.version,
    versionId: skill.versionId,
    packageType: skill.packageType,
    mirrored: true,
    isProjectSkill: true,
    localFileId: skill.fileId,
    localFilename: skill.filename,
  };
}

const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function skillExternalUrl(
  skill: Pick<HubSkill, "sourceRepo" | "sourcePath">,
): string | null {
  const repo = (skill.sourceRepo || "").trim().replace(/\/+$/, "");
  if (!repo) return null;
  const rawPath = (skill.sourcePath || "").trim().replace(/^\/+|\/+$/g, "");
  const segments = rawPath ? rawPath.split("/").filter(Boolean) : [];
  if (segments.some((seg) => seg === "." || seg === "..")) return null;
  const encodedPath = segments.map((seg) => encodeURIComponent(seg)).join("/");

  if (repo.startsWith("https://")) {
    try {
      const parsed = new URL(repo);
      if (parsed.protocol !== "https:") return null;
      return parsed.toString();
    } catch {
      return null;
    }
  }
  if (!GITHUB_REPO_RE.test(repo)) return null;
  if (!encodedPath) return `https://github.com/${repo}`;
  return `https://github.com/${repo}/tree/HEAD/${encodedPath}`;
}

export function isGitHubUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).hostname === "github.com";
  } catch {
    return false;
  }
}

export function formatSkillVersion(version?: string | null): string {
  const value = (version || "").trim();
  if (!value) return "";
  return /^\d/.test(value) ? `v${value}` : value;
}

export function skillInstallState(
  agent: WorkspaceAgent,
  skill: Pick<HubSkill, "id" | "installId">,
  now = Date.now(),
) {
  const settings = agent.enabledSkills || {};
  const statuses = (settings.skill_status || {}) as Record<
    string,
    { state?: string; updated_at?: number }
  >;
  const keys = [...new Set([skill.installId, skill.id])];
  const entry = keys
    .map((key) => statuses[key])
    .filter(Boolean)
    .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0];
  if (entry?.state === "installing")
    return entry.updated_at && now - entry.updated_at > 120000
      ? "failed"
      : "installing";
  if (entry?.state === "uninstalled") return "available";
  if (entry?.state === "installed" || entry?.state === "failed")
    return entry.state;
  const installed = Array.isArray(settings.installed) ? settings.installed : [];
  return keys.some((key) => installed.includes(key))
    ? "installed"
    : "available";
}

export function compatibleSkillAgent(
  agent: WorkspaceAgent,
  skill: Pick<HubSkill, "mirrored">,
) {
  return (
    !skill.mirrored ||
    ["claude", "claude-code", "cursor", "codex"].includes(
      (agent.agentType || "").toLowerCase(),
    )
  );
}
