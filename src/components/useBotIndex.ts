import { useMemo, useSyncExternalStore } from "react";
import { fetchAllBotThreads, fetchBotIndex, type BotIndexResponse, type BotThreadEntry } from "@/lib/gateway-api";
import { botThreadLabels, type BotThreadLabel } from "@/lib/bot-nav";

/** Fired after something changes bot threads or results (new session, run, reload) so navigation refetches. */
export const BOTS_CHANGED_EVENT = "codex:bots-changed";

export function notifyBotsChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BOTS_CHANGED_EVENT));
}

export interface BotIndexState {
  index: BotIndexResponse | null;
  threads: BotThreadEntry[];
  error: string | null;
  loading: boolean;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e ?? "未知错误"));

/*
 * One module-level store shared by every consumer (sidebar nav, session tags, chat header, bot detail page), so the
 * page issues a single GET /bots/index + /bots/threads pair instead of one per component. Neither endpoint touches
 * the engine on the server. A failed refresh keeps the last good data and reports the error.
 */
const INITIAL: BotIndexState = { index: null, threads: [], error: null, loading: true };
let snapshot: BotIndexState = INITIAL;
let generation = 0;
let inflight = false;
let pending = false; // a change arrived while a request was in flight → fetch again afterwards
let loadedOnce = false;
let listening = false;
const listeners = new Set<() => void>();

function publish(next: BotIndexState) {
  snapshot = next;
  for (const l of [...listeners]) l();
}

function load() {
  if (inflight) {
    pending = true;
    return;
  }
  inflight = true;
  loadedOnce = true;
  const gen = generation;
  void Promise.allSettled([fetchBotIndex(), fetchAllBotThreads()]).then(([idx, thr]) => {
    if (gen !== generation) return; // store was reset meanwhile
    const prev = snapshot;
    const okIndex = idx.status === "fulfilled" && idx.value && Array.isArray(idx.value.bots) ? idx.value : null;
    publish({
      index: okIndex ?? prev.index,
      threads: thr.status === "fulfilled" && Array.isArray(thr.value?.threads) ? thr.value.threads : prev.threads,
      error: okIndex ? null : idx.status === "rejected" ? errorText(idx.reason) : "索引格式不正确",
      loading: false,
    });
    inflight = false;
    if (pending) {
      pending = false;
      load();
    }
  });
}

function onChanged() {
  if (listeners.size > 0) load();
  else loadedOnce = false; // nobody is watching: refetch on the next subscribe
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!listening && typeof window !== "undefined") {
    window.addEventListener(BOTS_CHANGED_EVENT, onChanged);
    listening = true;
  }
  // First consumer after an idle period (or never loaded) refreshes; later ones share the in-flight request.
  if ((!loadedOnce || listeners.size === 1) && !inflight) load();
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => snapshot;

function reload() {
  publish({ ...snapshot, loading: true });
  load();
}

/** Test-only: drop cached data and any in-flight result so each test starts from a cold store. */
export function resetBotIndexStoreForTests() {
  generation += 1;
  snapshot = INITIAL;
  inflight = false;
  pending = false;
  loadedOnce = false;
}

export function useBotIndex() {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(() => ({ ...state, reload }), [state]);
}

/** threadId → {botId, name} for tagging bot sessions; empty until the index loads. */
export function useBotThreadLabels(): Map<string, BotThreadLabel> {
  const { index, threads } = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(() => botThreadLabels(index, threads), [index, threads]);
}
