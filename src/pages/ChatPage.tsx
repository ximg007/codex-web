import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  Loader2,
  Terminal,
  ChevronDown as ArrowDown,
  GitFork,
  Minimize2,
  X,
  AlertTriangle,
  PanelRight,
  Download,
  Upload,
  Target,
  Search,
  History,
} from "lucide-react";
import { useCodex } from "@/contexts/CodexContext";
import { cn, formatTime } from "@/lib/utils";
import type {
  PendingServerRequest,
  SandboxMode,
  ThreadGoalStatus,
  UserInput,
} from "@/lib/types";
import {
  normalizeApprovalPolicy,
  sandboxModeToPolicy,
  sandboxPolicyToMode,
  type SimpleApprovalPolicy,
} from "@/lib/policy";
import { exportThreadToMarkdown } from "@/lib/thread-export";
import { searchThreadItems } from "@/lib/thread-search";
import {
  appendOptimisticUserMessage,
  createInitialThreadState,
  dismissContextOverflow,
  dismissNotice,
  dismissPrediction,
  hydrateThread,
  prependEarlierTurns,
  removeOptimisticUserMessage,
  resolveServerRequest,
  setThreadGoalState,
  type ThreadViewState,
} from "@/lib/thread-reducer";
import {
  TurnPlanStrip,
  ServerRequestCard,
  UnifiedDiffView,
} from "@/components/ChatItems";
import { ThreadTimelineItem } from "@/components/ThreadTimelineItem";
import ModelSelector from "@/components/ModelSelector";
import {
  ChatComposer,
  type SlashCommandId,
} from "@/components/ChatComposer";
import { ContextMenu } from "@/components/ContextMenu";
import {
  ContextOverflowBanner,
  GoalPinBar,
  MemoryPressureBanner,
  PredictionCapsule,
  QueuedSubmissionsStrip,
  ThreadSearchBar,
} from "@/components/ChatControlStrips";
import { InspectorDrawer, type InspectorTab } from "@/components/InspectorDrawer";
import { useThreadModel, type ThreadModel } from "@/hooks/useThreadModel";
import { useThreadAttachments } from "@/hooks/useThreadAttachments";
import { useThreadQueue } from "@/hooks/useThreadQueue";
import { useThreadContextMenu } from "@/hooks/useThreadContextMenu";
import { useThreadLifecycle } from "@/hooks/useThreadLifecycle";

function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export default function ChatPage({ isActive = true }: { isActive?: boolean }) {
  const {
    client,
    initialized,
    connectionState,
    reconnectEpoch,
    serverInfo,
    config,
    models,
    skills,
    activeThreadId,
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
  const [error, setError] = useState<string | null>(null);
  const [threadNotFound, setThreadNotFound] = useState(false);
  const [readOnlyMode, setReadOnlyMode] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [connectionLost, setConnectionLost] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [showTurnDiff, setShowTurnDiff] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("context");
  const [compacting, setCompacting] = useState(false);
  const [forking, setForking] = useState(false);
  const [newChatKey, setNewChatKey] = useState(0);
  const [effort, setEffort] = useState<string | null>(null);
  const [cwdOverride, setCwdOverride] = useState("");
  const [approvalPolicy, setApprovalPolicy] = useState<SimpleApprovalPolicy>("on-request");
  const [sandboxMode, setSandboxMode] = useState<SandboxMode>("workspace-write");
  const [editingGoal, setEditingGoal] = useState(false);
  const [savingGoal, setSavingGoal] = useState(false);
  const [loadingEarlierTurns, setLoadingEarlierTurns] = useState(false);
  const [dismissedPressureBand, setDismissedPressureBand] = useState<number>(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const generationRef = useRef(0);
  const activeThreadIdRef = useRef<string | null>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;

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
    if (state.threadId) {
      activeThreadIdRef.current = state.threadId;
      setActiveThreadId(state.threadId);
    }
  }, [state.threadId, setActiveThreadId]);

  const handleSyncThreadUrl = useCallback(
    (threadId: string) => {
      if (!isActive || !threadId) return;
      const urlThread = searchParams.get("thread");
      const hasStaleNewChat = Boolean(navState?.newChat);
      if (urlThread !== threadId || hasStaleNewChat) {
        navigate(`/chat?thread=${threadId}`, {
          replace: true,
          state: navState?.forkedFrom ? { forkedFrom: navState.forkedFrom } : null,
        });
      }
    },
    [isActive, searchParams, navState?.newChat, navState?.forkedFrom, navigate],
  );

  useEffect(() => {
    if (state.reasoningEffort) {
      setEffort(state.reasoningEffort);
    } else if (typeof config?.model_reasoning_effort === "string") {
      setEffort(config.model_reasoning_effort);
    }
  }, [state.reasoningEffort, config]);

  useEffect(() => {
    if (state.cwd) {
      setCwdOverride(state.cwd);
    }
  }, [state.cwd]);

  useEffect(() => {
    if (state.approvalPolicy) {
      setApprovalPolicy(normalizeApprovalPolicy(state.approvalPolicy));
    }
  }, [state.approvalPolicy]);

  useEffect(() => {
    if (state.sandbox) {
      setSandboxMode(sandboxPolicyToMode(state.sandbox));
    }
  }, [state.sandbox]);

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
        if (isActive && inputRef.current) inputRef.current.focus();
        else navigate(activeThreadIdRef.current ? `/chat?thread=${activeThreadIdRef.current}` : "/chat");
        return;
      }
      if (!isActive) return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "N") {
        e.preventDefault();
        setNewChatKey((k) => k + 1);
        navigate("/chat", { state: { newChat: Date.now() } });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        navigate("/config");
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [navigate, isActive]);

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

  const resetUiForThreadLoad = useCallback(() => {
    setError(null);
    setSendError(null);
    setThreadNotFound(false);
    setReadOnlyMode(false);
    setShowTurnDiff(false);
    setEditingGoal(false);
    setDismissedPressureBand(0);
    setSearchOpen(false);
    setSearchQuery("");
  }, []);

  useThreadLifecycle({
    client,
    initialized,
    isActive,
    connectionState,
    reconnectEpoch,
    resumeThreadId: isActive ? resumeThreadId : null,
    newChatKey,
    newChatNonce: isActive ? newChatNonce : 0,
    threadModel,
    state,
    setState,
    generationRef,
    activeThreadIdRef,
    upsertRecentThread,
    onBeforeLoadReset: resetUiForThreadLoad,
    onSyncThreadUrl: handleSyncThreadUrl,
    setError,
    setThreadNotFound,
    setReadOnlyMode,
    setConnectionLost,
  });

  const sendOrSteerMessage = useCallback(
    async (text: string, inputItems: UserInput[]): Promise<boolean> => {
      if ((!text && inputItems.length === 0) || !state.threadId || readOnlyMode) return false;
      if (connectionState !== "open") {
        setSendError("Connection lost — waiting to reconnect before sending.");
        return false;
      }

      const clientMessageId = `client-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const effectiveCwd = cwdOverride.trim() || state.cwd || undefined;
      setSendError(null);

      const startNewTurn = async (): Promise<boolean> => {
        const previewText =
          text ||
          inputItems
            .map((part) =>
              part.type === "mention"
                ? `@${part.name}`
                : part.type === "skill"
                  ? `$${part.name}`
                  : "[attachment]",
            )
            .join(" ");
        touchRecentThread(state.threadId!, {
          preview: previewText,
          updatedAt: Math.floor(Date.now() / 1000),
        });
        const resp = await client.startTurn(state.threadId!, text, {
          model: threadModel.model || undefined,
          effort: effort || undefined,
          approvalPolicy,
          sandboxPolicy: sandboxModeToPolicy(sandboxMode, effectiveCwd),
          cwd: effectiveCwd,
          clientUserMessageId: clientMessageId,
          input: inputItems,
        });
        if (resp?.turn?.id) {
          setState((prev) => ({
            ...prev,
            cwd: effectiveCwd ?? prev.cwd,
            approvalPolicy,
            sandbox: sandboxModeToPolicy(sandboxMode, effectiveCwd),
            turnActive: true,
            activeTurnId: resp.turn.id,
          }));
        }
        return true;
      };

      setState((prev) => appendOptimisticUserMessage(prev, clientMessageId, inputItems));

      if (state.turnActive && state.activeTurnId) {
        try {
          await client.steerTurn(
            state.threadId,
            state.activeTurnId,
            text,
            clientMessageId,
            inputItems,
          );
          return true;
        } catch (steerErr) {
          const lower = String(steerErr).toLowerCase();
          const isTurnMismatch =
            lower.includes("turn") ||
            lower.includes("expected") ||
            lower.includes("not active") ||
            lower.includes("no active");
          if (isTurnMismatch && client.connectionState === "open") {
            try {
              return await startNewTurn();
            } catch (startErr) {
              setState((prev) => removeOptimisticUserMessage(prev, clientMessageId));
              setSendError(String(startErr));
              return false;
            }
          }
          setState((prev) => removeOptimisticUserMessage(prev, clientMessageId));
          setSendError(`Steer failed: ${String(steerErr)}`);
          return false;
        }
      }

      try {
        return await startNewTurn();
      } catch (e) {
        setState((prev) => removeOptimisticUserMessage(prev, clientMessageId));
        setSendError(String(e));
        return false;
      }
    },
    [
      state.threadId,
      state.turnActive,
      state.activeTurnId,
      state.cwd,
      connectionState,
      readOnlyMode,
      cwdOverride,
      approvalPolicy,
      sandboxMode,
      client,
      threadModel.model,
      effort,
      touchRecentThread,
    ],
  );

  const {
    handleQueueMessage,
    handlePromoteQueuedToSteer,
    handleDispatchNextQueued,
    handleEditQueued,
    handleRemoveQueued,
  } = useThreadQueue({
    client,
    state,
    setState,
    readOnlyMode,
    sendOrSteerMessage,
  });

  const handleLoadEarlierTurns = useCallback(async () => {
    if (!state.threadId || !state.earlierTurnsCursor || loadingEarlierTurns) return;
    setLoadingEarlierTurns(true);
    try {
      const resp = await client.listThreadTurns(state.threadId, {
        cursor: state.earlierTurnsCursor,
        limit: 20,
        sortDirection: "desc",
        itemsView: "full",
      });
      setState((prev) => prependEarlierTurns(prev, resp.data ?? [], resp.nextCursor ?? null));
    } catch (e) {
      setSendError(`Failed to load earlier turns: ${String(e)}`);
    } finally {
      setLoadingEarlierTurns(false);
    }
  }, [state.threadId, state.earlierTurnsCursor, loadingEarlierTurns, client]);

  const handleRunShellCommand = useCallback(
    async (command: string) => {
      if (!state.threadId || state.turnActive || readOnlyMode || !command.trim()) return;
      setSendError(null);
      try {
        await client.runThreadShellCommand(state.threadId, command.trim());
      } catch (e) {
        setSendError(`Shell command failed: ${String(e)}`);
      }
    },
    [state.threadId, state.turnActive, readOnlyMode, client],
  );

  const handleSaveGoal = useCallback(
    async (payload: { objective: string; status: ThreadGoalStatus; tokenBudget: number | null }) => {
      if (!state.threadId || savingGoal) return;
      setSavingGoal(true);
      setSendError(null);
      try {
        const resp = await client.setThreadGoal(state.threadId, payload);
        if (resp?.goal) {
          setState((prev) => setThreadGoalState(prev, resp.goal));
        }
        setEditingGoal(false);
      } catch (e) {
        setSendError(`Goal save failed: ${String(e)}`);
      } finally {
        setSavingGoal(false);
      }
    },
    [state.threadId, savingGoal, client],
  );

  const handleClearGoal = useCallback(async () => {
    if (!state.threadId || savingGoal) return;
    setSavingGoal(true);
    try {
      await client.clearThreadGoal(state.threadId);
      setState((prev) => setThreadGoalState(prev, null));
      setEditingGoal(false);
    } catch (e) {
      setSendError(`Goal clear failed: ${String(e)}`);
    } finally {
      setSavingGoal(false);
    }
  }, [state.threadId, savingGoal, client]);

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

  const handleFork = useCallback(async (lastTurnId?: string | null) => {
    if (!state.threadId || forking) return;
    const sourceId = state.threadId;
    const baseTitle = (state.threadName || "New Chat").replace(/\s*\(Fork\)$/i, "");
    const forkTitle = `${baseTitle} (Fork)`;
    setForking(true);
    try {
      const resp = await client.forkThread(sourceId, lastTurnId ?? null);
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

  const handleRevertBeforeTurn = useCallback(
    async (turnId: string) => {
      if (!state.threadId || state.turnActive) return;
      setSendError(null);
      try {
        await client.revertThread(state.threadId, turnId);
        const readResp = await client.readThread(state.threadId);
        const nextGen = generationRef.current;
        setState((prev) =>
          hydrateThread(prev, nextGen, {
            thread: readResp.thread,
            model: prev.model,
            modelProvider: prev.modelProvider,
            reasoningEffort: prev.reasoningEffort,
            approvalPolicy: prev.approvalPolicy,
            sandbox: prev.sandbox,
            cwd: prev.cwd,
          }),
        );
      } catch (e) {
        setSendError(`Revert failed: ${String(e)}`);
      }
    },
    [state.threadId, state.turnActive, client],
  );

  const handleStartReview = useCallback(async () => {
    if (!state.threadId || state.turnActive) return;
    setSendError(null);
    try {
      const resp = await client.startReview(state.threadId, { type: "uncommittedChanges" });
      if (resp?.turn?.id) {
        setState((prev) => ({ ...prev, turnActive: true, activeTurnId: resp.turn.id }));
      }
    } catch (e) {
      setSendError(`Review failed: ${String(e)}`);
    }
  }, [state.threadId, state.turnActive, client]);

  const handleExportMarkdown = useCallback(() => {
    const markdown = exportThreadToMarkdown(state);
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    const safeName = (state.threadName || state.threadId || "codex-session")
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    anchor.href = url;
    anchor.download = `${safeName || "codex-session"}.md`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }, [state]);

  const handleSearchFiles = useCallback(
    async (query: string) => {
      const root = cwdOverride.trim() || state.cwd;
      if (!root) return [];
      const resp = await client.fuzzyFileSearch(query, [root]);
      return resp?.files ?? [];
    },
    [client, cwdOverride, state.cwd],
  );

  const {
    draftInsert,
    droppedFiles,
    openFilePickerNonce,
    paneDragging,
    handleUploadFile,
    handleRemoveStagedFile,
    insertIntoComposer,
    triggerFilePicker,
    handlePaneDragEnter,
    handlePaneDragOver,
    handlePaneDragLeave,
    handlePaneDrop,
  } = useThreadAttachments({
    client,
    codexHome: serverInfo?.codexHome,
    threadId: state.threadId,
  });

  const handleNewChatAction = useCallback(() => {
    setNewChatKey((k) => k + 1);
    navigate("/chat", { state: { newChat: Date.now() } });
  }, [navigate]);

  const handleToggleInspector = useCallback(() => {
    setInspectorOpen((prev) => !prev);
  }, []);

  const handleToggleTurnDiff = useCallback(() => {
    setShowTurnDiff((prev) => !prev);
  }, []);

  const { contextMenu, closeContextMenu, openMessageContextMenu, openCanvasContextMenu } =
    useThreadContextMenu({
      readOnlyMode,
      turnActive: state.turnActive,
      itemCount: state.items.length,
      hasTurnDiff: Boolean(state.turnDiff),
      forking,
      compacting,
      inspectorOpen,
      showTurnDiff,
      insertIntoComposer,
      onToggleInspector: handleToggleInspector,
      onToggleTurnDiff: handleToggleTurnDiff,
      onNewChat: handleNewChatAction,
      onTriggerAttach: triggerFilePicker,
      onCompact: handleCompact,
      onFork: handleFork,
      onRevertBeforeTurn: handleRevertBeforeTurn,
      onExportMarkdown: handleExportMarkdown,
    });

  const handleFetchRemoteDiff = useCallback(
    (targetCwd: string) => client.gitDiffToRemote(targetCwd),
    [client],
  );

  const handleFetchSummary = useCallback(
    async (threadId: string) => {
      const resp = await client.getConversationSummary(threadId);
      return resp?.summary ?? null;
    },
    [client],
  );

  const handleSlashCommand = useCallback(
    (commandName: SlashCommandId) => {
      switch (commandName) {
        case "new":
          setNewChatKey((k) => k + 1);
          navigate("/chat", { state: { newChat: Date.now() } });
          break;
        case "compact":
          handleCompact();
          break;
        case "fork":
          handleFork();
          break;
        case "diff":
          setInspectorTab("diff");
          setInspectorOpen(true);
          break;
        case "review":
          handleStartReview();
          break;
        case "inspector":
          setInspectorOpen((prev) => !prev);
          break;
        case "export":
          handleExportMarkdown();
          break;
        case "tools":
          navigate("/tools");
          break;
        case "goal":
          setEditingGoal(true);
          break;
        case "find":
          setSearchOpen(true);
          break;
        default:
          break;
      }
    },
    [navigate, handleCompact, handleFork, handleStartReview, handleExportMarkdown],
  );

  const handleServerRequestRespond = useCallback(
    (req: PendingServerRequest, result: unknown) => {
      client.respondToServer(req.requestId, result);
      setState((prev) => resolveServerRequest(prev, req.requestId));
    },
    [client],
  );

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

  const pressureBand = contextRatio
    ? contextRatio.pct >= 90
      ? 90
      : contextRatio.pct >= 80
        ? 80
        : 0
    : 0;
  const showPressureBanner = Boolean(
    contextRatio && pressureBand > 0 && pressureBand > dismissedPressureBand,
  );

  const searchMatches = useMemo(
    () => (searchOpen ? searchThreadItems(state.items, searchQuery) : []),
    [searchOpen, state.items, searchQuery],
  );

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [searchQuery, searchOpen]);

  const activeSearchMatch =
    searchMatches.length > 0 ? searchMatches[activeMatchIndex % searchMatches.length] : null;

  useEffect(() => {
    if (!activeSearchMatch || !scrollRef.current) return;
    const targetEl = scrollRef.current.querySelector(
      `[data-thread-item-id="${CSS.escape ? CSS.escape(activeSearchMatch.itemId) : activeSearchMatch.itemId}"]`,
    );
    if (targetEl && "scrollIntoView" in targetEl) {
      targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeSearchMatch]);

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

  return (
    <div className="flex min-h-0 flex-1">
    <div className="flex min-w-0 min-h-0 flex-1 flex-col">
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
          <button
            type="button"
            onClick={() => handleFork()}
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
          <button
            type="button"
            onClick={() => setSearchOpen((prev) => !prev)}
            className={cn(
              "hidden sm:flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors",
              searchOpen
                ? "border-accent/50 bg-accent/15 text-accent"
                : "border-border-subtle bg-bg-surface text-text-secondary hover:border-border-default hover:text-text-primary",
            )}
            title="Search in thread (Shift+Cmd/Ctrl+F)"
            aria-label="Search in thread"
          >
            <Search className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => setEditingGoal((prev) => !prev)}
            className={cn(
              "hidden sm:flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors",
              state.goal || editingGoal
                ? "border-accent/50 bg-accent/15 text-accent"
                : "border-border-subtle bg-bg-surface text-text-secondary hover:border-border-default hover:text-text-primary",
            )}
            title={state.goal ? `Goal: ${state.goal.objective}` : "Pin thread goal & token budget"}
            aria-label="Pin thread goal"
          >
            <Target className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={handleExportMarkdown}
            disabled={state.items.length === 0}
            className="hidden sm:flex items-center gap-1 rounded-md border border-border-subtle bg-bg-surface px-2 py-1 text-xs text-text-secondary hover:border-border-default hover:text-text-primary disabled:opacity-40 transition-colors"
            title="Export conversation as Markdown"
          >
            <Download className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => setInspectorOpen((prev) => !prev)}
            className={cn(
              "flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors",
              inspectorOpen
                ? "border-accent/50 bg-accent/15 text-accent"
                : "border-border-subtle bg-bg-surface text-text-secondary hover:border-border-default hover:text-text-primary",
            )}
            title="Toggle Inspector (context, diff, activity)"
          >
            <PanelRight className="h-3.5 w-3.5" />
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

      {state.authRecovery && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning"
        >
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span>
            Auth recovery ({state.authRecovery.provider}): {state.authRecovery.message}
          </span>
        </div>
      )}

      {showPressureBanner && contextRatio && (
        <MemoryPressureBanner
          used={contextRatio.used}
          windowSize={contextRatio.windowSize}
          pct={contextRatio.pct}
          compacting={compacting}
          forking={forking}
          turnActive={state.turnActive}
          onCompact={() => {
            void handleCompact();
          }}
          onFork={() => {
            void handleFork();
          }}
          onDismiss={() => setDismissedPressureBand(pressureBand)}
        />
      )}

      {state.contextOverflow && (
        <ContextOverflowBanner
          message={state.contextOverflow.message}
          compacting={compacting}
          forking={forking}
          turnActive={state.turnActive}
          onCompact={() => {
            void handleCompact();
          }}
          onFork={() => {
            void handleFork();
          }}
          onDismiss={() => setState((prev) => dismissContextOverflow(prev))}
        />
      )}

      <GoalPinBar
        goal={state.goal}
        editing={editingGoal}
        ephemeral={state.ephemeral}
        saving={savingGoal}
        onStartEdit={() => setEditingGoal(true)}
        onCancelEdit={() => setEditingGoal(false)}
        onSave={(payload) => {
          void handleSaveGoal(payload);
        }}
        onClear={() => {
          void handleClearGoal();
        }}
      />

      <ThreadSearchBar
        open={searchOpen}
        query={searchQuery}
        matchCount={searchMatches.length}
        activeMatchIndex={
          searchMatches.length > 0 ? activeMatchIndex % searchMatches.length : 0
        }
        onQueryChange={setSearchQuery}
        onPrev={() =>
          setActiveMatchIndex((idx) =>
            searchMatches.length > 0
              ? (idx - 1 + searchMatches.length) % searchMatches.length
              : 0,
          )
        }
        onNext={() =>
          setActiveMatchIndex((idx) =>
            searchMatches.length > 0 ? (idx + 1) % searchMatches.length : 0,
          )
        }
        onClose={() => {
          setSearchOpen(false);
          setSearchQuery("");
        }}
      />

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
              : notice.severity === "info"
                ? "border-info/30 bg-info/10 text-info"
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
        onContextMenu={openCanvasContextMenu}
        onDragEnter={handlePaneDragEnter}
        onDragOver={handlePaneDragOver}
        onDragLeave={handlePaneDragLeave}
        onDrop={handlePaneDrop}
        className="relative min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        {paneDragging && (
          <div className="pointer-events-none sticky top-2 z-30 mx-auto mb-3 flex max-w-md items-center justify-center gap-2 rounded-lg border border-dashed border-accent bg-bg-surface/95 px-4 py-3 text-xs font-medium text-accent shadow-lg">
            <Upload className="h-4 w-4" />
            <span>Drop files or images anywhere to attach</span>
          </div>
        )}
        <div className="mx-auto max-w-3xl space-y-2">
          {state.earlierTurnsCursor && (
            <div className="flex justify-center pb-2">
              <button
                type="button"
                onClick={() => void handleLoadEarlierTurns()}
                disabled={loadingEarlierTurns}
                className="inline-flex items-center gap-1.5 rounded-full border border-border-default bg-bg-surface px-3 py-1 text-xs text-text-secondary hover:border-accent/50 hover:text-text-primary disabled:opacity-40"
              >
                {loadingEarlierTurns ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <History className="h-3 w-3" />
                )}
                {loadingEarlierTurns ? "Loading earlier turns..." : "Load earlier turns"}
              </button>
            </div>
          )}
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

          {state.items.map((item, idx) => {
            const itemKey = item.id || String(idx);
            return (
              <ThreadTimelineItem
                key={itemKey}
                item={item}
                itemKey={itemKey}
                itemTurnId={item.id ? state.itemTurnIds[item.id] : undefined}
                isSearchHit={activeSearchMatch?.itemId === itemKey}
                turnActive={state.turnActive}
                readOnlyMode={readOnlyMode}
                streamingText={state.streamingMessages[item.id]}
                streamingReasoning={state.streamingReasoning[item.id]}
                streamingCommandOutput={state.streamingCommandOutput[item.id]}
                streamingPlan={state.streamingPlans[item.id]}
                streamingMcpProgress={state.streamingMcpProgress[item.id]}
                onRevertBeforeTurn={handleRevertBeforeTurn}
                onFork={handleFork}
                onOpenMessageContextMenu={openMessageContextMenu}
              />
            );
          })}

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

      <QueuedSubmissionsStrip
        items={state.queuedSubmissions}
        canPromoteSteer={Boolean(state.turnActive && state.activeTurnId)}
        pausedOnError={Boolean(!state.turnActive && state.lastTurnFailed)}
        onPromoteSteer={(item) => {
          void handlePromoteQueuedToSteer(item);
        }}
        onEdit={handleEditQueued}
        onRemove={handleRemoveQueued}
        onDispatchNext={() => {
          void handleDispatchNextQueued();
        }}
      />

      <PredictionCapsule
        prediction={!state.turnActive && !readOnlyMode ? state.prediction : null}
        onAccept={(text) => {
          insertIntoComposer(text, false);
          setState((prev) => dismissPrediction(prev));
        }}
        onDismiss={() => setState((prev) => dismissPrediction(prev))}
      />

      <ChatComposer
        inputRef={inputRef}
        threadId={state.threadId}
        disabled={readOnlyMode}
        turnActive={state.turnActive}
        activeTurnId={state.activeTurnId}
        cwd={cwdOverride}
        approvalPolicy={approvalPolicy}
        sandboxMode={sandboxMode}
        skills={skills}
        sendError={sendError}
        onCwdChange={setCwdOverride}
        onApprovalPolicyChange={setApprovalPolicy}
        onSandboxModeChange={setSandboxMode}
        onSearchFiles={handleSearchFiles}
        onUploadFile={handleUploadFile}
        onRemoveStagedFile={handleRemoveStagedFile}
        draftInsert={draftInsert}
        externalFiles={droppedFiles}
        openFilePickerNonce={openFilePickerNonce}
        onSlashCommand={handleSlashCommand}
        onSend={(parts, displayText) => sendOrSteerMessage(displayText, parts)}
        onQueue={handleQueueMessage}
        onRunShellCommand={handleRunShellCommand}
        onInterrupt={handleInterrupt}
      />
      <ContextMenu menu={contextMenu} onClose={closeContextMenu} />
    </div>
    <InspectorDrawer
      open={inspectorOpen}
      activeTab={inspectorTab}
      onTabChange={setInspectorTab}
      onClose={() => setInspectorOpen(false)}
      state={state}
      cwd={cwdOverride || state.cwd || ""}
      model={threadModel.model}
      effort={effort}
      approvalPolicy={approvalPolicy}
      sandboxMode={sandboxMode}
      compacting={compacting}
      onCompact={handleCompact}
      onFetchRemoteDiff={handleFetchRemoteDiff}
      onFetchSummary={handleFetchSummary}
    />
    </div>
  );
}

