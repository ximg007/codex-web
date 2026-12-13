import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fastServiceTier,
  formatServiceTierLabel,
  isFastTierId,
  readStoredFastMode,
  writeStoredFastMode,
} from "./service-tier";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fastServiceTier", () => {
  it("uses the catalog Fast tier id", () => {
    expect(
      fastServiceTier({
        serviceTiers: [
          { id: "priority", name: "Fast", description: "1.5x speed, increased usage" },
        ],
        additionalSpeedTiers: ["fast"],
      }),
    ).toEqual({
      id: "priority",
      name: "Fast",
      description: "1.5x speed, increased usage",
    });
  });

  it("falls back to the deprecated speed tier", () => {
    expect(
      fastServiceTier({
        serviceTiers: [],
        additionalSpeedTiers: ["fast"],
      }),
    ).toEqual({ id: "fast", name: "Fast", description: "" });
  });

  it("returns null when the model has no fast tier", () => {
    expect(fastServiceTier({ serviceTiers: [], additionalSpeedTiers: [] })).toBeNull();
  });
});

describe("service tier labels", () => {
  it("recognizes Fast ids and formats them", () => {
    expect(isFastTierId("priority")).toBe(true);
    expect(isFastTierId("fast")).toBe(true);
    expect(isFastTierId("default")).toBe(false);
    expect(formatServiceTierLabel("priority")).toBe("Fast");
    expect(formatServiceTierLabel(null)).toBe("标准");
  });
});

describe("stored fast mode", () => {
  it("remembers the choice per model", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    });
    expect(readStoredFastMode("cursor/grok-4.7@500k")).toBeNull();
    writeStoredFastMode("cursor/grok-4.7@500k", true);
    expect(readStoredFastMode("cursor/grok-4.7@500k")).toBe(true);
    writeStoredFastMode("cursor/grok-4.7@500k", false);
    expect(readStoredFastMode("cursor/grok-4.7@500k")).toBe(false);
  });
});
