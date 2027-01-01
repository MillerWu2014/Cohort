const DEFAULT_SESSION_TITLES = new Set([
  "",
  "新会话",
  "新建会话",
  "未命名会话",
  "New chat",
  "New Thread",
  "Session 1",
]);

const UPLOAD_TIMESTAMP_PREFIX = /^\d{8}_\d{6}_/;

export function isDefaultSessionTitle(title?: string | null): boolean {
  return DEFAULT_SESSION_TITLES.has((title || "").trim());
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripMentions(text: string, knownAgents?: string[]): string {
  let cleaned = text;
  const names = (knownAgents || [])
    .map((name) => name.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  for (const name of names) {
    const pattern = new RegExp(
      `(^|[\\s([{"'“‘（【])@${escapeRegExp(name)}(?=$|[\\s,.;:!?，。；：！？)\\]}"'”’）】])`,
      "gi",
    );
    cleaned = cleaned.replace(pattern, "$1");
  }
  cleaned = cleaned.replace(
    /^(?:\s*@[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?=$|[\s,.;:!?，。；：！？]))+/,
    "",
  );
  return cleaned;
}

function cleanAttachmentName(filename?: string): string {
  if (!filename) return "";
  const base = filename.split(/[\\/]/).pop() || "";
  return base.replace(UPLOAD_TIMESTAMP_PREFIX, "").trim();
}

const DEFAULT_AUTO_TITLE_WIDTH = 32;
const MIN_SENTENCE_WIDTH = 8;
const MIN_CLAUSE_WIDTH = 12;
const CJK_OR_FULLWIDTH = /[\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe6f\uff00-\uffef\u3000-\u303f]/;
const TRAILING_TITLE_PUNCT = /[，,、；;：:。！？!?\s]+$/;

function charDisplayWidth(ch: string): number {
  return CJK_OR_FULLWIDTH.test(ch) ? 2 : 1;
}

function displayWidth(text: string): number {
  let total = 0;
  for (const ch of text) total += charDisplayWidth(ch);
  return total;
}

function sliceByDisplayWidth(text: string, maxWidth: number): string {
  let width = 0;
  let end = 0;
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i += 1) {
    const next = width + charDisplayWidth(chars[i]);
    if (next > maxWidth) break;
    width = next;
    end = i + 1;
  }
  const sliced = chars.slice(0, end).join("");
  // Avoid cutting right in the middle of an ASCII word when a clean space boundary is nearby.
  const nextChar = chars[end] || "";
  if (/[A-Za-z0-9]/.test(nextChar)) {
    const lastSpace = sliced.lastIndexOf(" ");
    if (lastSpace > 0 && displayWidth(sliced.slice(0, lastSpace)) >= Math.floor(maxWidth * 0.6)) {
      return sliced.slice(0, lastSpace).replace(TRAILING_TITLE_PUNCT, "");
    }
  }
  return sliced.replace(TRAILING_TITLE_PUNCT, "");
}

function shortenCandidate(text: string, maxWidth: number): string {
  const trimmed = text.replace(TRAILING_TITLE_PUNCT, "").trim() || text.trim();
  if (displayWidth(trimmed) <= maxWidth) return trimmed;

  const sentenceBreak = trimmed.search(/[。！？!?]|(?:\.\s+)/);
  if (sentenceBreak > 0) {
    const firstSentence = trimmed.slice(0, sentenceBreak).replace(TRAILING_TITLE_PUNCT, "").trim();
    const w = displayWidth(firstSentence);
    if (w >= MIN_SENTENCE_WIDTH && w <= maxWidth) return firstSentence;
  }

  const clauseBreak = trimmed.search(/[，；：]|(?:[,;:]\s+)/);
  if (clauseBreak > 0) {
    const firstClause = trimmed.slice(0, clauseBreak).replace(TRAILING_TITLE_PUNCT, "").trim();
    const w = displayWidth(firstClause);
    if (w >= MIN_CLAUSE_WIDTH && w <= maxWidth) return firstClause;
  }

  const cut = sliceByDisplayWidth(trimmed, Math.max(2, maxWidth - 1));
  return `${cut || trimmed.slice(0, 1)}…`;
}

function truncateTitle(text: string, maxLength?: number): string {
  if (typeof maxLength === "number") {
    if (text.length <= maxLength) return text;
    return `${text.slice(0, maxLength).trimEnd()}…`;
  }
  return shortenCandidate(text, DEFAULT_AUTO_TITLE_WIDTH);
}

export function deriveSessionTitle(
  text: string,
  attachments: Array<{ filename?: string }> = [],
  options: { knownAgents?: string[]; maxLength?: number; fallback?: string } = {},
): string {
  const maxLength = options.maxLength;
  const raw = (text || "").trim();
  if (raw) {
    const withoutMentions = stripMentions(raw, options.knownAgents);
    const source = withoutMentions.trim() ? withoutMentions : raw;
    const firstLine =
      source
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean) || "";
    const normalized = firstLine
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^(?:[#>]+\s*)+/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (normalized) return truncateTitle(normalized, maxLength);
  }
  for (const item of attachments) {
    const name = cleanAttachmentName(item?.filename);
    if (name) return truncateTitle(name, maxLength);
  }
  return options.fallback ? truncateTitle(options.fallback.trim(), maxLength) : "";
}
