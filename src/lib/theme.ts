export type ThemeId =
  | "ink-wash-paper"
  | "celadon-jade"
  | "azurite-mist"
  | "cinnabar-blossom"
  | "pine-ink-celadon"
  | "warm-charcoal"
  | "obsidian-teal"
  | "amber-espresso"
  | "warm-paper";

export type ThemeGroup = "chinese" | "classic";

export interface ThemeOption {
  id: ThemeId;
  label: string;
  group: ThemeGroup;
  elements: string;
  mode: "dark" | "light";
  swatchBg: string;
  swatchAccent: string;
  swatchSecondary: string;
}

export const THEME_GROUPS: readonly { id: ThemeGroup; label: string }[] = [
  { id: "chinese", label: "国风雅韵" },
  { id: "classic", label: "经典主题" },
] as const;

export const THEME_STORAGE_KEY = "codex-theme";
export const DEFAULT_THEME: ThemeId = "ink-wash-paper";

export const THEMES: readonly ThemeOption[] = [
  {
    id: "ink-wash-paper",
    label: "水墨丹青",
    group: "chinese",
    elements: "宣纸 · 松烟 · 朱砂印",
    mode: "light",
    swatchBg: "#f6f4ef",
    swatchAccent: "#b83b2a",
    swatchSecondary: "#2c3539",
  },
  {
    id: "celadon-jade",
    label: "青瓷玉白",
    group: "chinese",
    elements: "青瓷 · 玉白 · 松烟黛",
    mode: "light",
    swatchBg: "#f4f0e8",
    swatchAccent: "#1e7863",
    swatchSecondary: "#89b8a8",
  },
  {
    id: "azurite-mist",
    label: "石青宣纸",
    group: "chinese",
    elements: "石青 · 月白 · 朱砂",
    mode: "light",
    swatchBg: "#f4f7fa",
    swatchAccent: "#1e40af",
    swatchSecondary: "#c41e3a",
  },
  {
    id: "cinnabar-blossom",
    label: "朱砂海棠",
    group: "chinese",
    elements: "朱砂 · 胭脂 · 秋茶",
    mode: "light",
    swatchBg: "#faf6f2",
    swatchAccent: "#c41e3a",
    swatchSecondary: "#d8a6a6",
  },
  {
    id: "pine-ink-celadon",
    label: "松烟青瓷",
    group: "chinese",
    elements: "松烟黛 · 青瓷 · 赤金",
    mode: "dark",
    swatchBg: "#12181e",
    swatchAccent: "#89c9b4",
    swatchSecondary: "#d4af37",
  },
  {
    id: "warm-charcoal",
    label: "暖炭陶土",
    group: "classic",
    elements: "深炭 · 陶土橙",
    mode: "dark",
    swatchBg: "#1b1916",
    swatchAccent: "#d97757",
    swatchSecondary: "#e5b567",
  },
  {
    id: "obsidian-teal",
    label: "曜石极简",
    group: "classic",
    elements: "曜石 · 青碧",
    mode: "dark",
    swatchBg: "#111114",
    swatchAccent: "#2dd4bf",
    swatchSecondary: "#60a5fa",
  },
  {
    id: "amber-espresso",
    label: "琥珀咖啡",
    group: "classic",
    elements: "深烘 · 琥珀金",
    mode: "dark",
    swatchBg: "#1e1815",
    swatchAccent: "#eab354",
    swatchSecondary: "#8ec07c",
  },
  {
    id: "warm-paper",
    label: "羊皮暖白",
    group: "classic",
    elements: "暖纸 · 赭石",
    mode: "light",
    swatchBg: "#f8f6f1",
    swatchAccent: "#c25937",
    swatchSecondary: "#4a6fa5",
  },
] as const;

const THEME_ID_SET = new Set<string>(THEMES.map((item) => item.id));

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEME_ID_SET.has(value);
}

export function getThemeOption(theme: ThemeId): ThemeOption {
  return THEMES.find((item) => item.id === theme) ?? THEMES.find((item) => item.id === DEFAULT_THEME)!;
}

export function getStoredTheme(): ThemeId {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeId(saved)) {
      return saved;
    }
  } catch {
    // localStorage unavailable
  }
  return DEFAULT_THEME;
}

export function applyTheme(theme: ThemeId): void {
  const resolved = isThemeId(theme) ? theme : DEFAULT_THEME;
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themeMode = getThemeOption(resolved).mode;
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, resolved);
  } catch {
    // localStorage unavailable
  }
}

export function nextTheme(current: ThemeId): ThemeId {
  const index = THEMES.findIndex((item) => item.id === current);
  if (index === -1) return DEFAULT_THEME;
  return THEMES[(index + 1) % THEMES.length].id;
}
