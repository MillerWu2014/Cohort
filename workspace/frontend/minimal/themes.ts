import { readPreference, remember } from "./helpers";

export type AppearanceMode = "light" | "dark" | "system";
export type ThemeTone = "light" | "dark";

export type LightThemeId =
  | "default-light"
  | "github-light"
  | "warm-paper"
  | "catppuccin-latte";

export type DarkThemeId =
  | "default-dark"
  | "github-dark"
  | "tokyo-night"
  | "nord";

export type ThemePresetId = LightThemeId | DarkThemeId;

export type AccentPresetId =
  | "theme"
  | "blue"
  | "emerald"
  | "violet"
  | "amber"
  | "rose"
  | "graphite";

export type FontSizePreset = "compact" | "default" | "comfortable";

export interface AppearanceSettings {
  mode: AppearanceMode;
  lightPreset: LightThemeId;
  darkPreset: DarkThemeId;
  accent: AccentPresetId;
  fontSize: FontSizePreset;
}

export interface ThemePreset {
  id: ThemePresetId;
  tone: ThemeTone;
  label: string;
  description: string;
  shikiTheme: string;
  preview: {
    paper: string;
    rail: string;
    surface: string;
    line: string;
    ink: string;
    accent: string;
  };
}

export interface AccentPreset {
  id: AccentPresetId;
  label: string;
  swatch: string | null;
}

export interface FontSizeOption {
  id: FontSizePreset;
  label: string;
  px: number;
}

export const THEME_MODE_KEY = "oa:minimal:theme";
export const LIGHT_PRESET_KEY = "oa:minimal:theme:light";
export const DARK_PRESET_KEY = "oa:minimal:theme:dark";
export const ACCENT_KEY = "oa:minimal:theme:accent";
export const FONT_SIZE_KEY = "oa:minimal:theme:font-size";

export const LIGHT_THEMES: readonly ThemePreset[] = [
  {
    id: "default-light",
    tone: "light",
    label: "AgentTeams 默认",
    description: "暖白极简",
    shikiTheme: "github-light",
    preview: {
      paper: "#ffffff",
      rail: "#f7f3f2",
      surface: "#f1eded",
      line: "#e7e4e4",
      ink: "#1c1b1c",
      accent: "#18181b",
    },
  },
  {
    id: "github-light",
    tone: "light",
    label: "GitHub Light",
    description: "清爽工程",
    shikiTheme: "github-light",
    preview: {
      paper: "#ffffff",
      rail: "#f6f8fa",
      surface: "#eff2f5",
      line: "#d0d7de",
      ink: "#1f2328",
      accent: "#0969da",
    },
  },
  {
    id: "warm-paper",
    tone: "light",
    label: "暖纸护眼",
    description: "柔和米白",
    shikiTheme: "solarized-light",
    preview: {
      paper: "#fbf8f1",
      rail: "#f3ede0",
      surface: "#eae2d2",
      line: "#ddd2be",
      ink: "#2c261f",
      accent: "#b45309",
    },
  },
  {
    id: "catppuccin-latte",
    tone: "light",
    label: "Catppuccin Latte",
    description: "柔光粉彩",
    shikiTheme: "catppuccin-latte",
    preview: {
      paper: "#eff1f5",
      rail: "#e6e9ef",
      surface: "#dce0e8",
      line: "#bcc0cc",
      ink: "#4c4f69",
      accent: "#1e66f5",
    },
  },
];

export const DARK_THEMES: readonly ThemePreset[] = [
  {
    id: "default-dark",
    tone: "dark",
    label: "AgentTeams 深色",
    description: "暖炭黑极简",
    shikiTheme: "github-dark",
    preview: {
      paper: "#141313",
      rail: "#1c1b1c",
      surface: "#242224",
      line: "#343134",
      ink: "#e5e2e1",
      accent: "#e5e2e1",
    },
  },
  {
    id: "github-dark",
    tone: "dark",
    label: "GitHub Dark",
    description: "经典深蓝灰",
    shikiTheme: "github-dark",
    preview: {
      paper: "#0d1117",
      rail: "#161b22",
      surface: "#21262d",
      line: "#30363d",
      ink: "#e6edf3",
      accent: "#2f81f7",
    },
  },
  {
    id: "tokyo-night",
    tone: "dark",
    label: "Tokyo Night",
    description: "深夜靛蓝",
    shikiTheme: "tokyo-night",
    preview: {
      paper: "#1a1b26",
      rail: "#16161e",
      surface: "#24283b",
      line: "#292e42",
      ink: "#c0caf5",
      accent: "#7aa2f7",
    },
  },
  {
    id: "nord",
    tone: "dark",
    label: "Nord",
    description: "北欧冰灰",
    shikiTheme: "nord",
    preview: {
      paper: "#2e3440",
      rail: "#272c36",
      surface: "#3b4252",
      line: "#434c5e",
      ink: "#eceff4",
      accent: "#88c0d0",
    },
  },
];

export const THEME_PRESETS: readonly ThemePreset[] = [
  ...LIGHT_THEMES,
  ...DARK_THEMES,
];

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: "theme", label: "跟随主题", swatch: null },
  { id: "blue", label: "钴蓝", swatch: "#2563eb" },
  { id: "emerald", label: "翠绿", swatch: "#10b981" },
  { id: "violet", label: "紫罗兰", swatch: "#7c3aed" },
  { id: "amber", label: "琥珀", swatch: "#d97706" },
  { id: "rose", label: "玫瑰红", swatch: "#e11d48" },
  { id: "graphite", label: "石墨", swatch: "#52525b" },
];

export const FONT_SIZE_PRESETS: readonly FontSizeOption[] = [
  { id: "compact", label: "紧凑", px: 13 },
  { id: "default", label: "标准", px: 14 },
  { id: "comfortable", label: "舒适", px: 15 },
];

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  mode: "system",
  lightPreset: "default-light",
  darkPreset: "default-dark",
  accent: "theme",
  fontSize: "default",
};

const MODE_SET = new Set<string>(["light", "dark", "system"]);
const LIGHT_SET = new Set<string>(LIGHT_THEMES.map((t) => t.id));
const DARK_SET = new Set<string>(DARK_THEMES.map((t) => t.id));
const ACCENT_SET = new Set<string>(ACCENT_PRESETS.map((a) => a.id));
const FONT_SIZE_SET = new Set<string>(FONT_SIZE_PRESETS.map((f) => f.id));

export function normalizeAppearanceMode(value: string): AppearanceMode {
  return MODE_SET.has(value)
    ? (value as AppearanceMode)
    : DEFAULT_APPEARANCE.mode;
}

export function normalizeLightThemeId(value: string): LightThemeId {
  return LIGHT_SET.has(value)
    ? (value as LightThemeId)
    : DEFAULT_APPEARANCE.lightPreset;
}

export function normalizeDarkThemeId(value: string): DarkThemeId {
  return DARK_SET.has(value)
    ? (value as DarkThemeId)
    : DEFAULT_APPEARANCE.darkPreset;
}

export function normalizeAccentPresetId(value: string): AccentPresetId {
  return ACCENT_SET.has(value)
    ? (value as AccentPresetId)
    : DEFAULT_APPEARANCE.accent;
}

export function normalizeFontSizePreset(value: string): FontSizePreset {
  return FONT_SIZE_SET.has(value)
    ? (value as FontSizePreset)
    : DEFAULT_APPEARANCE.fontSize;
}

export function readAppearanceSettings(): AppearanceSettings {
  return {
    mode: normalizeAppearanceMode(
      readPreference(THEME_MODE_KEY, DEFAULT_APPEARANCE.mode),
    ),
    lightPreset: normalizeLightThemeId(
      readPreference(LIGHT_PRESET_KEY, DEFAULT_APPEARANCE.lightPreset),
    ),
    darkPreset: normalizeDarkThemeId(
      readPreference(DARK_PRESET_KEY, DEFAULT_APPEARANCE.darkPreset),
    ),
    accent: normalizeAccentPresetId(
      readPreference(ACCENT_KEY, DEFAULT_APPEARANCE.accent),
    ),
    fontSize: normalizeFontSizePreset(
      readPreference(FONT_SIZE_KEY, DEFAULT_APPEARANCE.fontSize),
    ),
  };
}

export function saveAppearanceSettings(settings: AppearanceSettings) {
  remember(THEME_MODE_KEY, settings.mode);
  remember(LIGHT_PRESET_KEY, settings.lightPreset);
  remember(DARK_PRESET_KEY, settings.darkPreset);
  remember(ACCENT_KEY, settings.accent);
  remember(FONT_SIZE_KEY, settings.fontSize);
}

export function resolveAppearance(
  settings: AppearanceSettings,
  prefersDark: boolean,
) {
  const tone: ThemeTone =
    settings.mode === "dark" || (settings.mode === "system" && prefersDark)
      ? "dark"
      : "light";
  const presetId: ThemePresetId =
    tone === "dark" ? settings.darkPreset : settings.lightPreset;
  const preset =
    THEME_PRESETS.find((item) => item.id === presetId) || THEME_PRESETS[0];
  return {
    tone,
    presetId,
    preset,
    accent: settings.accent,
    fontSize: settings.fontSize,
  };
}

export function applyAppearance(
  settings: AppearanceSettings,
  prefersDark: boolean,
  root?: HTMLElement | null,
) {
  const resolved = resolveAppearance(settings, prefersDark);
  const el =
    root ??
    (typeof document !== "undefined" ? document.documentElement : null);
  if (el) {
    el.classList.toggle("dark", resolved.tone === "dark");
    el.dataset.theme = resolved.tone;
    el.dataset.themePreset = resolved.presetId;
    el.dataset.themeAccent = resolved.accent;
    el.dataset.fontSize = resolved.fontSize;
  }
  return resolved;
}

export function systemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function")
    return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}
