import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  DEFAULT_THEME,
  THEMES,
  THEME_GROUPS,
  THEME_STORAGE_KEY,
  applyTheme,
  getStoredTheme,
  getThemeOption,
  isThemeId,
  nextTheme,
} from "./theme";

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

describe("theme", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createMemoryStorage());
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.themeMode;
  });

  it("exposes the 5 Chinese aesthetic themes and 4 classic themes with ink-wash-paper as default", () => {
    expect(THEMES.map((item) => item.id)).toEqual([
      "ink-wash-paper",
      "celadon-jade",
      "azurite-mist",
      "cinnabar-blossom",
      "pine-ink-celadon",
      "warm-charcoal",
      "obsidian-teal",
      "amber-espresso",
      "warm-paper",
    ]);
    expect(THEME_GROUPS.map((group) => group.id)).toEqual(["chinese", "classic"]);
    expect(THEMES.filter((item) => item.group === "chinese")).toHaveLength(5);
    expect(DEFAULT_THEME).toBe("ink-wash-paper");
    expect(getStoredTheme()).toBe("ink-wash-paper");
  });

  it("validates theme ids and falls back on invalid storage values", () => {
    expect(isThemeId("ink-wash-paper")).toBe(true);
    expect(isThemeId("celadon-jade")).toBe(true);
    expect(isThemeId("azurite-mist")).toBe(true);
    expect(isThemeId("cinnabar-blossom")).toBe(true);
    expect(isThemeId("pine-ink-celadon")).toBe(true);
    expect(isThemeId("warm-paper")).toBe(true);
    expect(isThemeId("unknown-theme")).toBe(false);
    localStorage.setItem(THEME_STORAGE_KEY, "invalid-value");
    expect(getStoredTheme()).toBe(DEFAULT_THEME);
  });

  it("applies dataset theme, themeMode, and persists selection", () => {
    applyTheme("celadon-jade");
    expect(document.documentElement.dataset.theme).toBe("celadon-jade");
    expect(document.documentElement.dataset.themeMode).toBe("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("celadon-jade");
    expect(getStoredTheme()).toBe("celadon-jade");
    expect(getThemeOption("pine-ink-celadon").mode).toBe("dark");

    applyTheme("pine-ink-celadon");
    expect(document.documentElement.dataset.themeMode).toBe("dark");
  });

  it("cycles cleanly through all 9 themes", () => {
    expect(nextTheme("ink-wash-paper")).toBe("celadon-jade");
    expect(nextTheme("celadon-jade")).toBe("azurite-mist");
    expect(nextTheme("azurite-mist")).toBe("cinnabar-blossom");
    expect(nextTheme("cinnabar-blossom")).toBe("pine-ink-celadon");
    expect(nextTheme("pine-ink-celadon")).toBe("warm-charcoal");
    expect(nextTheme("warm-charcoal")).toBe("obsidian-teal");
    expect(nextTheme("obsidian-teal")).toBe("amber-espresso");
    expect(nextTheme("amber-espresso")).toBe("warm-paper");
    expect(nextTheme("warm-paper")).toBe("ink-wash-paper");
  });
});
