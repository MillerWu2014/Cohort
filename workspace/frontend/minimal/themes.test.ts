import { describe, expect, it } from "vitest";
import {
  ACCENT_PRESETS,
  DARK_THEMES,
  DEFAULT_APPEARANCE,
  FONT_SIZE_PRESETS,
  LIGHT_THEMES,
  THEME_PRESETS,
  applyAppearance,
  normalizeAccentPresetId,
  normalizeAppearanceMode,
  normalizeDarkThemeId,
  normalizeFontSizePreset,
  normalizeLightThemeId,
  resolveAppearance,
} from "./themes";

describe("appearance themes", () => {
  it("provides 4 light and 4 dark presets plus accent and font-size options", () => {
    expect(LIGHT_THEMES).toHaveLength(4);
    expect(DARK_THEMES).toHaveLength(4);
    expect(THEME_PRESETS).toHaveLength(8);
    expect(new Set(THEME_PRESETS.map((t) => t.id)).size).toBe(8);
    expect(ACCENT_PRESETS.map((a) => a.id)).toContain("theme");
    expect(FONT_SIZE_PRESETS.map((f) => f.px)).toEqual([13, 14, 15]);
  });

  it("normalizes unknown preference strings back to safe defaults", () => {
    expect(normalizeAppearanceMode("dark")).toBe("dark");
    expect(normalizeAppearanceMode("invalid")).toBe("system");
    expect(normalizeLightThemeId("github-light")).toBe("github-light");
    expect(normalizeLightThemeId("tokyo-night")).toBe("default-light");
    expect(normalizeDarkThemeId("tokyo-night")).toBe("tokyo-night");
    expect(normalizeDarkThemeId("github-light")).toBe("default-dark");
    expect(normalizeAccentPresetId("violet")).toBe("violet");
    expect(normalizeAccentPresetId("neon")).toBe("theme");
    expect(normalizeFontSizePreset("comfortable")).toBe("comfortable");
    expect(normalizeFontSizePreset("huge")).toBe("default");
  });

  it("resolves independent day/night presets when following the system theme", () => {
    const settings = {
      ...DEFAULT_APPEARANCE,
      mode: "system" as const,
      lightPreset: "github-light" as const,
      darkPreset: "tokyo-night" as const,
      accent: "blue" as const,
      fontSize: "compact" as const,
    };
    const day = resolveAppearance(settings, false);
    expect(day.tone).toBe("light");
    expect(day.presetId).toBe("github-light");
    expect(day.preset.shikiTheme).toBe("github-light");

    const night = resolveAppearance(settings, true);
    expect(night.tone).toBe("dark");
    expect(night.presetId).toBe("tokyo-night");
    expect(night.preset.shikiTheme).toBe("tokyo-night");
  });

  it("applies .dark class and data-* attributes to the root element", () => {
    const classes = new Set<string>();
    const fakeRoot = {
      classList: {
        toggle(name: string, force?: boolean) {
          if (force) classes.add(name);
          else classes.delete(name);
          return classes.has(name);
        },
      },
      dataset: {} as Record<string, string>,
    } as unknown as HTMLElement;

    applyAppearance(
      {
        mode: "dark",
        lightPreset: "warm-paper",
        darkPreset: "nord",
        accent: "emerald",
        fontSize: "comfortable",
      },
      false,
      fakeRoot,
    );
    expect(classes.has("dark")).toBe(true);
    expect(fakeRoot.dataset.theme).toBe("dark");
    expect(fakeRoot.dataset.themePreset).toBe("nord");
    expect(fakeRoot.dataset.themeAccent).toBe("emerald");
    expect(fakeRoot.dataset.fontSize).toBe("comfortable");

    applyAppearance(
      {
        mode: "light",
        lightPreset: "warm-paper",
        darkPreset: "nord",
        accent: "theme",
        fontSize: "compact",
      },
      true,
      fakeRoot,
    );
    expect(classes.has("dark")).toBe(false);
    expect(fakeRoot.dataset.theme).toBe("light");
    expect(fakeRoot.dataset.themePreset).toBe("warm-paper");
    expect(fakeRoot.dataset.themeAccent).toBe("theme");
    expect(fakeRoot.dataset.fontSize).toBe("compact");
  });
});
