import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  Send,
  Loader2,
  Square,
  Terminal,
  ChevronDown as ArrowDown,
  GitFork,
  FileDiff,
  Minimize2,
  CornerDownRight,
  X,
  AlertTriangle,
} from "lucide-react";
import { useCodex } from "@/contexts/CodexContext";
import { cn, formatTime } from "@/lib/utils";
import type { PendingServerRequest, ThreadItem } from "@/lib/types";
import {
  appendOptimisticUserMessage,
  applyServerNotification,
  applyServerRequest,
  beginThreadLoad,
  createInitialThreadState,
  dismissNotice,
  hydrateThread,
  resolveServerRequest,
  type ThreadViewState,
} from "@/lib/thread-reducer";
import {
  MessageItem,
  CommandItem,
  FileChangeItem,
  ReasoningItem,
  PlanItem,
  TurnPlanStrip,
  McpToolCallItem,
  WebSearchThreadItem,
  CollabAgentItem,
  ContextCompactionItem,
  GenericThreadItem,
  ServerRequestCard,
  UnifiedDiffView,
} from "@/components/ChatItems";
import ModelSelector from "@/components/ModelSelector";
import { useThreadModel, type ThreadModel } from "@/hooks/useThreadModel";

function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export default function ChatPage() {
  const {
    client,
    initialized,
    connectionState,
    config,
    models,
    setActiveThreadId,
    upsertRecentThread,
    touchRecentThread,
  } = useCodex();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const resumeThreadId = searchParams.get("thread");
  const navState = location.state as { newChat?: number; forkedFrom?: string } | null;
  const newChatNonce = navState?.newChat ?? 0;
  const [forkBanner, setForkBanner] = useState<string | null>(null);

  useEffect(() => {
    if (navState?.forkedFrom) {
      setForkBanner(`Forked into new branch from ${navState.forkedFrom.slice(0, 8)}`);
      const timer = setTimeout(() => setForkBanner(null), 5000);
      return () => clearTimeout(timer);
    }
    setForkBanner(null);
  }, [navState?.forkedFrom, resumeThreadId]);

  const [state, setState] = useState<ThreadViewState>(() => createInitialThreadState());
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [threadNotFound, setThreadNotFound] = useState(false);
  const [readOnlyMode, setReadOnlyMode] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [connectionLost, setConnectionLost] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [showTurnDiff, setShowTurnDiff] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [forking, setForking] = useState(false);
  const [newChatKey, setNewChatKey] = useState(0);
  const [effort, setEffort] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const generationRef = useRef(0);
  const activeThreadIdRef = useRef<string | null>(null);

  const defaultModel: ThreadModel = useMemo(() => {
    const serverDefault = models.find((entry) => entry.isDefault) ?? models[0];
    const configuredModel = typeof config?.model === "string" ? config.model : "";
    const configuredProvider =
      typeof config?.model_provider === "string" ? config.model_provider : "openai";
    return {
      model: state.model || configuredModel || serverDefault?.model || "",
      modelProvider: state.modelProvider || configuredProvider,
    };
  }, [config, models, state.model, state.modelProvider]);

  const { selected: threadModel, setSelected: setThreadModel } = useThreadModel(
    state.threadId,
    defaultModel,
  );

  const [editingName, setEditingName] = useState(false);
  const [editNameValue, setEditNameValue] = useState("");

  useEffect(() => {
    activeThreadIdRef.current = state.threadId;
    setActiveThreadId(state.threadId);
  }, [state.threadId, setActiveThreadId]);

  useEffect(() => {
    return () => setActiveThreadId(null);
  }, [setActiveThreadId]);

  useEffect(() => {
    if (state.reasoningEffort) {
      setEffort(state.reasoningEffort);
    } else if (typeof config?.model_reasoning_effort === "string") {
      setEffort(config.model_reasoning_effort);
    }
  }, [state.reasoningEffort, config]);

  const handleNameClick = () => {
    setEditNameValue(state.threadName || "");
    setEditingName(true);
  };

  const handleNameSave = useCallback(async () => {
    const trimmed = editNameValue.trim();
    if (!state.threadId) return;
    if (trimmed && trimmed !== state.threadName) {
      try {
        await client.setThreadName(state.threadId, trimmed);
        setState((prev) => ({ ...prev, threadName: trimmed }));
        touchRecentThread(state.threadId, { name: trimmed });
      } catch {
        // Ignore inline rename errors
      }
    }
    setEditingName(false);
  }, [editNameValue, state.threadId, state.threadName, client, touchRecentThread]);

  useEffect(() => {
    if (editingName && nameInputRef.current) {
      nameInputRef.current.focus();
      nameInputRef.current.select();
    }
  }, [editingName]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        if (inputRef.current) inputRef.current.focus();
        else navigate("/chat");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "N") {
        e.preventDefault();
        setNewChatKey((k) => k + 1);
        navigate("/chat");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        navigate("/config");
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [navigate]);

  const streamingActivityKey = useMemo(
    () =>
      Object.keys(state.streamingMessages).length +
      Object.values(state.streamingMessages).reduce((sum, text) => sum + text.length, 0) +
      Object.values(state.streamingReasoning).reduce(
        (sum, entry) => sum + entry.summary.join("").length + entry.content.join("").length,
        0,
      ) +
      Object.values(state.streamingCommandOutput).reduce((sum, out) => sum + out.length, 0),
    [state.streamingMessages, state.streamingReasoning, state.streamingCommandOutput],
  );

  useEffect(() => {
    if (!scrolledUp) {
      scrollRef.current?.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: "auto",
      });
    }
  }, [state.items.length, state.pendingRequests.length, streamingActivityKey, scrolledUp]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const isUp = el.scrollHeight - el.scrollTop - el.clientHeight > 100;
    setScrolledUp(isUp);
  }, []);

  const scrollToBottom = useCallback(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
    setScrolledUp(false);
  }, []);

  useEffect(() => {
    if (!initialized) return;
    let cancelled = false;
    const nextGen = generationRef.current + 1;
    generationRef.current = nextGen;

    setState((prev) => ({ ...beginThreadLoad(prev), generation: nextGen }));
    setError(null);
    setSendError(null);
    setThreadNotFound(false);
    setReadOnlyMode(false);
    setShowTurnDiff(false);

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
          const started = await client.startThread(
            threadModel.model
              ? { model: threadModel.model, modelProvider: threadModel.modelProvider }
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
  }, [initialized, resumeThreadId, client, newChatKey, newChatNonce, upsertRecentThread]);

  useEffect(() => {
    if (!state.threadId) return;

    const unsubNotif = client.onNotification((method, params) => {
      setState((prev) => applyServerNotification(prev, method, params));
    });

    const unsubServerReq = client.onServerRequest((method, id, params) => {
      setState((prev) => applyServerRequest(prev, method, id, params));
    });

    return () => {
      unsubNotif();
      unsubServerReq();
    };
  }, [state.threadId, client]);

  useEffect(() => {
    if (connectionState === "closed" || connectionState === "error" || connectionState === "reconnecting") {
      if (state.threadId) setConnectionLost(true);
    } else if (connectionState === "open") {
      setConnectionLost(false);
    }
  }, [connectionState, state.threadId]);

  const sendOrSteerMessage = useCallback(async () => {
    const text = input.trim();
    if (!text || !state.threadId || readOnlyMode) return;

    const clientMessageId = `client-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setInput("");
    setSendError(null);

    if (state.turnActive && state.activeTurnId) {
      setState((prev) => appendOptimisticUserMessage(prev, clientMessageId, text));
      try {
        await client.steerTurn(state.threadId, state.activeTurnId, text, clientMessageId);
      } catch (e) {
        setSendError(`Steer failed: ${String(e)}`);
      }
      return;
    }

    setState((prev) => appendOptimisticUserMessage(prev, clientMessageId, text));
    touchRecentThread(state.threadId, {
      preview: text,
      updatedAt: Math.floor(Date.now() / 1000),
    });
    try {
      const resp = await client.startTurn(state.threadId, text, {
        model: threadModel.model || undefined,
        effort: effort || undefined,
        clientUserMessageId: clientMessageId,
      });
      if (resp?.turn?.id) {
        setState((prev) => ({ ...prev, turnActive: true, activeTurnId: resp.turn.id }));
      }
    } catch (e) {
      setSendError(String(e));
    }
  }, [input, state.threadId, state.turnActive, state.activeTurnId, readOnlyMode, client, threadModel.model, effort, touchRecentThread]);

  const handleInterrupt = useCallback(async () => {
    if (!state.threadId || !state.activeTurnId) return;
    try {
      await client.interruptTurn(state.threadId, state.activeTurnId);
    } catch (e) {
      setSendError(`Interrupt failed: ${String(e)}`);
    }
  }, [state.threadId, state.activeTurnId, client]);

  const handleCompact = useCallback(async () => {
    if (!state.threadId || compacting) return;
    setCompacting(true);
    try {
      await client.compactThread(state.threadId);
    } catch (e) {
      setSendError(`Compact failed: ${String(e)}`);
    } finally {
      setCompacting(false);
    }
  }, [state.threadId, compacting, client]);

  const handleFork = useCallback(async () => {
    if (!state.threadId || forking) return;
    const sourceId = state.threadId;
    const baseTitle = (state.threadName || "New Chat").replace(/\s*\(Fork\)$/i, "");
    const forkTitle = `${baseTitle} (Fork)`;
    setForking(true);
    try {
      const resp = await client.forkThread(sourceId);
      let forkedThread = resp.thread;
      try {
        await client.setThreadName(forkedThread.id, forkTitle);
        forkedThread = { ...forkedThread, name: forkTitle };
      } catch {
        // Keep server-assigned name if rename fails
      }
      upsertRecentThread(forkedThread);
      navigate(`/chat?thread=${forkedThread.id}`, {
        state: { forkedFrom: sourceId },
      });
    } catch (e) {
      const message = `Fork failed: ${String(e)}`;
      setSendError(message);
      setState((prev) => ({
        ...prev,
        notices: [
          ...prev.notices.slice(-4),
          { id: `fork-err-${Date.now()}`, severity: "error", message },
        ],
      }));
    } finally {
      setForking(false);
    }
  }, [state.threadId, state.threadName, forking, client, navigate, upsertRecentThread]);

  const handleServerRequestRespond = useCallback(
    (req: PendingServerRequest, result: unknown) => {
      client.respondToServer(req.requestId, result);
      setState((prev) => resolveServerRequest(prev, req.requestId));
    },
    [client],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendOrSteerMessage();
    }
  };

  const contextRatio = useMemo(() => {
    const windowSize = state.tokenUsage?.modelContextWindow;
    const used = state.tokenUsage?.last?.totalTokens ?? state.tokenUsage?.total?.totalTokens ?? 0;
    if (!windowSize || windowSize <= 0) return null;
    return {
      used,
      windowSize,
      pct: Math.min(100, Math.round((used / windowSize) * 100)),
      cached: state.tokenUsage?.total?.cachedInputTokens ?? 0,
    };
  }, [state.tokenUsage]);

  if (connectionState !== "open" && !state.threadId) {
    const isReconnecting = connectionState === "reconnecting";
    return (
      <div className="flex flex-1 items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-text-secondary">
          <Loader2 className="h-6 w-6 animate-spin text-accent" />
          <span className="text-sm">
            {isReconnecting ? "Reconnecting..." : "Connecting to Codex app-server..."}
          </span>
        </div>
      </div>
    );
  }

  if (threadNotFound) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <div className="flex flex-col items-center gap-4 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-danger/10">
            <span className="text-xl text-danger">!</span>
          </div>
          <div>
            <h2 className="text-sm font-medium text-text-primary">Thread not found</h2>
            <p className="mt-1 text-xs text-text-tertiary">
              The session you are looking for does not exist or has been deleted.
            </p>
          </div>
          <button
            onClick={() => navigate("/sessions")}
            className="rounded-md bg-accent/20 px-4 py-2 text-sm text-accent hover:bg-accent/30 transition-colors"
          >
            Go to sessions
          </button>
        </div>
      </div>
    );
  }

  if (!state.threadId) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-accent" />
      </div>
    );
  }

  const renderThreadItem = (item: ThreadItem, idx: number) => {
    const key = item.id || String(idx);
    switch (item.type) {
      case "userMessage": {
        const text = item.content
          .map((part) => {
            if (part.type === "text") return part.text;
            if (part.type === "localImage") return `[image: ${part.path}]`;
            if (part.type === "skill") return `[skill: ${part.name}]`;
            if (part.type === "mention") return `@${part.name}`;
            return `[${part.type}]`;
          })
          .join("\n");
        return <MessageItem key={key} role="user" text={text} />;
      }
      case "agentMessage": {
        const liveDelta = state.streamingMessages[item.id];
        const isStreaming = liveDelta !== undefined;
        const displayText = isStreaming ? liveDelta : item.text;
        if (!displayText && !isStreaming) return null;
        return (
          <MessageItem
            key={key}
            role="assistant"
            text={displayText}
            streaming={isStreaming}
          />
        );
      }
      case "reasoning": {
        const live = state.streamingReasoning[item.id];
        const durationMs =
          item.startedAtMs && item.completedAtMs
            ? Math.max(0, item.completedAtMs - item.startedAtMs)
            : null;
        return (
          <ReasoningItem
            key={key}
            summary={live ? live.summary : item.summary}
            content={live ? live.content : item.content}
            streaming={Boolean(live)}
            durationMs={durationMs}
          />
        );
      }
      case "commandExecution":
        return (
          <CommandItem
            key={key}
            item={item}
            liveOutput={state.streamingCommandOutput[item.id]}
          />
        );
      case "fileChange":
        return <FileChangeItem key={key} changes={item.changes} status={item.status} />;
      case "plan": {
        const livePlan = state.streamingPlans[item.id];
        return (
          <PlanItem
            key={key}
            text={livePlan !== undefined ? livePlan : item.text}
            streaming={livePlan !== undefined}
          />
        );
      }
      case "mcpToolCall":
        return (
          <McpToolCallItem
            key={key}
            item={item}
            progress={state.streamingMcpProgress[item.id]}
          />
        );
      case "webSearch":
        return <WebSearchThreadItem key={key} item={item} />;
      case "collabAgentToolCall":
        return <CollabAgentItem key={key} item={item} />;
      case "contextCompaction":
        return <ContextCompactionItem key={key} />;
      default:
        return <GenericThreadItem key={key} item={item} />;
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-4 pl-12 lg:pl-4">
        <div className="flex min-w-0 items-center gap-2">
          {editingName ? (
            <input
              ref={nameInputRef}
              autoFocus
              value={editNameValue}
              onChange={(e) => setEditNameValue(e.target.value)}
              onBlur={handleNameSave}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleNameSave();
                } else if (e.key === "Escape") {
                  setEditingName(false);
                }
              }}
              className="max-w-[200px] rounded border border-accent/50 bg-bg-base px-1.5 py-0.5 text-sm font-medium text-text-primary focus:outline-none"
            />
          ) : (
            <button
              onClick={handleNameClick}
              className="truncate text-sm font-medium text-text-primary hover:text-accent transition-colors cursor-text"
              title="Click to rename session"
            >
              {state.threadName || "New Chat"}
            </button>
          )}
          <span className="shrink-0 font-mono text-[10px] text-text-tertiary">
            {state.threadId.slice(0, 8)}
          </span>
          {state.turnActive && (
            <span className="flex shrink-0 items-center gap-1.5 text-accent">
              <span className="h-2 w-2 rounded-full bg-accent pulse-dot" />
              <span className="text-[10px]">working</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {contextRatio && (
            <button
              type="button"
              onClick={handleCompact}
              disabled={compacting || state.turnActive}
              className={cn(
                "hidden sm:flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-mono transition-colors disabled:opacity-50",
                contextRatio.pct >= 75
                  ? "border-warning/40 bg-warning/10 text-warning hover:bg-warning/20"
                  : "border-border-subtle bg-bg-surface text-text-tertiary hover:text-text-primary",
              )}
              title={`Context: ${formatCompactNumber(contextRatio.used)} / ${formatCompactNumber(contextRatio.windowSize)} tokens (cached: ${formatCompactNumber(contextRatio.cached)}). Click to compact.`}
            >
              <Minimize2 className="h-3 w-3" />
              <span>{contextRatio.pct}%</span>
            </button>
          )}
          {state.turnDiff && (
            <button
              type="button"
              onClick={() => setShowTurnDiff((prev) => !prev)}
              className={cn(
                "flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors",
                showTurnDiff
                  ? "border-accent/50 bg-accent/15 text-accent"
                  : "border-border-subtle bg-bg-surface text-text-secondary hover:text-text-primary",
              )}
              title="Toggle turn unified diff"
            >
              <FileDiff className="h-3 w-3" />
              <span className="hidden md:inline">Diff</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleFork}
            disabled={forking || state.items.length === 0}
            className="hidden sm:flex items-center gap-1 rounded-md border border-border-subtle bg-bg-surface px-2 py-1 text-xs text-text-secondary hover:border-border-default hover:text-text-primary disabled:opacity-40 transition-colors"
            title="Fork this thread into a new branch"
          >
            {forking ? (
              <Loader2 className="h-3 w-3 animate-spin text-accent" />
            ) : (
              <GitFork className="h-3 w-3" />
            )}
            <span className="hidden md:inline">{forking ? "Forking..." : "Fork"}</span>
          </button>
          <ModelSelector
            value={threadModel}
            onChange={setThreadModel}
            serverModels={models}
            effort={effort}
            onEffortChange={setEffort}
            disabled={state.turnActive}
          />
        </div>
      </div>

      {connectionLost && (
        <div className="flex items-center justify-between border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning">
          <span>Connection lost. Reconnecting to Codex app-server...</span>
          <button
            onClick={() => client.connect().catch(() => {})}
            className="rounded bg-warning/20 px-2 py-0.5 text-warning hover:bg-warning/30 transition-colors"
          >
            Reconnect
          </button>
        </div>
      )}

      {readOnlyMode && (
        <div className="flex items-center gap-2 border-b border-info/30 bg-info/10 px-4 py-2 text-xs text-info">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>Loaded as read-only snapshot (thread could not be resumed live).</span>
        </div>
      )}

      {forkBanner && (
        <div className="flex items-center justify-between gap-2 border-b border-accent/30 bg-accent/10 px-4 py-2 text-xs text-accent">
          <span className="flex items-center gap-1.5">
            <GitFork className="h-3.5 w-3.5 shrink-0" />
            <span>{forkBanner}</span>
          </span>
          <button
            type="button"
            onClick={() => setForkBanner(null)}
            className="shrink-0 rounded p-0.5 hover:bg-bg-elevated"
            aria-label="Dismiss fork notice"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {state.notices.map((notice) => (
        <div
          key={notice.id}
          className={cn(
            "flex items-center justify-between gap-2 border-b px-4 py-2 text-xs",
            notice.severity === "error"
              ? "border-danger/30 bg-danger/10 text-danger"
              : "border-warning/30 bg-warning/10 text-warning",
          )}
        >
          <span className="min-w-0 truncate">
            {notice.message}
            {notice.willRetry ? " (retrying...)" : ""}
          </span>
          <button
            onClick={() => setState((prev) => dismissNotice(prev, notice.id))}
            className="shrink-0 rounded p-0.5 hover:bg-bg-elevated"
            aria-label="Dismiss notice"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}

      {showTurnDiff && state.turnDiff && (
        <div className="shrink-0 border-b border-border-subtle bg-bg-surface/80 px-4 py-3">
          <div className="mx-auto max-w-3xl space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-text-primary">Turn Unified Diff</span>
              <button
                onClick={() => setShowTurnDiff(false)}
                className="text-text-tertiary hover:text-text-primary"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <UnifiedDiffView diff={state.turnDiff} />
          </div>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="relative min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        <div className="mx-auto max-w-3xl space-y-2">
          {state.items.length === 0 && Object.keys(state.streamingMessages).length === 0 && (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-accent/10">
                <Terminal className="h-6 w-6 text-accent" />
              </div>
              <p className="text-sm text-text-secondary">Start a conversation with Codex</p>
              <p className="mt-1 text-xs text-text-tertiary">
                {state.cwd ? `${state.cwd} · ` : ""}
                {formatTime(Date.now() / 1000)}
              </p>
            </div>
          )}

          {state.items.map(renderThreadItem)}

          {state.turnPlan && (
            <TurnPlanStrip
              explanation={state.turnPlan.explanation}
              plan={state.turnPlan.plan}
            />
          )}

          {state.pendingRequests.map((req) => (
            <ServerRequestCard
              key={String(req.requestId)}
              request={req}
              onRespond={handleServerRequestRespond}
            />
          ))}

          {error && (
            <div className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
              {error}
            </div>
          )}
        </div>

        {scrolledUp && (
          <button
            onClick={scrollToBottom}
            className="sticky bottom-2 left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-full border border-border-default bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary shadow-lg transition-all duration-200 slide-up"
          >
            <ArrowDown className="h-3 w-3" />
            Jump to bottom
          </button>
        )}
      </div>

      <div className="shrink-0 border-t border-border-subtle px-4 py-3">
        <div className="mx-auto max-w-3xl">
          <div className="flex items-end gap-2 rounded-lg border border-border-default bg-bg-surface px-3 py-2 focus-within:border-accent/50">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={readOnlyMode}
              placeholder={
                state.turnActive
                  ? "Steer Codex mid-turn (Enter to inject guidance)..."
                  : "Ask Codex to code, refactor, debug..."
              }
              rows={1}
              className="min-h-[24px] max-h-40 flex-1 resize-none bg-transparent text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none disabled:opacity-50"
              style={{ height: "auto" }}
              onInput={(e) => {
                const target = e.currentTarget;
                target.style.height = "auto";
                target.style.height = Math.min(target.scrollHeight, 160) + "px";
              }}
            />
            {state.turnActive ? (
              <div className="flex shrink-0 items-center gap-1.5">
                {input.trim() && state.activeTurnId && (
                  <button
                    onClick={sendOrSteerMessage}
                    className="flex items-center gap-1 rounded-md bg-accent/20 px-2.5 py-1.5 text-xs text-accent hover:bg-accent/30"
                    title="Steer active turn"
                  >
                    <CornerDownRight className="h-3 w-3" /> Steer
                  </button>
                )}
                <button
                  onClick={handleInterrupt}
                  disabled={!state.activeTurnId}
                  className="flex items-center gap-1.5 rounded-md bg-danger/20 px-3 py-1.5 text-xs text-danger hover:bg-danger/30 disabled:opacity-40"
                >
                  <Square className="h-3 w-3" /> Stop
                </button>
              </div>
            ) : (
              <button
                onClick={sendOrSteerMessage}
                disabled={!input.trim() || readOnlyMode}
                className="flex shrink-0 items-center gap-1.5 rounded-md bg-accent/20 px-3 py-1.5 text-xs text-accent hover:bg-accent/30 disabled:opacity-40"
              >
                <Send className="h-3 w-3" /> Send
              </button>
            )}
          </div>
          {sendError && (
            <div className="mt-1.5 flex items-center gap-1.5 px-1 text-xs text-danger">
              <span className="h-1 w-1 rounded-full bg-danger" />
              <span>{sendError}</span>
            </div>
          )}
          <p className="mt-1.5 px-1 text-xs text-text-tertiary">
            Enter to {state.turnActive ? "steer" : "send"}, Shift+Enter for newline &middot; Ctrl+K focus &middot; Ctrl+Shift+N new session &middot; Ctrl+, config
          </p>
        </div>
      </div>
    </div>
  );
}

