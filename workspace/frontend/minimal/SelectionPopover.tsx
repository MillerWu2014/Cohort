import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { AtSign, Copy, Quote } from "lucide-react";
import { writeClipboard } from "./clipboard";
import { useI18n } from "./i18n";
import {
  cleanSelectedText,
  computePopoverPosition,
  type PopoverPosition,
  type QuoteSnippet,
  type RectBox,
} from "./selection-quote";

type ActiveSelection = {
  payload: Omit<QuoteSnippet, "id">;
  rect: RectBox;
  bounds: RectBox;
};

function elementOf(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE
    ? (node as Element)
    : node.parentElement;
}

function detectCodeLanguage(
  anchorEl: Element,
  focusEl: Element,
): string | undefined {
  const codeA = anchorEl.closest("pre code");
  const codeB = focusEl.closest("pre code");
  if (!codeA || codeA !== codeB) return undefined;
  const className = codeA.getAttribute("class") || "";
  const match = /\blanguage-([A-Za-z0-9_+-]+)\b/.exec(className);
  if (match) return match[1];
  const pre = codeA.closest("pre");
  const langAttr = pre?.getAttribute("data-language")?.trim();
  if (langAttr) return langAttr;
  const head = codeA.closest(".code-block")?.querySelector(".code-block-lang");
  const headText = head?.textContent?.trim();
  return headText || "";
}

function toRectBox(rect: DOMRect): RectBox {
  return {
    top: rect.top,
    bottom: rect.bottom,
    left: rect.left,
    right: rect.right,
    width: rect.width,
    height: rect.height,
  };
}

export function SelectionPopover({
  containerRef,
  onAddToChat,
  onAskAgent,
  onCopy,
}: {
  containerRef: RefObject<HTMLElement | null>;
  onAddToChat: (quote: Omit<QuoteSnippet, "id">) => void;
  onAskAgent: (quote: Omit<QuoteSnippet, "id">) => void;
  onCopy?: (text: string) => void;
}) {
  const { t } = useI18n();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<ActiveSelection | null>(null);
  const [position, setPosition] = useState<PopoverPosition | null>(null);

  const clearSelection = useCallback(() => {
    setActive(null);
    setPosition(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // Ignore selection clear errors in restricted environments.
    }
  }, []);

  const readSelection = useCallback(() => {
    const container = containerRef.current;
    if (!container) {
      setActive(null);
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setActive(null);
      return;
    }
    const anchorEl = elementOf(selection.anchorNode);
    const focusEl = elementOf(selection.focusNode);
    if (!anchorEl || !focusEl) {
      setActive(null);
      return;
    }
    if (!container.contains(anchorEl) || !container.contains(focusEl)) {
      setActive(null);
      return;
    }
    const mdA = anchorEl.closest("[data-ui-message] .markdown");
    const mdB = focusEl.closest("[data-ui-message] .markdown");
    if (!mdA || !mdB) {
      setActive(null);
      return;
    }
    const text = cleanSelectedText(selection.toString());
    if (!text) {
      setActive(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const rawRect = range.getBoundingClientRect();
    if (!rawRect.width && !rawRect.height) {
      setActive(null);
      return;
    }
    const msgA = mdA.closest<HTMLElement>("[data-ui-message]");
    const msgB = mdB.closest<HTMLElement>("[data-ui-message]");
    const sameMessage = msgA && msgA === msgB;
    const speaker = sameMessage
      ? msgA.dataset.messageSpeaker || undefined
      : undefined;
    const messageId = sameMessage
      ? msgA.dataset.messageId || undefined
      : undefined;
    const codeLanguage = detectCodeLanguage(anchorEl, focusEl);

    setActive({
      payload: {
        text,
        speaker,
        messageId,
        ...(codeLanguage !== undefined ? { codeLanguage } : {}),
      },
      rect: toRectBox(rawRect),
      bounds: toRectBox(container.getBoundingClientRect()),
    });
  }, [containerRef]);

  useEffect(() => {
    let timer = 0;
    const scheduleRead = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(readSelection, 10);
    };
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        window.clearTimeout(timer);
        setActive(null);
      }
    };
    const onMouseDown = (event: MouseEvent) => {
      if (popoverRef.current?.contains(event.target as Node)) return;
      setActive(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setActive(null);
    };
    const dismiss = () => setActive(null);
    const container = containerRef.current;

    document.addEventListener("mouseup", scheduleRead);
    document.addEventListener("keyup", scheduleRead);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", dismiss);
    container?.addEventListener("scroll", dismiss, { passive: true });
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mouseup", scheduleRead);
      document.removeEventListener("keyup", scheduleRead);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", dismiss);
      container?.removeEventListener("scroll", dismiss);
    };
  }, [containerRef, readSelection]);

  useLayoutEffect(() => {
    if (!active) {
      setPosition(null);
      return;
    }
    const el = popoverRef.current;
    const size = el
      ? { width: el.offsetWidth || 268, height: el.offsetHeight || 36 }
      : { width: 268, height: 36 };
    setPosition(computePopoverPosition(active.rect, active.bounds, size));
  }, [active]);

  if (!active) return null;

  const style = position
    ? { top: `${position.top}px`, left: `${position.left}px` }
    : { top: "-9999px", left: "-9999px", visibility: "hidden" as const };

  return (
    <div
      ref={popoverRef}
      className="selection-popover"
      role="toolbar"
      aria-label={t("选中文本操作")}
      style={style}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        onClick={() => {
          const payload = active.payload;
          clearSelection();
          onAddToChat(payload);
        }}
      >
        <Quote size={13} />
        <span>{t("添加到对话")}</span>
      </button>
      <span className="selection-popover-sep" aria-hidden="true" />
      <button
        type="button"
        onClick={() => {
          const payload = active.payload;
          clearSelection();
          onAskAgent(payload);
        }}
      >
        <AtSign size={13} />
        <span>{t("问智能体")}</span>
      </button>
      <span className="selection-popover-sep" aria-hidden="true" />
      <button
        type="button"
        onClick={() => {
          const text = active.payload.text;
          clearSelection();
          void writeClipboard(text).then(() => onCopy?.(text));
        }}
      >
        <Copy size={13} />
        <span>{t("复制")}</span>
      </button>
    </div>
  );
}
