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
import { moveStoredDraft } from "@/lib/draft-storage";
import { isEmptyDraftThread, isThreadLoaded } from "@/lib/empty-draft-threads";
import {
  createAtomicNotificationBatcher,
  isCoalescableDeltaNotification,
  type AtomicNotificationBatcher,
} from "@/lib/state-sync-batcher";

const INITIAL_TURNS_PAGE_SIZE = 20;
const STREAM_DELTA_DEBOUNCE_MS = 16;
const STREAM_DELTA_MAX_WAIT_MS = 50;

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

/** resume 报 "no rollout found"：磁盘上还没有 rollout（空白草稿），thread/turns/list 必然失败，不必再请求。 */
function isNoRolloutError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /no rollout found/i.test(message);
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
  newThreadModel,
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
  onReplaceEmptyThread,
  deltaDebounceMs = STREAM_DELTA_DEBOUNCE_MS,
  deltaMaxWaitMs = STREAM_DELTA_MAX_WAIT_MS,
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
  newThreadModel?: ThreadModel;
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
  /** 空白草稿会话被替换为新会话时回调，用于把侧边栏里失效的旧草稿换成新会话。 */
  onReplaceEmptyThread?: (staleThreadId: string, freshThread: Thread) => void;
  deltaDebounceMs?: number;
  deltaMaxWaitMs?: number;
}) {
  const lastReconnectEpochRef = useRef(reconnectEpoch);
  const threadModelRef = useRef(threadModel);
  threadModelRef.current = threadModel;
  const newThreadModelRef = useRef(newThreadModel ?? threadModel);
  newThreadModelRef.current = newThreadModel ?? threadModel;
  const onBeforeLoadResetRef = useRef(onBeforeLoadReset);
  onBeforeLoadResetRef.current = onBeforeLoadReset;
  const onSyncThreadUrlRef = useRef(onSyncThreadUrl);
  onSyncThreadUrlRef.current = onSyncThreadUrl;
  const upsertRecentThreadRef = useRef(upsertRecentThread);
  upsertRecentThreadRef.current = upsertRecentThread;
  const onReplaceEmptyThreadRef = useRef(onReplaceEmptyThread);
  onReplaceEmptyThreadRef.current = onReplaceEmptyThread;
  const loadedThreadIdRef = useRef<string | null>(state.threadId);
  const lastHandledNewChatKeyRef = useRef(0);
  const lastHandledNewChatNonceRef = useRef(0);
  const notificationBatcherRef = useRef<AtomicNotificationBatcher<{
    method: string;
    params: unknown;
  }> | null>(null);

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
    notificationBatcherRef.current?.clear();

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
                serviceTier: resumed.serviceTier,
                approvalPolicy: resumed.approvalPolicy,
                sandbox: resumed.sandbox,
                cwd: resumed.cwd,
              }),
            );
            onSyncThreadUrlRef.current?.(resumed.thread.id);
          } catch (resumeError) {
            const readResp = await client.readThread(resumeThreadId, false);
            if (cancelled) return;
            const hydrated = isNoRolloutError(resumeError)
              ? { thread: readResp.thread, earlierTurnsCursor: null }
              : await hydrateThreadTurnsPage(client, readResp.thread);
            if (cancelled) return;
            if (isEmptyDraftThread(hydrated.thread)) {
              const staleThreadId = readResp.thread.id;
              // 空白草稿（从未发送过消息）在引擎侧还没有落盘 rollout，resume 一律报 "no rollout found"。
              // 但只要它仍加载在内存里，就是完整可写的：直接沿用原会话，避免每次切回都换编号、
              // 在侧边栏堆出一串残留的「新对话」。
              const stillLoaded = await isThreadLoaded(client, staleThreadId);
              if (cancelled) return;
              if (stillLoaded) {
                loadedThreadIdRef.current = staleThreadId;
                // 侧边栏数据来自 thread/list，不包含尚未落盘的草稿；刷新页面后需要补回当前草稿。
                upsertRecentThreadRef.current(hydrated.thread);
                setState((prev) =>
                  hydrateThread(prev, nextGen, {
                    thread: hydrated.thread,
                    earlierTurnsCursor: hydrated.earlierTurnsCursor,
                    model: hydrated.thread.model,
                    modelProvider: hydrated.thread.modelProvider,
                    cwd: hydrated.thread.cwd,
                  }),
                );
                onSyncThreadUrlRef.current?.(staleThreadId);
                return;
              }
              // 已不在内存中（例如服务重启后）且没有任何历史：降级成只读快照毫无意义，
              // 换一个全新的可写会话。有历史的会话（例如 30 分钟无操作被回收）仍走下面的只读快照逻辑。
              const staleModel = readResp.thread.model
                ? { model: readResp.thread.model, modelProvider: readResp.thread.modelProvider }
                : newThreadModelRef.current;
              const started = await client.startThread(
                staleModel.model
                  ? { model: staleModel.model, modelProvider: staleModel.modelProvider }
                  : undefined,
              );
              if (cancelled) return;
              moveStoredDraft(staleThreadId, started.thread.id);
              loadedThreadIdRef.current = started.thread.id;
              if (onReplaceEmptyThreadRef.current) {
                onReplaceEmptyThreadRef.current(staleThreadId, started.thread);
              } else {
                upsertRecentThreadRef.current(started.thread);
              }
              setState((prev) =>
                hydrateThread(prev, nextGen, {
                  thread: started.thread,
                  model: started.model,
                  modelProvider: started.modelProvider,
                  reasoningEffort: started.reasoningEffort,
                  serviceTier: started.serviceTier,
                  approvalPolicy: started.approvalPolicy,
                  sandbox: started.sandbox,
                  cwd: started.cwd,
                }),
              );
              onSyncThreadUrlRef.current?.(started.thread.id);
              return;
            }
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
                serviceTier: resumed.serviceTier,
                approvalPolicy: resumed.approvalPolicy,
                sandbox: resumed.sandbox,
                cwd: resumed.cwd,
              }),
            );
            onSyncThreadUrlRef.current?.(resumed.thread.id);
          } catch {
            const freshModel = newThreadModelRef.current;
            const started = await client.startThread(
              freshModel.model
                ? { model: freshModel.model, modelProvider: freshModel.modelProvider }
                : undefined,
            );
            if (cancelled) return;
            loadedThreadIdRef.current = started.thread.id;
            upsertRecentThreadRef.current(started.thread);
            setState((prev) =>
              hydrateThread(prev, nextGen, {
                thread: started.thread,
                model: started.model,
                modelProvider: started.modelProvider,
                reasoningEffort: started.reasoningEffort,
                serviceTier: started.serviceTier,
                approvalPolicy: started.approvalPolicy,
                sandbox: started.sandbox,
                cwd: started.cwd,
              }),
            );
            onSyncThreadUrlRef.current?.(started.thread.id);
          }
        } else {
          const currentModel = newThreadModelRef.current;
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
              serviceTier: started.serviceTier,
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
    const expectedGen = generationRef.current;
    client
      .getThreadGoal(tid)
      .then((resp) => {
        if (
          !cancelled &&
          generationRef.current === expectedGen &&
          resp?.goal !== undefined
        ) {
          setState((prev) =>
            prev.threadId === tid && prev.generation === expectedGen
              ? setThreadGoalState(prev, resp.goal)
              : prev,
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [state.threadId, state.ephemeral, client, generationRef, setState]);

  useEffect(() => {
    if (reconnectEpoch === lastReconnectEpochRef.current) return;
    lastReconnectEpochRef.current = reconnectEpoch;
    if (!state.threadId || state.ephemeral) return;
    let cancelled = false;
    const tid = state.threadId;
    const expectedGen = generationRef.current;

    const reconcileThreadPromise = client
      .resumeThread(tid)
      .then(async (resp) => {
        if (!resp?.thread) return null;
        const hydrated = await hydrateThreadTurnsPage(
          client,
          resp.thread,
          resp.turnsBackwardsCursor,
        );
        return hydrated.thread;
      })
      .catch(async (resumeError) => {
        const resp = await client.readThread(tid, false);
        if (!resp?.thread) return null;
        if (isNoRolloutError(resumeError)) return resp.thread;
        const hydrated = await hydrateThreadTurnsPage(client, resp.thread);
        return hydrated.thread;
      })
      .catch(() => null);

    const goalPromise = client
      .getThreadGoal(tid)
      .then((resp) => (resp?.goal !== undefined ? resp.goal : undefined))
      .catch(() => undefined);

    void Promise.all([reconcileThreadPromise, goalPromise]).then(
      ([reconciledThread, nextGoal]) => {
        if (cancelled || generationRef.current !== expectedGen) return;
        if (!reconciledThread && nextGoal === undefined) return;
        // Atomic commit: flush buffered deltas + reconcile thread & goal in a single setState
        notificationBatcherRef.current?.drainWithBoundary((pending) => {
          setState((prev) => {
            if (prev.threadId !== tid || prev.generation !== expectedGen) {
              return prev;
            }
            let next = prev;
            for (const item of pending) {
              next = applyServerNotification(next, item.method, item.params);
            }
            if (reconciledThread) {
              next = reconcileHydratedThread(next, reconciledThread);
            }
            if (nextGoal !== undefined) {
              next = setThreadGoalState(next, nextGoal);
            }
            return next;
          });
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [reconnectEpoch, state.threadId, state.ephemeral, client, generationRef, setState]);

  useEffect(() => {
    const batcher = createAtomicNotificationBatcher<{
      method: string;
      params: unknown;
    }>({
      debounceMs: deltaDebounceMs,
      maxWaitMs: deltaMaxWaitMs,
      onFlush: (batch) => {
        setState((prev) => {
          let next = prev;
          for (const entry of batch) {
            next = applyServerNotification(next, entry.method, entry.params);
          }
          return next;
        });
      },
    });
    notificationBatcherRef.current = batcher;

    const unsubNotif = client.onNotification((method, params) => {
      if (isCoalescableDeltaNotification(method)) {
        batcher.enqueueDelta({ method, params });
        return;
      }

      if (method === "thread/deleted") {
        const deletedId = (params as { threadId?: unknown } | null)?.threadId;
        if (typeof deletedId === "string" && deletedId === loadedThreadIdRef.current) {
          loadedThreadIdRef.current = null;
          batcher.clear();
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
              batcher.clear();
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
                        serviceTier: prev.serviceTier,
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

      // Drain pending deltas + apply boundary event atomically in one setState
      batcher.drainWithBoundary((pending) => {
        setState((prev) => {
          let next = prev;
          for (const entry of pending) {
            next = applyServerNotification(next, entry.method, entry.params);
          }
          return applyServerNotification(next, method, params);
        });
      });
    });
    const unsubServerReq = client.onServerRequest((method, id, params) => {
      batcher.drainWithBoundary((pending) => {
        setState((prev) => {
          let next = prev;
          for (const entry of pending) {
            next = applyServerNotification(next, entry.method, entry.params);
          }
          return applyServerRequest(next, method, id, params);
        });
      });
    });
    return () => {
      batcher.clear();
      if (notificationBatcherRef.current === batcher) {
        notificationBatcherRef.current = null;
      }
      unsubNotif();
      unsubServerReq();
    };
  }, [client, generationRef, suppressRevertSyncRef, setState, deltaDebounceMs, deltaMaxWaitMs]);

  useEffect(() => {
    if (connectionState === "closed" || connectionState === "error" || connectionState === "reconnecting") {
      if (state.threadId) setConnectionLost(true);
    } else if (connectionState === "open") {
      setConnectionLost(false);
    }
  }, [connectionState, state.threadId, setConnectionLost]);
}
