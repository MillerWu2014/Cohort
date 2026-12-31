import type { WorkspaceMessage } from "../lib/types";

export interface CachedSessionTranscript {
  messages: WorkspaceMessage[];
  hasEarlier: boolean;
}

export function sessionCacheKey(projectId: string, channelId: string): string {
  return `${projectId}\0${channelId}`;
}

export class SessionTranscriptCache {
  private readonly entries = new Map<string, CachedSessionTranscript>();
  private readonly maxEntries: number;

  constructor(maxEntries = 24) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  get(projectId: string, channelId: string): CachedSessionTranscript | undefined {
    if (!projectId || !channelId) return undefined;
    const key = sessionCacheKey(projectId, channelId);
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    // Refresh LRU order.
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit;
  }

  set(
    projectId: string,
    channelId: string,
    entry: CachedSessionTranscript,
  ): void {
    if (!projectId || !channelId) return;
    const key = sessionCacheKey(projectId, channelId);
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(projectId: string, channelId: string): void {
    if (!projectId || !channelId) return;
    this.entries.delete(sessionCacheKey(projectId, channelId));
  }

  clearProject(projectId: string): void {
    const prefix = `${projectId}\0`;
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }
}
