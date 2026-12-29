import { describe, expect, it } from "vitest";
import {
  cleanSelectedText,
  composeQuotedMessage,
  computePopoverPosition,
  formatQuoteMarkdown,
  MAX_QUOTE_CHARS,
  quotePreviewSnippet,
} from "./selection-quote";

describe("selection-quote helpers", () => {
  it("cleans leading/trailing blank lines and preserves inner indentation", () => {
    expect(cleanSelectedText("\n  \n  ssh -p 22 user@host\n    --verbose\n\n\n\nend\n  ")).toBe(
      "  ssh -p 22 user@host\n    --verbose\n\nend",
    );
    expect(cleanSelectedText("   \n\t\n  ")).toBe("");
    const huge = "a".repeat(MAX_QUOTE_CHARS + 50);
    const cleaned = cleanSelectedText(huge);
    expect(cleaned.length).toBe(MAX_QUOTE_CHARS + 1);
    expect(cleaned.endsWith("…")).toBe(true);
  });

  it("formats single/multi-line quotes and fenced code quotes", () => {
    expect(formatQuoteMarkdown({ text: "第一行\n\n第二行" })).toBe(
      "> 第一行\n>\n> 第二行",
    );
    expect(
      formatQuoteMarkdown({ text: "ssh user@1.2.3.4", codeLanguage: "bash" }),
    ).toBe("> ```bash\n> ssh user@1.2.3.4\n> ```");
    expect(
      formatQuoteMarkdown({ text: "```js\n1\n```", codeLanguage: "md" }),
    ).toBe("> ````md\n> ```js\n> 1\n> ```\n> ````");
  });

  it("composes multiple quote chips ahead of user draft", () => {
    expect(
      composeQuotedMessage(
        [{ text: "OpenSSH Server" }, { text: "TCP 22" }],
        "@codex 帮我写一下开启步骤",
      ),
    ).toBe("> OpenSSH Server\n\n> TCP 22\n\n@codex 帮我写一下开启步骤");
    expect(composeQuotedMessage([{ text: "仅引用" }], "   ")).toBe("> 仅引用");
    expect(composeQuotedMessage([], "普通消息")).toBe("普通消息");
  });

  it("truncates preview snippets cleanly to a single line", () => {
    expect(quotePreviewSnippet("第一行\n  第二行", 20)).toBe("第一行 第二行");
    expect(quotePreviewSnippet("a".repeat(30), 10)).toBe("aaaaaaaaa…");
  });

  it("positions popover above selection, flips below near top, and clamps horizontally", () => {
    const bounds = {
      top: 72,
      bottom: 700,
      left: 260,
      right: 1000,
      width: 740,
      height: 628,
    };
    const middle = computePopoverPosition(
      { top: 300, bottom: 320, left: 500, right: 620, width: 120, height: 20 },
      bounds,
      { width: 260, height: 36 },
    );
    expect(middle.placement).toBe("top");
    expect(middle.top).toBe(256);
    expect(middle.left).toBe(430);

    const nearTop = computePopoverPosition(
      { top: 80, bottom: 100, left: 265, right: 310, width: 45, height: 20 },
      bounds,
      { width: 260, height: 36 },
    );
    expect(nearTop.placement).toBe("bottom");
    expect(nearTop.top).toBe(108);
    expect(nearTop.left).toBe(268);

    const nearRight = computePopoverPosition(
      { top: 300, bottom: 320, left: 950, right: 995, width: 45, height: 20 },
      bounds,
      { width: 260, height: 36 },
    );
    expect(nearRight.left).toBe(732);
  });
});
