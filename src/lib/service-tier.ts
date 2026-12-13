import type { Model } from "./types";

export interface FastServiceTier {
  id: string;
  name: string;
  description: string;
}

const FAST_TIER_IDS = new Set(["fast", "priority"]);
const FAST_MODE_STORAGE_KEY = "codex-web:fast-mode";

export const LOGICAL_FAST_TIER = "fast";

export function fastServiceTier(
  model: Pick<Model, "serviceTiers" | "additionalSpeedTiers"> | null | undefined,
): FastServiceTier | null {
  const tiers = model?.serviceTiers ?? [];
  const named = tiers.find(
    (tier) => FAST_TIER_IDS.has(tier.id) || tier.name.trim().toLowerCase() === "fast",
  );
  if (named) {
    return {
      id: named.id,
      name: named.name.trim() || "Fast",
      description: named.description,
    };
  }
  if ((model?.additionalSpeedTiers ?? []).includes("fast")) {
    return { id: "fast", name: "Fast", description: "" };
  }
  return null;
}

export function isFastTierId(tier: string | null | undefined): boolean {
  return typeof tier === "string" && FAST_TIER_IDS.has(tier);
}

export function formatServiceTierLabel(tier: string | null | undefined): string {
  if (!tier || tier === "default") return "标准";
  if (isFastTierId(tier)) return "Fast";
  return tier;
}

function readFastModeMap(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(FAST_MODE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const map: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "boolean") map[key] = value;
    }
    return map;
  } catch {
    return {};
  }
}

export function readStoredFastMode(modelId: string): boolean | null {
  if (!modelId) return null;
  const value = readFastModeMap()[modelId];
  return typeof value === "boolean" ? value : null;
}

export function writeStoredFastMode(modelId: string, enabled: boolean): void {
  if (!modelId) return;
  try {
    const map = readFastModeMap();
    map[modelId] = enabled;
    localStorage.setItem(FAST_MODE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // localStorage unavailable
  }
}
