export interface QuoteSnippet {
  id: string;
  text: string;
  speaker?: string;
  messageId?: string;
  codeLanguage?: string;
}

export const MAX_QUOTE_CHARS = 4000;

export function cleanSelectedText(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) return "";
  const joined = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  if (joined.length <= MAX_QUOTE_CHARS) return joined;
  return `${joined.slice(0, MAX_QUOTE_CHARS).trimEnd()}…`;
}

export function quotePreviewSnippet(text: string, maxLen = 84): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function formatQuoteMarkdown(
  quote: Pick<QuoteSnippet, "text" | "codeLanguage">,
): string {
  const cleaned = cleanSelectedText(quote.text);
  if (!cleaned) return "";
  let body = cleaned;
  if (quote.codeLanguage !== undefined) {
    const fence = cleaned.includes("```") ? "````" : "```";
    const lang = quote.codeLanguage.trim();
    body = `${fence}${lang}\n${cleaned}\n${fence}`;
  }
  return body
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

export function composeQuotedMessage(
  quotes: Array<Pick<QuoteSnippet, "text" | "codeLanguage">>,
  draft: string,
): string {
  const blocks = quotes
    .map((q) => formatQuoteMarkdown(q))
    .filter((block) => block.length > 0);
  const body = draft.trim();
  if (!blocks.length) return body;
  if (!body) return blocks.join("\n\n");
  return `${blocks.join("\n\n")}\n\n${body}`;
}

export interface RectBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface PopoverPosition {
  top: number;
  left: number;
  placement: "top" | "bottom";
}

export function computePopoverPosition(
  selectionRect: RectBox,
  boundsRect: RectBox,
  popoverSize: { width: number; height: number } = { width: 268, height: 36 },
  gap = 8,
): PopoverPosition {
  const margin = 8;
  const centerX = selectionRect.left + selectionRect.width / 2;
  const rawLeft = centerX - popoverSize.width / 2;
  const minLeft = boundsRect.left + margin;
  const maxLeft = Math.max(
    minLeft,
    boundsRect.right - popoverSize.width - margin,
  );
  const left = Math.round(Math.min(Math.max(rawLeft, minLeft), maxLeft));

  const topAbove = selectionRect.top - popoverSize.height - gap;
  if (topAbove >= boundsRect.top + 4) {
    return { top: Math.round(topAbove), left, placement: "top" };
  }
  const topBelow = selectionRect.bottom + gap;
  const maxTop = Math.max(
    boundsRect.top + 4,
    boundsRect.bottom - popoverSize.height - 4,
  );
  return {
    top: Math.round(Math.min(topBelow, maxTop)),
    left,
    placement: "bottom",
  };
}
