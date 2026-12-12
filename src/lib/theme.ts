export type ThemeId =
  | "warm-charcoal"
  | "obsidian-teal"
  | "amber-espresso"
  | "warm-paper";

export interface ThemeOption {
  id: ThemeId;
  label: string;
  mode: "dark" | "light";
  swatchBg: string;
  swatchAccent: string;
}

export const THEME_STORAGE_KEY = "codex-theme";
export const DEFAULT_THEME: ThemeId = "warm-charcoal";

export const THEMES: readonly ThemeOption[] = [
  {
    id: "warm-charcoal",
    label: "暖炭陶土",
    mode: "dark",
    swatchBg: "#1b1916",
    swatchAccent: "#d97757",
  },
  {
    id: "obsidian-teal",
    label: "曜石极简",
    mode: "dark",
    swatchBg: "#111114",
    swatchAccent: "#2dd4bf",
  },
  {
    id: "amber-espresso",
    label: "琥珀咖啡",
    mode: "dark",
    swatchBg: "#1e1815",
    swatchAccent: "#eab354",
  },
  {
    id: "warm-paper",
    label: "羊皮暖白",
    mode: "light",
    swatchBg: "#f8f6f1",
    swatchAccent: "#c25937",
  },
] as const;

const THEME_ID_SET = new Set<string>(THEMES.map((item) => item.id));

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEME_ID_SET.has(value);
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
