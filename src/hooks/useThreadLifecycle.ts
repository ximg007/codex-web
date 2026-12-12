import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { CodexClient, ConnectionState } from "@/lib/codex-client";
import {
  applyServerNotification,
  applyServerRequest,
  beginThreadLoad,
  hydrateThread,
  reconcileHydratedThread,
  setEarlierTurnsCursor,
  setThreadGoalState,
  type ThreadViewState,
} from "@/lib/thread-reducer";
import type { Thread } from "@/lib/types";
import type { ThreadModel } from "@/hooks/useThreadModel";

export function useThreadLifecycle({
  client,
  initialized,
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
  upsertRecentThread,
  onBeforeLoadReset,
  setError,
  setThreadNotFound,
  setReadOnlyMode,
  setConnectionLost,
}: {
  client: CodexClient;
  initialized: boolean;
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
  upsertRecentThread: (thread: Thread) => void;
  onBeforeLoadReset: () => void;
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

  useEffect(() => {
    if (!initialized) return;
    let cancelled = false;
    const nextGen = generationRef.current + 1;
    generationRef.current = nextGen;

    setState((prev) => ({ ...beginThreadLoad(prev), generation: nextGen }));
    onBeforeLoadResetRef.current();

    const targetThreadId = resumeThreadId || activeThreadIdRef.current;
    const forceNewChat = !resumeThreadId && (newChatKey > 0 || newChatNonce > 0);

    const setup = async () => {
      try {
        if (resumeThreadId) {
          try {
            const resumed = await client.resumeThread(resumeThreadId);
            if (cancelled) return;
            setState((prev) =>
              hydrateThread(prev, nextGen, {
                thread: resumed.thread,
                model: resumed.model,
                modelProvider: resumed.modelProvider,
                reasoningEffort: resumed.reasoningEffort,
                approvalPolicy: resumed.approvalPolicy,
                sandbox: resumed.sandbox,
                cwd: resumed.cwd,
              }),
            );
          } catch {
            const readResp = await client.readThread(resumeThreadId);
            if (cancelled) return;
            setReadOnlyMode(true);
            setState((prev) => hydrateThread(prev, nextGen, { thread: readResp.thread }));
          }
        } else if (targetThreadId && !forceNewChat) {
          try {
            const resumed = await client.resumeThread(targetThreadId);
            if (cancelled) return;
            setState((prev) =>
              hydrateThread(prev, nextGen, {
                thread: resumed.thread,
                model: resumed.model,
                modelProvider: resumed.modelProvider,
                reasoningEffort: resumed.reasoningEffort,
                approvalPolicy: resumed.approvalPolicy,
                sandbox: resumed.sandbox,
                cwd: resumed.cwd,
              }),
            );
          } catch {
            const started = await client.startThread();
            if (cancelled) return;
            upsertRecentThread(started.thread);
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
          }
        } else {
          const currentModel = threadModelRef.current;
          const started = await client.startThread(
            currentModel.model
              ? { model: currentModel.model, modelProvider: currentModel.modelProvider }
              : undefined,
          );
          if (cancelled) return;
          upsertRecentThread(started.thread);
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
    resumeThreadId,
    client,
    newChatKey,
    newChatNonce,
    upsertRecentThread,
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
    client
      .listThreadTurns(tid, {
        limit: 20,
        sortDirection: "desc",
        itemsView: "summary",
      })
      .then((resp) => {
        if (!cancelled && resp?.nextCursor) {
          setState((prev) => setEarlierTurnsCursor(prev, resp.nextCursor));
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
      .readThread(tid)
      .then((resp) => {
        if (!cancelled && resp?.thread) {
          setState((prev) => reconcileHydratedThread(prev, resp.thread));
        }
      })
      .catch(() => {});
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
    if (!state.threadId) return;
    const activeId = state.threadId;
    const unsubNotif = client.onNotification((method, params) => {
      setState((prev) => applyServerNotification(prev, method, params));
    });
    const unsubServerReq = client.onServerRequest((method, id, params) => {
      setState((prev) => applyServerRequest(prev, method, id, params));
    });
    return () => {
      unsubNotif();
      unsubServerReq();
      client.unsubscribeThread(activeId).catch(() => {});
    };
  }, [state.threadId, client, setState]);

  useEffect(() => {
    if (connectionState === "closed" || connectionState === "error" || connectionState === "reconnecting") {
      if (state.threadId) setConnectionLost(true);
    } else if (connectionState === "open") {
      setConnectionLost(false);
    }
  }, [connectionState, state.threadId, setConnectionLost]);
}
