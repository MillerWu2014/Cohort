import { describe, expect, it } from "vitest";
import {
  detectedLocalAgents,
  shouldShowAgentOnboarding,
  shouldShowComposerAgentGuard,
} from "./onboarding";
import type { DeviceStatus, Project } from "./api";

const LOCAL_PROJECT: Project = {
  slug: "local-1",
  name: "Demo",
  token: "tok",
  directory: "",
};

const REMOTE_PROJECT: Project = {
  ...LOCAL_PROJECT,
  endpoint: "http://192.168.1.8:18765",
};

describe("first-run agent onboarding helpers", () => {
  it("deduplicates installed local CLIs and limits preview labels to 3", () => {
    const device: DeviceStatus = {
      running: false,
      hostname: "mac",
      defaultDirectory: "~/.teams",
      agents: [
        {
          name: "claude-1",
          label: "Claude Code",
          type: "claude",
          installed: true,
          ready: true,
          enabled: false,
          status: "stopped",
          directory: "",
        },
        {
          name: "claude-2",
          label: "Claude Code",
          type: "claude",
          installed: true,
          ready: true,
          enabled: false,
          status: "stopped",
          directory: "",
        },
        {
          name: "codex-1",
          label: "Codex",
          type: "codex",
          installed: true,
          ready: false,
          enabled: false,
          status: "stopped",
          directory: "",
        },
        {
          name: "gemini-1",
          label: "Gemini CLI",
          type: "gemini",
          installed: true,
          ready: false,
          enabled: false,
          status: "stopped",
          directory: "",
        },
        {
          name: "cursor-1",
          label: "Cursor",
          type: "cursor",
          installed: true,
          ready: false,
          enabled: false,
          status: "stopped",
          directory: "",
        },
        {
          name: "aider-1",
          label: "Aider",
          type: "aider",
          installed: false,
          ready: false,
          enabled: false,
          status: "stopped",
          directory: "",
        },
      ],
    };
    expect(detectedLocalAgents(device)).toEqual({
      count: 4,
      labels: ["Claude Code", "Codex", "Gemini CLI"],
    });
    expect(detectedLocalAgents(null)).toEqual({ count: 0, labels: [] });
  });

  it("shows onboarding and composer guard only for ready local workspaces with 0 agents", () => {
    expect(
      shouldShowAgentOnboarding({
        loading: false,
        apiOnline: true,
        availableCount: 0,
        project: LOCAL_PROJECT,
      }),
    ).toBe(true);
    expect(
      shouldShowComposerAgentGuard({
        loading: false,
        apiOnline: true,
        availableCount: 0,
        project: LOCAL_PROJECT,
      }),
    ).toBe(true);

    expect(
      shouldShowAgentOnboarding({
        loading: true,
        apiOnline: true,
        availableCount: 0,
        project: LOCAL_PROJECT,
      }),
    ).toBe(false);
    expect(
      shouldShowAgentOnboarding({
        loading: false,
        apiOnline: false,
        availableCount: 0,
        project: LOCAL_PROJECT,
      }),
    ).toBe(false);
    expect(
      shouldShowAgentOnboarding({
        loading: false,
        apiOnline: true,
        availableCount: 1,
        project: LOCAL_PROJECT,
      }),
    ).toBe(false);
    expect(
      shouldShowAgentOnboarding({
        loading: false,
        apiOnline: true,
        availableCount: 0,
        project: REMOTE_PROJECT,
      }),
    ).toBe(false);
    expect(
      shouldShowComposerAgentGuard({
        loading: false,
        apiOnline: true,
        availableCount: 0,
        project: undefined,
      }),
    ).toBe(false);
  });
});
