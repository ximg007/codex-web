import { afterEach, describe, expect, it, vi } from "vitest";
import { applyMagpieSyncState } from "./magpie-sync";
import type { MagpieSyncState } from "./gateway-api";
import {
  DEFAULT_NEW_THREAD_MODEL,
  applyRuntimeCatalog,
  getDefaultNewThreadModel,
  getKnownModels,
  getModelInfo,
  subscribeModelCatalog,
} from "./models";
import { MAGPIE_MODELS } from "./magpie-models.generated";

const luna = {
  id: "auto/runtime-only",
  label: "Runtime Only",
  group: "auto",
  reasoning: true,
  efforts: ["high"],
  fastTier: null,
  contextWindow: 1000,
  inputModalities: ["text"],
};

function state(enabled: boolean, defaultModel = "auto/runtime-only"): MagpieSyncState {
  const config = { version: 1, enabled, gatewayUrl: "", intervalMinutes: 30, defaultModel };
  return {
    config,
    defaults: config,
    gatewayUrl: "",
    catalog: { models: [luna], groups: [{ id: "auto", label: "Magpie 路由组" }], syncedAt: 1, added: [], removed: [] },
    status: { syncing: false, lastError: null, lastSyncAt: 1, modelCount: 1, defaultModelMissing: false },
    log: [],
  };
}

describe("runtime Magpie catalog", () => {
  afterEach(() => applyRuntimeCatalog(null));

  it("uses the synced catalog and default model while sync is on", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeModelCatalog(listener);
    applyMagpieSyncState(state(true));
    unsubscribe();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getKnownModels().map((entry) => entry.id)).toEqual(["auto/runtime-only"]);
    expect(getModelInfo("auto/runtime-only")?.label).toBe("Runtime Only");
    expect(getDefaultNewThreadModel()).toBe("auto/runtime-only");
  });

  it("falls back to the bundled catalog when sync is off, keeping the default model", () => {
    applyMagpieSyncState(state(false, "auto/gpt-6-luna"));
    expect(getKnownModels()).toHaveLength(MAGPIE_MODELS.length);
    expect(getDefaultNewThreadModel()).toBe("auto/gpt-6-luna");
  });

  it("resets to the bundled default and ignores malformed state", () => {
    applyMagpieSyncState(state(true));
    applyRuntimeCatalog(null);
    applyMagpieSyncState({} as MagpieSyncState);
    expect(getDefaultNewThreadModel()).toBe(DEFAULT_NEW_THREAD_MODEL);
    expect(getKnownModels()).toHaveLength(MAGPIE_MODELS.length);
  });

  it("new threads follow the gateway's stand-in while the default is not listed", () => {
    const base = state(true, "gemini-web/gemini-4-hydrogen");
    applyMagpieSyncState({ ...base, status: { ...base.status, effectiveDefaultModel: "auto/runtime-only" } });
    expect(getDefaultNewThreadModel()).toBe("auto/runtime-only");
  });
});
