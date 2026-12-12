import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import {
  dequeueSubmission,
  enqueueSubmission,
  popNextQueuedSubmission,
  prependQueuedSubmission,
  updateQueuedSubmission,
  type QueuedPrompt,
  type ThreadViewState,
} from "@/lib/thread-reducer";
import type { UserInput } from "@/lib/types";
import type { CodexClient } from "@/lib/codex-client";

export function useThreadQueue({
  client,
  state,
  setState,
  readOnlyMode,
  sendOrSteerMessage,
}: {
  client?: CodexClient;
  state: ThreadViewState;
  setState: Dispatch<SetStateAction<ThreadViewState>>;
  readOnlyMode: boolean;
  sendOrSteerMessage: (text: string, inputItems: UserInput[]) => Promise<boolean>;
}) {
  const prevTurnActiveRef = useRef(false);
  const flushingQueueRef = useRef(false);
  const gatewayQueueActiveRef = useRef(false);

  // Hydrate durable server-side queue from codex-gateway when switching/reopening threads
  useEffect(() => {
    const threadId = state.threadId;
    if (!client || !threadId) {
      gatewayQueueActiveRef.current = false;
      return;
    }
    let cancelled = false;
    const syncFromGateway = () => {
      client
        .listGatewayQueue(threadId)
        .then((res) => {
          if (cancelled || !Array.isArray(res?.items)) return;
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
          setState((prev) =>
            prev.threadId === threadId ? { ...prev, queuedSubmissions: hydrated } : prev,
          );
        })
        .catch(() => {
          // Direct raw app-server without gateway: gracefully keep local in-memory queue
          if (!cancelled) gatewayQueueActiveRef.current = false;
        });
    };
    syncFromGateway();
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
          syncFromGateway();
        }
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [client, state.threadId, setState]);

  const handleQueueMessage = useCallback(
    (parts: UserInput[], displayText: string) => {
      const localId = `queue-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const prompt: QueuedPrompt = {
        id: localId,
        displayText,
        input: parts,
        createdAtMs: Date.now(),
      };
      setState((prev) => enqueueSubmission(prev, prompt));
      if (client && state.threadId && gatewayQueueActiveRef.current) {
        void client
          .enqueueGatewaySubmission({
            threadId: state.threadId,
            idempotencyKey: localId,
            payload: { input: parts, displayText },
            mode: "queue",
          })
          .then((res) => {
            if (res?.record?.id && res.record.id !== localId) {
              setState((prev) => ({
                ...prev,
                queuedSubmissions: prev.queuedSubmissions.map((item) =>
                  item.id === localId ? { ...item, id: res.record!.id } : item,
                ),
              }));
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
      if (!state.threadId || !state.turnActive || !state.activeTurnId) return;
      setState((prev) => dequeueSubmission(prev, item.id));
      if (client && gatewayQueueActiveRef.current) {
        void client.removeGatewayQueueItem(item.id).catch(() => {});
      }
      const ok = await sendOrSteerMessage(item.displayText, item.input);
      if (!ok) {
        setState((prev) => prependQueuedSubmission(prev, item));
      }
    },
    [client, state.threadId, state.turnActive, state.activeTurnId, setState, sendOrSteerMessage],
  );

  const handleDispatchNextQueued = useCallback(async () => {
    if (state.turnActive || readOnlyMode || state.queuedSubmissions.length === 0) return;
    const { state: nextState, next } = popNextQueuedSubmission(state);
    if (!next) return;
    setState(nextState);
    if (client && gatewayQueueActiveRef.current) {
      void client.removeGatewayQueueItem(next.id).catch(() => {});
    }
    const ok = await sendOrSteerMessage(next.displayText, next.input);
    if (!ok) {
      setState((prev) => prependQueuedSubmission(prev, next));
    }
  }, [client, state, readOnlyMode, setState, sendOrSteerMessage]);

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
      flushingQueueRef.current = true;
      const { state: nextState, next } = popNextQueuedSubmission(state);
      if (next) {
        setState(nextState);
        Promise.resolve(sendOrSteerMessage(next.displayText, next.input))
          .then((ok) => {
            if (!ok) {
              setState((prev) => prependQueuedSubmission(prev, next));
            }
          })
          .finally(() => {
            flushingQueueRef.current = false;
          });
      } else {
        flushingQueueRef.current = false;
      }
    }
  }, [state, readOnlyMode, setState, sendOrSteerMessage]);

  return {
    handleQueueMessage,
    handlePromoteQueuedToSteer,
    handleDispatchNextQueued,
    handleEditQueued,
    handleRemoveQueued,
  };
}
