import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import {
  dequeueSubmission,
  enqueueSubmission,
  prependQueuedSubmission,
  updateQueuedSubmission,
  type QueuedPrompt,
  type ThreadViewState,
} from "@/lib/thread-reducer";
import type { UserInput } from "@/lib/types";
import type { CodexClient } from "@/lib/codex-client";
import {
  areQueuedPromptsEqual,
  createMonotonicDebouncer,
} from "@/lib/state-sync-batcher";

const QUEUE_SYNC_DEBOUNCE_MS = 50;

export function useThreadQueue({
  client,
  state,
  setState,
  readOnlyMode,
  sendOrSteerMessage,
  syncDebounceMs = QUEUE_SYNC_DEBOUNCE_MS,
}: {
  client?: CodexClient;
  state: ThreadViewState;
  setState: Dispatch<SetStateAction<ThreadViewState>>;
  readOnlyMode: boolean;
  sendOrSteerMessage: (text: string, inputItems: UserInput[]) => Promise<boolean>;
  syncDebounceMs?: number;
}) {
  const prevTurnActiveRef = useRef(false);
  const flushingQueueRef = useRef(false);
  const gatewayQueueActiveRef = useRef(false);
  const activeThreadIdRef = useRef<string | null>(state.threadId);
  activeThreadIdRef.current = state.threadId;

  // Hydrate durable server-side queue from codex-gateway when switching/reopening threads
  useEffect(() => {
    const threadId = state.threadId;
    if (!client || !threadId) {
      gatewayQueueActiveRef.current = false;
      return;
    }
    let cancelled = false;
    const debouncer = createMonotonicDebouncer({
      delayMs: syncDebounceMs,
      onRun: (seq) => {
        client
          .listGatewayQueue(threadId)
          .then((res) => {
            if (cancelled || !debouncer.isCurrent(seq) || !Array.isArray(res?.items)) return;
            gatewayQueueActiveRef.current = true;
            const hydrated: QueuedPrompt[] = res.items
              .filter((item) => item.status === "pending")
              .map((item) => {
                const input = Array.isArray(item.payload?.input) ? item.payload.input : [];
                const fallbackText = input
                  .map((part) => (part.type === "text" ? part.text : ""))
                  .filter(Boolean)
                  .join("\n");
                return {
                  id: item.id,
                  displayText: item.payload?.displayText || fallbackText || "(queued prompt)",
                  input,
                  createdAtMs: item.createdAt || Date.now(),
                };
              });
            setState((prev) => {
              if (prev.threadId !== threadId) return prev;
              if (areQueuedPromptsEqual(prev.queuedSubmissions, hydrated)) return prev;
              return { ...prev, queuedSubmissions: hydrated };
            });
          })
          .catch(() => {
            // Direct raw app-server without gateway: gracefully keep local in-memory queue
            if (!cancelled && debouncer.isCurrent(seq)) {
              gatewayQueueActiveRef.current = false;
            }
          });
      },
    });

    debouncer.runNow();
    const unsub = client.onNotification((method, params) => {
      if (
        method === "gateway/queueUpdated" ||
        method === "gateway/queueDispatched" ||
        method === "turn/completed"
      ) {
        const notifThreadId =
          params && typeof params === "object" && "threadId" in params
            ? (params as { threadId?: string }).threadId
            : undefined;
        if (!notifThreadId || notifThreadId === threadId) {
          debouncer.schedule();
        }
      }
    });
    return () => {
      cancelled = true;
      debouncer.cancel();
      unsub();
    };
  }, [client, state.threadId, setState, syncDebounceMs]);

  const handleQueueMessage = useCallback(
    (parts: UserInput[], displayText: string) => {
      const targetThreadId = state.threadId;
      const localId = `queue-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const prompt: QueuedPrompt = {
        id: localId,
        displayText,
        input: parts,
        createdAtMs: Date.now(),
      };
      setState((prev) => enqueueSubmission(prev, prompt));
      if (client && targetThreadId && gatewayQueueActiveRef.current) {
        void client
          .enqueueGatewaySubmission({
            threadId: targetThreadId,
            idempotencyKey: localId,
            payload: { input: parts, displayText },
            mode: "queue",
          })
          .then((res) => {
            if (
              activeThreadIdRef.current === targetThreadId &&
              res?.record?.id &&
              res.record.id !== localId
            ) {
              setState((prev) => {
                if (prev.threadId !== targetThreadId) return prev;
                return {
                  ...prev,
                  queuedSubmissions: prev.queuedSubmissions.map((item) =>
                    item.id === localId ? { ...item, id: res.record!.id } : item,
                  ),
                };
              });
            }
          })
          .catch(() => {
            // Keep optimistic local item if gateway call fails
          });
      }
    },
    [client, state.threadId, setState],
  );

  const handlePromoteQueuedToSteer = useCallback(
    async (item: QueuedPrompt) => {
      const targetThreadId = state.threadId;
      if (!targetThreadId || !state.turnActive || !state.activeTurnId) return;
      setState((prev) => dequeueSubmission(prev, item.id));
      if (client && gatewayQueueActiveRef.current) {
        void client.removeGatewayQueueItem(item.id).catch(() => {});
      }
      const ok = await sendOrSteerMessage(item.displayText, item.input);
      if (!ok && activeThreadIdRef.current === targetThreadId) {
        setState((prev) =>
          prev.threadId === targetThreadId ? prependQueuedSubmission(prev, item) : prev,
        );
      }
    },
    [client, state.threadId, state.turnActive, state.activeTurnId, setState, sendOrSteerMessage],
  );

  const handleDispatchNextQueued = useCallback(async () => {
    const targetThreadId = state.threadId;
    const next = state.queuedSubmissions[0] ?? null;
    if (!targetThreadId || state.turnActive || readOnlyMode || !next || flushingQueueRef.current) {
      return;
    }
    flushingQueueRef.current = true;
    setState((prev) =>
      prev.threadId === targetThreadId ? dequeueSubmission(prev, next.id) : prev,
    );
    if (client && gatewayQueueActiveRef.current) {
      void client.removeGatewayQueueItem(next.id).catch(() => {});
    }
    try {
      const ok = await sendOrSteerMessage(next.displayText, next.input);
      if (!ok && activeThreadIdRef.current === targetThreadId) {
        setState((prev) =>
          prev.threadId === targetThreadId ? prependQueuedSubmission(prev, next) : prev,
        );
      }
    } finally {
      flushingQueueRef.current = false;
    }
  }, [
    client,
    state.threadId,
    state.turnActive,
    state.queuedSubmissions,
    readOnlyMode,
    setState,
    sendOrSteerMessage,
  ]);

  const handleEditQueued = useCallback(
    (id: string, nextText: string) => {
      setState((prev) => updateQueuedSubmission(prev, id, nextText));
    },
    [setState],
  );

  const handleRemoveQueued = useCallback(
    (id: string) => {
      setState((prev) => dequeueSubmission(prev, id));
      if (client && gatewayQueueActiveRef.current) {
        void client.removeGatewayQueueItem(id).catch(() => {});
      }
    },
    [client, setState],
  );

  useEffect(() => {
    const wasActive = prevTurnActiveRef.current;
    prevTurnActiveRef.current = state.turnActive;
    // When codex-gateway owns the durable queue, gateway auto-drains on turn/completed
    // (avoiding duplicate dispatch across tabs). Local flush remains active as fallback.
    if (gatewayQueueActiveRef.current) return;
    if (
      wasActive &&
      !state.turnActive &&
      !state.lastTurnFailed &&
      !readOnlyMode &&
      state.pendingRequests.length === 0 &&
      state.queuedSubmissions.length > 0 &&
      !flushingQueueRef.current
    ) {
      const next = state.queuedSubmissions[0];
      if (!next) return;
      flushingQueueRef.current = true;
      const targetThreadId = state.threadId;
      setState((prev) =>
        prev.threadId === targetThreadId ? dequeueSubmission(prev, next.id) : prev,
      );
      Promise.resolve(sendOrSteerMessage(next.displayText, next.input))
        .then((ok) => {
          if (!ok && activeThreadIdRef.current === targetThreadId) {
            setState((prev) =>
              prev.threadId === targetThreadId ? prependQueuedSubmission(prev, next) : prev,
            );
          }
        })
        .finally(() => {
          flushingQueueRef.current = false;
        });
    }
  }, [
    state.threadId,
    state.turnActive,
    state.lastTurnFailed,
    state.pendingRequests.length,
    state.queuedSubmissions,
    readOnlyMode,
    setState,
    sendOrSteerMessage,
  ]);

  return {
    handleQueueMessage,
    handlePromoteQueuedToSteer,
    handleDispatchNextQueued,
    handleEditQueued,
    handleRemoveQueued,
  };
}
