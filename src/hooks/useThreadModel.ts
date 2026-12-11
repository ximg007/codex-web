import { useCallback, useEffect, useState } from "react";
import { customModelInfo, getModelInfo } from "@/lib/models";

const STORAGE_KEY = "codex-web:thread-models";

export interface ThreadModel {
  model: string;
  modelProvider: string;
}

function readMap(): Record<string, ThreadModel> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, ThreadModel>) : {};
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

  // Load stored preference when threadId changes
  useEffect(() => {
    if (!threadId) {
      setSelectedState(defaultModel);
      return;
    }
    const map = readMap();
    const stored = map[threadId];
    setSelectedState(stored ?? defaultModel);
  }, [threadId, defaultModel.model, defaultModel.modelProvider]);

  const setSelected = useCallback((model: ThreadModel) => {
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
    return raw ? (JSON.parse(raw) as ThreadModel) : null;
  } catch {
    return null;
  }
}

export function writeDefaultModel(model: ThreadModel) {
  try {
    localStorage.setItem(DEFAULT_KEY, JSON.stringify(model));
  } catch {
    // Ignore
  }
}
