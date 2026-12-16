import { useCallback, useEffect, useState } from "react";
import { fetchAllBotThreads, fetchBotIndex, type BotIndexResponse, type BotThreadEntry } from "@/lib/gateway-api";

/** Fired after something changes bot threads or results (new session, run, reload) so navigation refetches. */
export const BOTS_CHANGED_EVENT = "codex:bots-changed";

export function notifyBotsChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BOTS_CHANGED_EVENT));
}

interface BotIndexState {
  index: BotIndexResponse | null;
  threads: BotThreadEntry[];
  error: string | null;
  loading: boolean;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e ?? "未知错误"));

/**
 * Cheap navigation data: GET /bots/index + /bots/threads (no engine calls on the server). A failed refresh keeps the
 * last good data and reports the error; the thread map is best-effort (it only feeds unread dots).
 */
export function useBotIndex() {
  const [state, setState] = useState<BotIndexState>({ index: null, threads: [], error: null, loading: true });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.allSettled([fetchBotIndex(controller.signal), fetchAllBotThreads(controller.signal)]).then(([idx, thr]) => {
      if (controller.signal.aborted) return;
      setState((prev) => {
        const okIndex = idx.status === "fulfilled" && idx.value && Array.isArray(idx.value.bots) ? idx.value : null;
        return {
          index: okIndex ?? prev.index,
          threads: thr.status === "fulfilled" && Array.isArray(thr.value?.threads) ? thr.value.threads : prev.threads,
          error: okIndex ? null : idx.status === "rejected" ? errorText(idx.reason) : "索引格式不正确",
          loading: false,
        };
      });
    });
    return () => controller.abort();
  }, [nonce]);

  useEffect(() => {
    const bump = () => setNonce((n) => n + 1);
    window.addEventListener(BOTS_CHANGED_EVENT, bump);
    return () => window.removeEventListener(BOTS_CHANGED_EVENT, bump);
  }, []);

  const reload = useCallback(() => {
    setState((s) => ({ ...s, loading: true }));
    setNonce((n) => n + 1);
  }, []);

  return { ...state, reload };
}
