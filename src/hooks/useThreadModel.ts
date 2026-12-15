import { useCallback, useEffect, useState } from "react";
import { customModelInfo, getModelInfo, isHiddenModel } from "@/lib/models";

const STORAGE_KEY = "codex-web:thread-models";

export interface ThreadModel {
  model: string;
  modelProvider: string;
}

function readMap(): Record<string, ThreadModel> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, ThreadModel>) : {};
    // Drop preferences that point at delisted models so they never resurface.
    const kept = Object.fromEntries(Object.entries(parsed).filter(([, entry]) => !isHiddenModel(entry?.model)));
    if (Object.keys(kept).length !== Object.keys(parsed).length) writeMap(kept);
    return kept;
  } catch {
    return {};
  }
}

function writeMap(map: Record<string, ThreadModel>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Per-thread model preference.
 *
 * Falls back to the global default model if no preference is stored yet.
 */
export function useThreadModel(
  threadId: string | null,
  defaultModel: ThreadModel,
): {
  selected: ThreadModel;
  setSelected: (model: ThreadModel) => void;
  displayName: string;
} {
  const [selected, setSelectedState] = useState<ThreadModel>(defaultModel);

  // Depend on the primitive fields so a new-but-equal defaultModel object does not re-run the effect
  const { model: defaultModelId, modelProvider: defaultModelProvider } = defaultModel;

  // Load stored preference when threadId changes
  useEffect(() => {
    const fallback: ThreadModel = { model: defaultModelId, modelProvider: defaultModelProvider };
    if (!threadId) {
      setSelectedState(fallback);
      return;
    }
    const map = readMap();
    const stored = map[threadId];
    setSelectedState(stored ?? fallback);
  }, [threadId, defaultModelId, defaultModelProvider]);

  const setSelected = useCallback((model: ThreadModel) => {
    if (isHiddenModel(model.model)) return;
    setSelectedState(model);
    if (!threadId) return;
    const map = readMap();
    map[threadId] = model;
    writeMap(map);
  }, [threadId]);

  const known = getModelInfo(selected.model);
  const displayName = known?.label ?? customModelInfo(selected.model).label;

  return { selected, setSelected, displayName };
}

/**
 * Store the default/global model preference (used for new threads).
 */
const DEFAULT_KEY = "codex-web:default-model";

export function readDefaultModel(): ThreadModel | null {
  try {
    const raw = localStorage.getItem(DEFAULT_KEY);
    const parsed = raw ? (JSON.parse(raw) as ThreadModel) : null;
    if (parsed && isHiddenModel(parsed.model)) {
      localStorage.removeItem(DEFAULT_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeDefaultModel(model: ThreadModel) {
  if (isHiddenModel(model.model)) return;
  try {
    localStorage.setItem(DEFAULT_KEY, JSON.stringify(model));
  } catch {
    // Ignore
  }
}
