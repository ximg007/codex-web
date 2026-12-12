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

export function useThreadQueue({
  state,
  setState,
  readOnlyMode,
  sendOrSteerMessage,
}: {
  state: ThreadViewState;
  setState: Dispatch<SetStateAction<ThreadViewState>>;
  readOnlyMode: boolean;
  sendOrSteerMessage: (text: string, inputItems: UserInput[]) => Promise<boolean>;
}) {
  const prevTurnActiveRef = useRef(false);
  const flushingQueueRef = useRef(false);

  const handleQueueMessage = useCallback(
    (parts: UserInput[], displayText: string) => {
      const prompt: QueuedPrompt = {
        id: `queue-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        displayText,
        input: parts,
        createdAtMs: Date.now(),
      };
      setState((prev) => enqueueSubmission(prev, prompt));
    },
    [setState],
  );

  const handlePromoteQueuedToSteer = useCallback(
    async (item: QueuedPrompt) => {
      if (!state.threadId || !state.turnActive || !state.activeTurnId) return;
      setState((prev) => dequeueSubmission(prev, item.id));
      const ok = await sendOrSteerMessage(item.displayText, item.input);
      if (!ok) {
        setState((prev) => prependQueuedSubmission(prev, item));
      }
    },
    [state.threadId, state.turnActive, state.activeTurnId, setState, sendOrSteerMessage],
  );

  const handleDispatchNextQueued = useCallback(async () => {
    if (state.turnActive || readOnlyMode || state.queuedSubmissions.length === 0) return;
    const { state: nextState, next } = popNextQueuedSubmission(state);
    if (!next) return;
    setState(nextState);
    const ok = await sendOrSteerMessage(next.displayText, next.input);
    if (!ok) {
      setState((prev) => prependQueuedSubmission(prev, next));
    }
  }, [state, readOnlyMode, setState, sendOrSteerMessage]);

  const handleEditQueued = useCallback(
    (id: string, nextText: string) => {
      setState((prev) => updateQueuedSubmission(prev, id, nextText));
    },
    [setState],
  );

  const handleRemoveQueued = useCallback(
    (id: string) => {
      setState((prev) => dequeueSubmission(prev, id));
    },
    [setState],
  );

  useEffect(() => {
    const wasActive = prevTurnActiveRef.current;
    prevTurnActiveRef.current = state.turnActive;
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
