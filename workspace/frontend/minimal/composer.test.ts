import { describe, expect, it } from "vitest";
import {
  IME_COMPOSITION_END_GUARD_MS,
  isImeComposingKey,
} from "./Composer";

describe("isImeComposingKey", () => {
  it("blocks Enter while actively composing or when native isComposing is true", () => {
    expect(
      isImeComposingKey({ key: "Enter", isComposing: true, keyCode: 13 }, false, 0, 1000),
    ).toBe(true);
    expect(
      isImeComposingKey({ key: "Enter", isComposing: false, keyCode: 13 }, true, 0, 1000),
    ).toBe(true);
  });

  it("blocks macOS WebKit/WKWebView Enter with keyCode 229 or Process even when isComposing is false", () => {
    expect(
      isImeComposingKey({ key: "Enter", isComposing: false, keyCode: 229 }, false, 0, 1000),
    ).toBe(true);
    expect(
      isImeComposingKey({ key: "Process", isComposing: false, keyCode: 229 }, false, 0, 1000),
    ).toBe(true);
  });

  it("blocks Enter immediately following compositionend in WKWebView", () => {
    expect(
      isImeComposingKey({ key: "Enter", isComposing: false, keyCode: 13 }, false, 1000, 1020),
    ).toBe(true);
    expect(
      isImeComposingKey(
        { key: "Enter", isComposing: false, keyCode: 13 },
        false,
        1000,
        1000 + IME_COMPOSITION_END_GUARD_MS,
      ),
    ).toBe(false);
  });

  it("allows normal Enter when not composing", () => {
    expect(
      isImeComposingKey({ key: "Enter", isComposing: false, keyCode: 13 }, false, 0, 1000),
    ).toBe(false);
  });
});
