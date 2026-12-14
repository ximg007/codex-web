import { useSyncExternalStore } from "react";
import { fetchMagpieSync, type MagpieSyncState } from "./gateway-api";
import { applyRuntimeCatalog, getModelCatalogVersion, subscribeModelCatalog } from "./models";

let lastAppliedKey: string | null = null;
let lastAppliedVersion = -1;

/** Apply the gateway's Magpie sync state to the model catalog and the new-thread default. */
export function applyMagpieSyncState(state: MagpieSyncState | null | undefined): void {
  if (!state?.config) return;
  // Polling re-reads the same state; only bump the catalog version on a real change.
  const key = JSON.stringify([
    state.config.enabled,
    state.config.defaultModel,
    state.catalog?.models ?? [],
    state.catalog?.groups ?? [],
  ]);
  if (key === lastAppliedKey && getModelCatalogVersion() === lastAppliedVersion) return;
  applyRuntimeCatalog(state.config.enabled ? state.catalog : null, state.config.defaultModel);
  lastAppliedKey = key;
  lastAppliedVersion = getModelCatalogVersion();
}

/** Load once at startup. Failures keep the bundled catalog. */
export async function loadMagpieSync(signal?: AbortSignal): Promise<void> {
  try {
    applyMagpieSyncState(await fetchMagpieSync(signal));
  } catch {
    // gateway unreachable: the bundled snapshot stays in place
  }
}

/** Re-render when the runtime catalog or default model changes. */
export function useModelCatalogVersion(): number {
  return useSyncExternalStore(subscribeModelCatalog, getModelCatalogVersion, getModelCatalogVersion);
}
