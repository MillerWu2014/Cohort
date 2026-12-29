import { describe, expect, it } from "vitest";
import {
  mergeSkillCatalog,
  skillInstallState,
  compatibleSkillAgent,
  skillExternalUrl,
  isGitHubUrl,
  formatSkillVersion,
  customSkillToHubSkill,
} from "./skills";
import { BUILTIN_SKILLS } from "./skill-catalog";
import type {
  RegistrySkill,
  WorkspaceAgent,
  WorkspaceCustomSkill,
} from "../lib/types";
describe("restored Skill Hub", () => {
  it("retains all previous skills and bilingual descriptions without remote images", () => {
    expect(BUILTIN_SKILLS).toHaveLength(67);
    expect(new Set(BUILTIN_SKILLS.map((s) => s.id)).size).toBe(67);
    expect(
      BUILTIN_SKILLS.every(
        (s) => s.description && s.descriptionZh && s.sourceRepo,
      ),
    ).toBe(true);
  });
  it("keeps upstream install IDs and merges registry versions without duplicate cards", () => {
    const result = mergeSkillCatalog([
      {
        id: "registry-id",
        slug: "claude-api",
        name: "Claude API",
        namespace: "anthropic",
        category: "ai-ml",
        tags: [],
        latestVersion: {
          id: "v2",
          sourceMode: "upstream_pointer",
          version: "2",
        },
      } as unknown as RegistrySkill,
    ]);
    expect(result).toHaveLength(67);
    expect(result[0]).toMatchObject({
      id: "registry-id",
      installId: "claude-api",
      versionId: "v2",
    });
    expect(result[0].descriptionZh).toBeTruthy();
  });
  it("adds registry packages and limits mirrored installations to compatible agents", () => {
    const result = mergeSkillCatalog([
      {
        id: "custom-id",
        slug: "new",
        name: "New",
        tags: [],
        latestVersion: { sourceMode: "mirrored" },
      } as unknown as RegistrySkill,
    ]);
    expect(result).toHaveLength(68);
    const skill = result.at(-1)!;
    expect(skill.installId).toBe("custom-id");
    expect(
      compatibleSkillAgent(
        { agentType: "codex" } as unknown as WorkspaceAgent,
        skill,
      ),
    ).toBe(true);
    expect(
      compatibleSkillAgent(
        { agentType: "gemini-cli" } as unknown as WorkspaceAgent,
        skill,
      ),
    ).toBe(false);
  });
  it("uses agent-reported state, treats stalled jobs as retryable, and reads legacy IDs", () => {
    const skill = { id: "registry-id", installId: "claude-api" };
    const agent = {
      enabledSkills: { installed: ["registry-id"] },
    } as unknown as WorkspaceAgent;
    expect(skillInstallState(agent, skill)).toBe("installed");
    agent.enabledSkills = {
      skill_status: { "claude-api": { state: "installing", updated_at: 1000 } },
    };
    expect(skillInstallState(agent, skill, 2000)).toBe("installing");
    expect(skillInstallState(agent, skill, 122000)).toBe("failed");
    agent.enabledSkills = {
      skill_status: { "claude-api": { state: "failed" } },
    };
    expect(skillInstallState(agent, skill)).toBe("failed");
  });
  it("builds safe external GitHub and https URLs from skill source metadata", () => {
    const url = skillExternalUrl({
      sourceRepo: "anthropics/skills",
      sourcePath: "skills/claude-api",
    });
    expect(url).toBe(
      "https://github.com/anthropics/skills/tree/HEAD/skills/claude-api",
    );
    expect(isGitHubUrl(url)).toBe(true);
    expect(skillExternalUrl({ sourceRepo: "anthropics/skills" })).toBe(
      "https://github.com/anthropics/skills",
    );
    expect(
      skillExternalUrl({ sourceRepo: "https://skills.example.com/demo" }),
    ).toBe("https://skills.example.com/demo");
    expect(isGitHubUrl("https://skills.example.com/demo")).toBe(false);
    expect(
      skillExternalUrl({
        sourceRepo: "anthropics/skills",
        sourcePath: "../secret",
      }),
    ).toBeNull();
    expect(
      skillExternalUrl({ sourceRepo: "javascript:alert(1)" }),
    ).toBeNull();
    expect(
      BUILTIN_SKILLS.every((s) => isGitHubUrl(skillExternalUrl(s))),
    ).toBe(true);
  });
  it("converts project custom skills into HubSkill detail models", () => {
    const local = customSkillToHubSkill({
      id: "ws-skill-1",
      name: "Release Checklist",
      description: "Internal release steps",
      category: "custom",
      sourceType: "workspace_file",
      fileId: "file-1",
      filename: "release.md",
      packageType: "md",
      version: "1.2.0",
    } as WorkspaceCustomSkill);
    expect(local).toMatchObject({
      id: "ws-skill-1",
      installId: "ws-skill-1",
      isProjectSkill: true,
      localFileId: "file-1",
      localFilename: "release.md",
      packageType: "md",
      version: "1.2.0",
      mirrored: true,
    });
  });
  it("formats numeric versions with a v prefix while leaving channel tags unchanged", () => {
    expect(formatSkillVersion("1.2.0")).toBe("v1.2.0");
    expect(formatSkillVersion("v2.0")).toBe("v2.0");
    expect(formatSkillVersion("upstream")).toBe("upstream");
    expect(formatSkillVersion("")).toBe("");
    expect(formatSkillVersion(undefined)).toBe("");
  });
});
