import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  DEFAULT_THEME,
  THEMES,
  THEME_STORAGE_KEY,
  applyTheme,
  getStoredTheme,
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
  });

  it("exposes the 4 configured themes with warm-charcoal as default", () => {
    expect(THEMES.map((item) => item.id)).toEqual([
      "warm-charcoal",
      "obsidian-teal",
      "amber-espresso",
      "warm-paper",
    ]);
    expect(DEFAULT_THEME).toBe("warm-charcoal");
    expect(getStoredTheme()).toBe("warm-charcoal");
  });

  it("validates theme ids and falls back on invalid storage values", () => {
    expect(isThemeId("warm-paper")).toBe(true);
    expect(isThemeId("unknown-theme")).toBe(false);
    localStorage.setItem(THEME_STORAGE_KEY, "invalid-value");
    expect(getStoredTheme()).toBe(DEFAULT_THEME);
  });

  it("applies dataset attribute and persists selection", () => {
    applyTheme("warm-paper");
    expect(document.documentElement.dataset.theme).toBe("warm-paper");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("warm-paper");
    expect(getStoredTheme()).toBe("warm-paper");
  });

  it("cycles cleanly through all 4 themes", () => {
    expect(nextTheme("warm-charcoal")).toBe("obsidian-teal");
    expect(nextTheme("obsidian-teal")).toBe("amber-espresso");
    expect(nextTheme("amber-espresso")).toBe("warm-paper");
    expect(nextTheme("warm-paper")).toBe("warm-charcoal");
  });
});
