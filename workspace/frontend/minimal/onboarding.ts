import type { DeviceStatus, Project } from "./api";

export type AgentsDrawerTab = "local" | "cloud";

export interface DetectedLocalAgents {
  count: number;
  labels: string[];
}

export function detectedLocalAgents(
  device: DeviceStatus | null | undefined,
): DetectedLocalAgents {
  if (!device || !Array.isArray(device.agents)) {
    return { count: 0, labels: [] };
  }
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const agent of device.agents) {
    if (!agent?.installed) continue;
    const key = (agent.type || agent.label || agent.name || "")
      .trim()
      .toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    labels.push((agent.label || agent.name || agent.type).trim());
  }
  return {
    count: labels.length,
    labels: labels.slice(0, 3),
  };
}

export function shouldShowAgentOnboarding(params: {
  loading: boolean;
  apiOnline: boolean;
  availableCount: number;
  project?: Project;
}): boolean {
  if (params.loading || !params.apiOnline) return false;
  if (params.availableCount > 0) return false;
  if (params.project?.endpoint) return false;
  return true;
}

export function shouldShowComposerAgentGuard(params: {
  loading: boolean;
  apiOnline: boolean;
  availableCount: number;
  project?: Project;
}): boolean {
  return (
    !!params.project &&
    shouldShowAgentOnboarding(params)
  );
}
