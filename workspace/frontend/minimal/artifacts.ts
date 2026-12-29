import type { WorkspaceFile, WorkspaceMessage } from "../lib/types";

export type ArtifactKind =
  | "document"
  | "web"
  | "image"
  | "data"
  | "archive"
  | "file";

export type Artifact = {
  fileId?: string;
  filename: string;
  contentType?: string;
  size?: number;
  producer?: string;
  createdAt?: string | null;
  kind?: ArtifactKind;
};

function isHumanUploadedFile(file: WorkspaceFile): boolean {
  const by = (file.uploadedBy || "").trim().toLowerCase();
  const owner = (file.owner || "").trim().toLowerCase();
  if (by.startsWith("human:") || owner.startsWith("human:")) return true;
  const name = (file.filename || "").trim().toLowerCase();
  if (
    !by &&
    !owner &&
    (name.startsWith("uploaded_files/") || /^pasted-text-\d+\.txt$/.test(name))
  ) {
    return true;
  }
  return false;
}

function producerFromSource(source?: string | null): string | undefined {
  const raw = (source || "").trim();
  if (!raw) return undefined;
  if (raw.startsWith("openagents:")) {
    return raw.slice("openagents:".length).trim() || undefined;
  }
  return raw;
}

export function artifactKind(
  filename: string,
  contentType?: string | null,
): ArtifactKind {
  const ct = (contentType || "").trim().toLowerCase();
  const lower = filename.trim().toLowerCase();
  if (
    ct.startsWith("image/") ||
    /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(lower)
  ) {
    return "image";
  }
  if (ct === "text/html" || /\.html?$/i.test(lower)) {
    return "web";
  }
  if (
    ct === "text/markdown" ||
    ct === "application/pdf" ||
    /\.(md|markdown|pdf|txt|docx?|rtf)$/i.test(lower)
  ) {
    return "document";
  }
  if (
    ct === "application/json" ||
    ct === "text/csv" ||
    /\.(json|csv|tsv|xlsx?|ya?ml|xml)$/i.test(lower)
  ) {
    return "data";
  }
  if (/\.(zip|tar|gz|tgz|bz2|xz|7z|rar|dmg|pkg|deb|rpm|msi|exe)$/i.test(lower)) {
    return "archive";
  }
  return "file";
}

function mergeArtifact(base: Artifact | undefined, incoming: Artifact): Artifact {
  if (!base) return incoming;
  return {
    fileId: incoming.fileId || base.fileId,
    filename: incoming.filename || base.filename,
    contentType: incoming.contentType || base.contentType,
    size: incoming.size ?? base.size,
    producer: incoming.producer || base.producer,
    createdAt: incoming.createdAt || base.createdAt,
    kind: incoming.kind || base.kind,
  };
}

/**
 * Standardized session artifacts (deliverables produced by agents in this
 * single conversation):
 * - Excludes human-uploaded / favorited inputs and pasted text drafts
 * - Excludes source code edits (shown under Files -> Changes)
 * - Excludes incidental file links mentioned in prose (opened under Files)
 */
export function sessionArtifacts(
  session: string,
  messages: WorkspaceMessage[],
  files: WorkspaceFile[],
): Artifact[] {
  const humanFileIds = new Set<string>();
  const rows = new Map<string, Artifact>();

  for (const file of files) {
    if (isHumanUploadedFile(file)) {
      if (file.id) humanFileIds.add(file.id);
      continue;
    }
    if (file.channelName !== session || file.status === "deleted") continue;
    const producer =
      producerFromSource(file.uploadedBy) || producerFromSource(file.owner);
    const entry: Artifact = {
      fileId: file.id,
      filename: file.filename,
      contentType: file.contentType || undefined,
      size: typeof file.size === "number" ? file.size : undefined,
      producer,
      createdAt: file.createdAt ?? null,
      kind: artifactKind(file.filename, file.contentType),
    };
    rows.set(file.id, mergeArtifact(rows.get(file.id), entry));
  }

  for (const message of messages) {
    if (
      message.sessionId !== session ||
      message.senderType === "human" ||
      message.metadata?.recalled
    ) {
      continue;
    }
    if (!Array.isArray(message.metadata?.attachments)) continue;
    for (const attachment of message.metadata.attachments) {
      if (!attachment || typeof attachment !== "object") continue;
      const f = attachment as Record<string, unknown>;
      if (typeof f.filename !== "string" || !f.filename) continue;
      const id =
        typeof f.fileId === "string"
          ? f.fileId
          : typeof f.file_id === "string"
            ? f.file_id
            : undefined;
      if (id && humanFileIds.has(id)) continue;
      const contentType =
        typeof f.contentType === "string"
          ? f.contentType
          : typeof f.content_type === "string"
            ? f.content_type
            : undefined;
      const size = typeof f.size === "number" ? f.size : undefined;
      const key = id || f.filename;
      const entry: Artifact = {
        fileId: id || undefined,
        filename: f.filename,
        contentType,
        size,
        producer: message.senderName || undefined,
        createdAt: message.createdAt ?? null,
        kind: artifactKind(f.filename, contentType),
      };
      rows.set(key, mergeArtifact(rows.get(key), entry));
    }
  }

  const storedNames = new Set(
    [...rows.values()].filter((f) => f.fileId).map((f) => f.filename),
  );
  return [...rows.values()]
    .filter((f) => f.fileId || !storedNames.has(f.filename))
    .reverse();
}
