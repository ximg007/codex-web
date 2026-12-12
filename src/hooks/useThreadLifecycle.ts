import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { CodexClient, ConnectionState } from "@/lib/codex-client";
import {
  applyServerNotification,
  applyServerRequest,
  beginThreadLoad,
  hydrateThread,
  reconcileHydratedThread,
  setThreadGoalState,
  type ThreadViewState,
} from "@/lib/thread-reducer";
import type { Thread } from "@/lib/types";
import type { ThreadModel } from "@/hooks/useThreadModel";

const INITIAL_TURNS_PAGE_SIZE = 20;

async function hydrateThreadTurnsPage(
  client: CodexClient,
  thread: Thread,
  turnsBackwardsCursor?: string | null,
): Promise<{ thread: Thread; earlierTurnsCursor: string | null }> {
  try {
    const resp = await client.listThreadTurns(thread.id, {
      cursor: turnsBackwardsCursor ?? null,
      limit: INITIAL_TURNS_PAGE_SIZE,
      sortDirection: "desc",
      itemsView: "full",
    });
    const chronologicalTurns = [...(resp?.data ?? [])].reverse();
    return {
      thread:
        chronologicalTurns.length > 0
          ? { ...thread, turns: chronologicalTurns }
          : thread,
      earlierTurnsCursor: resp?.nextCursor ?? null,
    };
  } catch {
    return { thread, earlierTurnsCursor: null };
  }
}

export function useThreadLifecycle({
  client,
  initialized,
  isActive = true,
  connectionState,
  reconnectEpoch,
  resumeThreadId,
  newChatKey,
  newChatNonce,
  threadModel,
  state,
  setState,
  generationRef,
  activeThreadIdRef,
  suppressRevertSyncRef,
  upsertRecentThread,
  onBeforeLoadReset,
  onSyncThreadUrl,
  setError,
  setThreadNotFound,
  setReadOnlyMode,
  setConnectionLost,
}: {
  client: CodexClient;
  initialized: boolean;
  isActive?: boolean;
  connectionState: ConnectionState;
  reconnectEpoch: number;
  resumeThreadId: string | null;
  newChatKey: number;
  newChatNonce: number;
  threadModel: ThreadModel;
  state: ThreadViewState;
  setState: Dispatch<SetStateAction<ThreadViewState>>;
  generationRef: MutableRefObject<number>;
  activeThreadIdRef: MutableRefObject<string | null>;
  suppressRevertSyncRef?: MutableRefObject<boolean>;
  upsertRecentThread: (thread: Thread) => void;
  onBeforeLoadReset: () => void;
  onSyncThreadUrl?: (threadId: string) => void;
  setError: Dispatch<SetStateAction<string | null>>;
  setThreadNotFound: Dispatch<SetStateAction<boolean>>;
  setReadOnlyMode: Dispatch<SetStateAction<boolean>>;
  setConnectionLost: Dispatch<SetStateAction<boolean>>;
}) {
  const lastReconnectEpochRef = useRef(reconnectEpoch);
  const threadModelRef = useRef(threadModel);
  threadModelRef.current = threadModel;
  const onBeforeLoadResetRef = useRef(onBeforeLoadReset);
  onBeforeLoadResetRef.current = onBeforeLoadReset;
  const onSyncThreadUrlRef = useRef(onSyncThreadUrl);
  onSyncThreadUrlRef.current = onSyncThreadUrl;
  const upsertRecentThreadRef = useRef(upsertRecentThread);
  upsertRecentThreadRef.current = upsertRecentThread;
  const loadedThreadIdRef = useRef<string | null>(state.threadId);
  const lastHandledNewChatKeyRef = useRef(0);
  const lastHandledNewChatNonceRef = useRef(0);

  useEffect(() => {
    if (!initialized || !isActive) return;

    const forceNewChat =
      !resumeThreadId &&
      ((newChatKey > 0 && newChatKey !== lastHandledNewChatKeyRef.current) ||
        (newChatNonce > 0 && newChatNonce !== lastHandledNewChatNonceRef.current));
    const targetThreadId = resumeThreadId || loadedThreadIdRef.current || activeThreadIdRef.current;

    if (!forceNewChat && targetThreadId && loadedThreadIdRef.current === targetThreadId) {
      if (!resumeThreadId) {
        onSyncThreadUrlRef.current?.(targetThreadId);
      }
      return;
    }

    let cancelled = false;
    const nextGen = generationRef.current + 1;
    generationRef.current = nextGen;
    loadedThreadIdRef.current = null;

    setState((prev) => ({ ...beginThreadLoad(prev), generation: nextGen }));
    onBeforeLoadResetRef.current();

    const markNewChatHandled = () => {
      if (forceNewChat) {
        lastHandledNewChatKeyRef.current = newChatKey;
        lastHandledNewChatNonceRef.current = newChatNonce;
      }
    };

    const setup = async () => {
      try {
        if (resumeThreadId) {
          try {
            const resumed = await client.resumeThread(resumeThreadId);
            if (cancelled) return;
            const hydrated = await hydrateThreadTurnsPage(
              client,
              resumed.thread,
              resumed.turnsBackwardsCursor,
            );
            if (cancelled) return;
            loadedThreadIdRef.current = resumed.thread.id;
            setState((prev) =>
              hydrateThread(prev, nextGen, {
                thread: hydrated.thread,
                earlierTurnsCursor: hydrated.earlierTurnsCursor,
                model: resumed.model,
                modelProvider: resumed.modelProvider,
                reasoningEffort: resumed.reasoningEffort,
                approvalPolicy: resumed.approvalPolicy,
                sandbox: resumed.sandbox,
                cwd: resumed.cwd,
              }),
            );
            onSyncThreadUrlRef.current?.(resumed.thread.id);
          } catch {
            const readResp = await client.readThread(resumeThreadId, false);
            if (cancelled) return;
            const hydrated = await hydrateThreadTurnsPage(client, readResp.thread);
            if (cancelled) return;
            loadedThreadIdRef.current = readResp.thread.id;
            setReadOnlyMode(true);
            setState((prev) =>
              hydrateThread(prev, nextGen, {
                thread: hydrated.thread,
                earlierTurnsCursor: hydrated.earlierTurnsCursor,
              }),
            );
            onSyncThreadUrlRef.current?.(readResp.thread.id);
          }
        } else if (targetThreadId && !forceNewChat) {
          try {
            const resumed = await client.resumeThread(targetThreadId);
            if (cancelled) return;
            const hydrated = await hydrateThreadTurnsPage(
              client,
              resumed.thread,
              resumed.turnsBackwardsCursor,
            );
            if (cancelled) return;
            loadedThreadIdRef.current = resumed.thread.id;
            setState((prev) =>
              hydrateThread(prev, nextGen, {
                thread: hydrated.thread,
                earlierTurnsCursor: hydrated.earlierTurnsCursor,
                model: resumed.model,
                modelProvider: resumed.modelProvider,
                reasoningEffort: resumed.reasoningEffort,
                approvalPolicy: resumed.approvalPolicy,
                sandbox: resumed.sandbox,
                cwd: resumed.cwd,
              }),
            );
            onSyncThreadUrlRef.current?.(resumed.thread.id);
          } catch {
            const started = await client.startThread();
            if (cancelled) return;
            loadedThreadIdRef.current = started.thread.id;
            upsertRecentThreadRef.current(started.thread);
            setState((prev) =>
              hydrateThread(prev, nextGen, {
                thread: started.thread,
                model: started.model,
                modelProvider: started.modelProvider,
                reasoningEffort: started.reasoningEffort,
                approvalPolicy: started.approvalPolicy,
                sandbox: started.sandbox,
                cwd: started.cwd,
              }),
            );
            onSyncThreadUrlRef.current?.(started.thread.id);
          }
        } else {
          const currentModel = threadModelRef.current;
          const started = await client.startThread(
            currentModel.model
              ? { model: currentModel.model, modelProvider: currentModel.modelProvider }
              : undefined,
          );
          if (cancelled) return;
          markNewChatHandled();
          loadedThreadIdRef.current = started.thread.id;
          upsertRecentThreadRef.current(started.thread);
          setState((prev) =>
            hydrateThread(prev, nextGen, {
              thread: started.thread,
              model: started.model,
              modelProvider: started.modelProvider,
              reasoningEffort: started.reasoningEffort,
              approvalPolicy: started.approvalPolicy,
              sandbox: started.sandbox,
              cwd: started.cwd,
            }),
          );
          onSyncThreadUrlRef.current?.(started.thread.id);
        }
      } catch (e) {
        if (cancelled) return;
        const msg = String(e);
        if (
          msg.toLowerCase().includes("not found") ||
          msg.toLowerCase().includes("invalid thread")
        ) {
          setThreadNotFound(true);
        } else {
          setError(msg);
        }
      }
    };

    setup();
    return () => {
      cancelled = true;
    };
  }, [
    initialized,
    isActive,
    resumeThreadId,
    client,
    newChatKey,
    newChatNonce,
    generationRef,
    activeThreadIdRef,
    setState,
    setError,
    setThreadNotFound,
    setReadOnlyMode,
  ]);

  useEffect(() => {
    if (!state.threadId || state.ephemeral) return;
    let cancelled = false;
    const tid = state.threadId;
    client
      .getThreadGoal(tid)
      .then((resp) => {
        if (!cancelled && resp?.goal !== undefined) {
          setState((prev) => setThreadGoalState(prev, resp.goal));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [state.threadId, state.ephemeral, client, setState]);

  useEffect(() => {
    if (reconnectEpoch === lastReconnectEpochRef.current) return;
    lastReconnectEpochRef.current = reconnectEpoch;
    if (!state.threadId || state.ephemeral) return;
    let cancelled = false;
    const tid = state.threadId;
    client
      .resumeThread(tid)
      .then(async (resp) => {
        if (cancelled || !resp?.thread) return;
        const hydrated = await hydrateThreadTurnsPage(
          client,
          resp.thread,
          resp.turnsBackwardsCursor,
        );
        if (!cancelled) {
          setState((prev) => reconcileHydratedThread(prev, hydrated.thread));
        }
      })
      .catch(() =>
        client
          .readThread(tid, false)
          .then(async (resp) => {
            if (cancelled || !resp?.thread) return;
            const hydrated = await hydrateThreadTurnsPage(client, resp.thread);
            if (!cancelled) {
              setState((prev) => reconcileHydratedThread(prev, hydrated.thread));
            }
          })
          .catch(() => {}),
      );
    client
      .getThreadGoal(tid)
      .then((resp) => {
        if (!cancelled && resp?.goal !== undefined) {
          setState((prev) => setThreadGoalState(prev, resp.goal));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reconnectEpoch, state.threadId, state.ephemeral, client, setState]);

  useEffect(() => {
    const unsubNotif = client.onNotification((method, params) => {
      if (method === "thread/deleted") {
        const deletedId = (params as { threadId?: unknown } | null)?.threadId;
        if (typeof deletedId === "string" && deletedId === loadedThreadIdRef.current) {
          loadedThreadIdRef.current = null;
        }
      }
      if (method === "thread/reverted") {
        const revertedId = (params as { threadId?: unknown } | null)?.threadId;
        if (
          typeof revertedId === "string" &&
          revertedId === loadedThreadIdRef.current &&
          !suppressRevertSyncRef?.current
        ) {
          const expectedGen = generationRef.current;
          client
            .readThread(revertedId, false)
            .then(async (readResp) => {
              if (
                generationRef.current !== expectedGen ||
                loadedThreadIdRef.current !== revertedId ||
                suppressRevertSyncRef?.current
              ) {
                return;
              }
              const hydrated = await hydrateThreadTurnsPage(client, readResp.thread);
              if (
                generationRef.current !== expectedGen ||
                loadedThreadIdRef.current !== revertedId ||
                suppressRevertSyncRef?.current
              ) {
                return;
              }
              setState((prev) =>
                prev.turnActive
                  ? prev
                  : {
                      ...hydrateThread(prev, expectedGen, {
                        thread: hydrated.thread,
                        earlierTurnsCursor: hydrated.earlierTurnsCursor,
                        model: prev.model,
                        modelProvider: prev.modelProvider,
                        reasoningEffort: prev.reasoningEffort,
                        approvalPolicy: prev.approvalPolicy,
                        sandbox: prev.sandbox,
                        cwd: prev.cwd,
                      }),
                      goal: prev.goal,
                    },
              );
            })
            .catch(() => {});
        }
      }
      setState((prev) => applyServerNotification(prev, method, params));
    });
    const unsubServerReq = client.onServerRequest((method, id, params) => {
      setState((prev) => applyServerRequest(prev, method, id, params));
    });
    return () => {
      unsubNotif();
      unsubServerReq();
    };
  }, [client, generationRef, suppressRevertSyncRef, setState]);

  useEffect(() => {
    if (connectionState === "closed" || connectionState === "error" || connectionState === "reconnecting") {
      if (state.threadId) setConnectionLost(true);
    } else if (connectionState === "open") {
      setConnectionLost(false);
    }
  }, [connectionState, state.threadId, setConnectionLost]);
}
