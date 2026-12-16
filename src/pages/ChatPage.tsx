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
  GitPullRequest,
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
import {
  useCodexActions,
  useCodexActiveThread,
  useCodexRuntime,
} from "@/contexts/CodexContext";
import { cn, formatTime } from "@/lib/utils";
import { BotThreadBadgeFor } from "@/components/BotThreadBadge";
import type {
  PendingServerRequest,
  SandboxMode,
  ThreadGoalStatus,
  ThreadItem,
  UserInput,
} from "@/lib/types";
import {
  sandboxModeToPolicy,
  type SimpleApprovalPolicy,
} from "@/lib/policy";
import { exportThreadToMarkdown } from "@/lib/thread-export";
import {
  fastServiceTier,
  isFastTierId,
  LOGICAL_FAST_TIER,
  readStoredFastMode,
  writeStoredFastMode,
} from "@/lib/service-tier";
import { sanitizeSafeFilename, triggerUtf8Download } from "@/lib/text-encoding";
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
import { CodeReviewModal, type ReviewMode } from "@/components/CodeReviewModal";
import { countDiffLines } from "@/lib/diff-stats";
import type { TurnFileChangeSummary } from "@/lib/structured-output";
import type { ReviewTarget } from "@/lib/protocol/generated/v2/ReviewTarget";
import { ActiveWorkStrip, LiveElapsed } from "@/components/ChatTiming";
import { ProcessTraceGroup } from "@/components/ProcessTraceGroup";
import { ProcessVisibilityControl } from "@/components/ProcessVisibilityControl";
import {
  VirtualizedTimelineList,
  type VirtualTimelineRow,
  type VirtualizedTimelineListHandle,
} from "@/components/VirtualizedTimelineList";
import { resolveActiveTurnStartedAtMs } from "@/lib/timing";
import {
  buildTimelineSegments,
  countProcessItems,
  getStoredProcessVisibility,
  nextProcessVisibilityMode,
  resolveProcessGroupDisplay,
  reuseStableTimelineSegments,
  saveProcessVisibility,
  type ProcessGroupEntry,
  type ProcessVisibilityMode,
  type TimelineSegment,
} from "@/lib/process-visibility";
import ModelSelector from "@/components/ModelSelector";
import { resolveNewThreadModel, resolveThreadDefaultModel } from "@/lib/models";
import { useModelCatalogVersion } from "@/lib/magpie-sync";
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
import { findPreviousTurnId } from "@/lib/message-edit";
import {
  fetchThreadCheckpoints,
  previewWorkspaceCheckpoint,
  restoreWorkspaceCheckpoint,
  type TurnCheckpoint,
} from "@/lib/checkpoints";
import { buildPinnedContextBrief } from "@/lib/context-prune";
import { extractComposerContextFromThread } from "@/lib/prompt-autocomplete";

function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export default function ChatPage({ isActive = true }: { isActive?: boolean }) {
  const {
    client,
    setActiveThreadId,
    upsertRecentThread,
    touchRecentThread,
    replaceRecentThread,
  } = useCodexActions();
  const {
    initialized,
    connectionState,
    reconnectEpoch,
    serverInfo,
    config,
    models,
    skills,
  } = useCodexRuntime();
  const { activeThreadId } = useCodexActiveThread();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const resumeThreadId = searchParams.get("thread");
  const navState = location.state as {
    newChat?: number;
    forkedFrom?: string;
    seedDraft?: {
      nonce: number;
      targetThreadId: string;
      text: string;
    };
    pendingResend?: {
      nonce: number;
      targetThreadId: string;
      text: string;
      input: UserInput[];
    };
  } | null;
  const newChatNonce = navState?.newChat ?? 0;
  const [forkBanner, setForkBanner] = useState<string | null>(null);

  useEffect(() => {
    if (navState?.forkedFrom) {
      setForkBanner(`已从 ${navState.forkedFrom.slice(0, 8)} 创建新分支`);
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
  const [fastEnabled, setFastEnabled] = useState(false);
  const fastChoiceRef = useRef<{ scope: string; enabled: boolean } | null>(null);
  const [cwdOverride, setCwdOverride] = useState("");
  const approvalPolicy: SimpleApprovalPolicy = "never";
  const sandboxMode: SandboxMode = "danger-full-access";
  const [editingGoal, setEditingGoal] = useState(false);
  const [savingGoal, setSavingGoal] = useState(false);
  const [loadingEarlierTurns, setLoadingEarlierTurns] = useState(false);
  const [dismissedPressureBand, setDismissedPressureBand] = useState<number>(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [editingItemKey, setEditingItemKey] = useState<string | null>(null);
  const [processVisibility, setProcessVisibility] = useState<ProcessVisibilityMode>(() =>
    getStoredProcessVisibility(),
  );
  const [expandedProcessGroups, setExpandedProcessGroups] = useState<Record<string, boolean>>({});
  const [turnCheckpoints, setTurnCheckpoints] = useState<Record<string, TurnCheckpoint>>({});
  const [restoreUndoBanner, setRestoreUndoBanner] = useState<{
    message: string;
    backupCheckpointId: string;
  } | null>(null);
  const [undoingRestore, setUndoingRestore] = useState(false);
  const [pinnedItemIds, setPinnedItemIds] = useState<string[]>([]);
  const pinnedItemIdSet = useMemo(() => new Set(pinnedItemIds), [pinnedItemIds]);
  const prevTimelineSegmentsRef = useRef<TimelineSegment[]>([]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const timelineListRef = useRef<VirtualizedTimelineListHandle>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const generationRef = useRef(0);
  const activeThreadIdRef = useRef<string | null>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const suppressRevertSyncRef = useRef(false);
  const consumedPendingResendNonceRef = useRef(0);
  const consumedSeedDraftNonceRef = useRef(0);

  // Bumps when 配置 → Magpie 模型同步 saves a new default model or catalog.
  const catalogVersion = useModelCatalogVersion();

  const newThreadModel: ThreadModel = useMemo(
    () =>
      resolveNewThreadModel({
        serverModels: models,
        configuredModel: typeof config?.model === "string" ? config.model : "",
        configuredProvider: typeof config?.model_provider === "string" ? config.model_provider : "openai",
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [config, models, catalogVersion],
  );

  const defaultModel: ThreadModel = useMemo(
    () =>
      resolveThreadDefaultModel({
        stateModel: state.model,
        stateModelProvider: state.modelProvider,
        serverModels: models,
        configuredModel: typeof config?.model === "string" ? config.model : "",
        configuredProvider: typeof config?.model_provider === "string" ? config.model_provider : "openai",
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [config, models, state.model, state.modelProvider, catalogVersion],
  );

  const { selected: threadModel, setSelected: setThreadModel } = useThreadModel(
    state.threadId,
    defaultModel,
  );

  const [editingName, setEditingName] = useState(false);
  const [editNameValue, setEditNameValue] = useState("");
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [startingReview, setStartingReview] = useState(false);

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

  const selectedFastTier = useMemo(() => {
    const entry = models.find(
      (item) => item.model === threadModel.model || item.id === threadModel.model,
    );
    return fastServiceTier(entry);
  }, [models, threadModel.model]);

  const turnServiceTier = selectedFastTier ? (fastEnabled ? LOGICAL_FAST_TIER : "default") : undefined;

  useEffect(() => {
    const modelId = threadModel.model;
    const pendingScope = `new:${modelId}`;
    const scope = `${state.threadId ?? "new"}:${modelId}`;
    if (state.threadId && fastChoiceRef.current?.scope === pendingScope) {
      fastChoiceRef.current = { scope, enabled: fastChoiceRef.current.enabled };
    }
    if (fastChoiceRef.current?.scope === scope) {
      setFastEnabled(fastChoiceRef.current.enabled);
      return;
    }
    if (!selectedFastTier) {
      setFastEnabled(false);
      return;
    }
    if (isFastTierId(state.serviceTier)) {
      setFastEnabled(true);
      return;
    }
    const stored = readStoredFastMode(modelId);
    setFastEnabled(stored === true);
  }, [threadModel.model, state.threadId, state.serviceTier, selectedFastTier]);

  const handleFastModeChange = useCallback(
    (enabled: boolean) => {
      const modelId = threadModel.model;
      const scope = `${state.threadId ?? "new"}:${modelId}`;
      fastChoiceRef.current = { scope, enabled };
      setFastEnabled(enabled);
      writeStoredFastMode(modelId, enabled);
      setState((prev) => ({
        ...prev,
        serviceTier: enabled ? LOGICAL_FAST_TIER : null,
      }));
    },
    [threadModel.model, state.threadId],
  );

  useEffect(() => {
    if (state.cwd) {
      setCwdOverride(state.cwd);
    }
  }, [state.cwd]);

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

  const handleProcessVisibilityChange = useCallback((nextMode: ProcessVisibilityMode) => {
    setProcessVisibility(nextMode);
    saveProcessVisibility(nextMode);
    setExpandedProcessGroups({});
  }, []);

  const handleCycleProcessVisibility = useCallback(() => {
    setProcessVisibility((prev) => {
      const nextMode = nextProcessVisibilityMode(prev);
      saveProcessVisibility(nextMode);
      return nextMode;
    });
    setExpandedProcessGroups({});
  }, []);

  const handleToggleProcessGroup = useCallback((groupId: string, nextExpanded: boolean) => {
    setExpandedProcessGroups((prev) => ({ ...prev, [groupId]: nextExpanded }));
  }, []);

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
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "e") {
        e.preventDefault();
        handleCycleProcessVisibility();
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
  }, [navigate, isActive, handleCycleProcessVisibility]);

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
    if (timelineListRef.current) {
      timelineListRef.current.scrollToBottom("smooth");
    } else {
      scrollRef.current?.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: "smooth",
      });
    }
    setScrolledUp(false);
  }, []);

  const resetUiForThreadLoad = useCallback(() => {
    setError(null);
    setSendError(null);
    setThreadNotFound(false);
    setReadOnlyMode(false);
    setShowTurnDiff(false);
    setEditingGoal(false);
    setEditingItemKey(null);
    setTurnCheckpoints({});
    setRestoreUndoBanner(null);
    setDismissedPressureBand(0);
    setSearchOpen(false);
    setSearchQuery("");
    setExpandedProcessGroups({});
  }, []);

  useEffect(() => {
    if (!state.threadId || state.ephemeral) {
      setTurnCheckpoints({});
      return;
    }
    let cancelled = false;
    fetchThreadCheckpoints(state.threadId)
      .then((indexed) => {
        if (!cancelled) setTurnCheckpoints(indexed);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [state.threadId, state.ephemeral, state.turnActive, state.activeTurnId]);

  useEffect(() => {
    if (!state.threadId) {
      setPinnedItemIds([]);
      return;
    }
    try {
      const raw = sessionStorage.getItem(`codex-web-pins:${state.threadId}`);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      setPinnedItemIds(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
    } catch {
      setPinnedItemIds([]);
    }
  }, [state.threadId]);

  const handleTogglePinItem = useCallback(
    (itemId: string) => {
      if (!itemId) return;
      setPinnedItemIds((prev) => {
        const next = prev.includes(itemId)
          ? prev.filter((id) => id !== itemId)
          : [...prev, itemId];
        if (state.threadId) {
          try {
            if (next.length > 0) {
              sessionStorage.setItem(`codex-web-pins:${state.threadId}`, JSON.stringify(next));
            } else {
              sessionStorage.removeItem(`codex-web-pins:${state.threadId}`);
            }
          } catch {
            // sessionStorage unavailable
          }
        }
        return next;
      });
    },
    [state.threadId],
  );

  const handleJumpToItem = useCallback((itemId: string) => {
    if (!itemId) return;
    if (timelineListRef.current?.scrollToItemKey(itemId, "smooth")) {
      return;
    }
    const container = scrollRef.current;
    if (!container) return;
    const el = container.querySelector(`[data-thread-item-id="${CSS.escape(itemId)}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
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
    newThreadModel,
    state,
    setState,
    generationRef,
    activeThreadIdRef,
    suppressRevertSyncRef,
    upsertRecentThread,
    onBeforeLoadReset: resetUiForThreadLoad,
    onReplaceEmptyThread: replaceRecentThread,
    onSyncThreadUrl: handleSyncThreadUrl,
    setError,
    setThreadNotFound,
    setReadOnlyMode,
    setConnectionLost,
  });

  // 空白新会话（还没发过消息）激活时自动聚焦输入框：新建、切回该 Tab、从其他页面返回都会触发。
  // 用户正在别的输入控件或弹窗里操作时不抢焦点。
  const isEmptyDraftView =
    Boolean(state.threadId) && state.items.length === 0 && !state.turnActive;
  useEffect(() => {
    if (!isActive || readOnlyMode || !isEmptyDraftView) return;
    const raf = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el || el.disabled) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== el && active !== document.body) {
        const busyElsewhere =
          active instanceof HTMLInputElement ||
          active instanceof HTMLTextAreaElement ||
          active instanceof HTMLSelectElement ||
          active.isContentEditable ||
          active.closest('[role="dialog"]') !== null;
        if (busyElsewhere) return;
      }
      el.focus({ preventScroll: true });
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
    return () => cancelAnimationFrame(raf);
  }, [isActive, readOnlyMode, isEmptyDraftView, state.threadId]);

  const sendOrSteerMessage = useCallback(
    async (text: string, inputItems: UserInput[]): Promise<boolean> => {
      if ((!text && inputItems.length === 0) || !state.threadId || readOnlyMode) return false;
      if (connectionState !== "open") {
        setSendError("连接已断开，正在等待重连后再发送。");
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
                  : "[附件]",
            )
            .join(" ");
        touchRecentThread(state.threadId!, {
          preview: previewText,
          updatedAt: Math.floor(Date.now() / 1000),
        });
        const resp = await client.startTurn(state.threadId!, text, {
          model: threadModel.model || undefined,
          effort: effort || undefined,
          serviceTier: turnServiceTier,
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
          setSendError(`引导执行失败：${String(steerErr)}`);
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
      turnServiceTier,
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
      setSendError(`加载更早轮次失败：${String(e)}`);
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
        setSendError(`Shell 命令执行失败：${String(e)}`);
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
        setSendError(`保存目标失败：${String(e)}`);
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
      setSendError(`清除目标失败：${String(e)}`);
    } finally {
      setSavingGoal(false);
    }
  }, [state.threadId, savingGoal, client]);

  const handleInterrupt = useCallback(async () => {
    if (!state.threadId || !state.activeTurnId) return;
    try {
      await client.interruptTurn(state.threadId, state.activeTurnId);
    } catch (e) {
      setSendError(`中断执行失败：${String(e)}`);
    }
  }, [state.threadId, state.activeTurnId, client]);

  const handleCompact = useCallback(async () => {
    if (!state.threadId || compacting) return;
    setCompacting(true);
    try {
      await client.compactThread(state.threadId);
    } catch (e) {
      setSendError(`压缩上下文失败：${String(e)}`);
    } finally {
      setCompacting(false);
    }
  }, [state.threadId, compacting, client]);

  const handleFork = useCallback(async (lastTurnId?: string | null) => {
    if (!state.threadId || forking) return;
    const sourceId = state.threadId;
    const baseTitle = (state.threadName || "新对话").replace(/\s*\((?:Fork|分支)\)$/i, "");
    const forkTitle = `${baseTitle} (分支)`;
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
      const message = `创建分支失败：${String(e)}`;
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
      suppressRevertSyncRef.current = true;
      try {
        const revertResp = await client.revertThread(state.threadId, turnId);
        const baseThread = revertResp?.thread ?? (await client.readThread(state.threadId, false)).thread;
        const turnsResp = await client.listThreadTurns(state.threadId, {
          cursor: revertResp?.turnsBackwardsCursor ?? null,
          limit: 20,
          sortDirection: "desc",
          itemsView: "full",
        });
        const chronologicalTurns = [...(turnsResp.data ?? [])].reverse();
        const hydratedThread =
          chronologicalTurns.length > 0
            ? { ...baseThread, turns: chronologicalTurns }
            : baseThread;
        const nextGen = generationRef.current;
        setState((prev) => ({
          ...hydrateThread(prev, nextGen, {
            thread: hydratedThread,
            earlierTurnsCursor: turnsResp.nextCursor ?? null,
            model: prev.model,
            modelProvider: prev.modelProvider,
            reasoningEffort: prev.reasoningEffort,
            serviceTier: prev.serviceTier,
            approvalPolicy: prev.approvalPolicy,
            sandbox: prev.sandbox,
            cwd: prev.cwd,
          }),
          goal: prev.goal,
        }));
      } catch (e) {
        setSendError(`回退失败：${String(e)}`);
      } finally {
        setTimeout(() => {
          suppressRevertSyncRef.current = false;
        }, 600);
      }
    },
    [state.threadId, state.turnActive, client],
  );

  const handleStartReview = useCallback(() => {
    if (!state.threadId || state.turnActive) return;
    setSendError(null);
    setReviewModalOpen(true);
  }, [state.threadId, state.turnActive]);

  const handleConfirmReview = useCallback(
    async (target: ReviewTarget, mode: ReviewMode) => {
      if (startingReview) return;
      if (mode === "inline" && (!state.threadId || state.turnActive)) return;
      setStartingReview(true);
      setSendError(null);
      try {
        if (mode === "detached") {
          const effectiveCwd = cwdOverride.trim() || state.cwd || undefined;
          const started = await client.startThread({
            cwd: effectiveCwd,
            model: threadModel.model || null,
            modelProvider: threadModel.modelProvider || null,
          });
          let reviewThread = started.thread;
          const reviewLabel =
            target.type === "baseBranch"
              ? `代码评审 (${target.branch})`
              : target.type === "commit"
                ? `代码评审 (${target.sha.slice(0, 7)})`
                : target.type === "custom"
                  ? "代码评审 (自定义)"
                  : "代码评审 (未提交改动)";
          try {
            await client.setThreadName(reviewThread.id, reviewLabel);
            reviewThread = { ...reviewThread, name: reviewLabel };
          } catch {
            // ignore rename failure
          }
          upsertRecentThread(reviewThread);
          const resp = await client.startReview(reviewThread.id, target);
          setReviewModalOpen(false);
          navigate(`/chat?thread=${resp.reviewThreadId || reviewThread.id}`);
          return;
        }

        const resp = await client.startReview(state.threadId!, target);
        setReviewModalOpen(false);
        if (resp?.turn?.id) {
          setState((prev) => ({ ...prev, turnActive: true, activeTurnId: resp.turn.id }));
        }
      } catch (e) {
        setSendError(`代码审查启动失败：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setStartingReview(false);
      }
    },
    [
      startingReview,
      state.threadId,
      state.turnActive,
      state.cwd,
      cwdOverride,
      client,
      threadModel.model,
      threadModel.modelProvider,
      upsertRecentThread,
      navigate,
    ],
  );

  const handleExportMarkdown = useCallback(() => {
    const markdown = exportThreadToMarkdown(state);
    const safeName = sanitizeSafeFilename(
      state.threadName || state.threadId || "codex-session",
      "codex-session",
    );
    triggerUtf8Download(markdown, `${safeName}.md`, "text/markdown", { bom: true });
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
    consumeDraftInsert,
    consumeDroppedFiles,
    consumeOpenFilePicker,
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

  const waitForTurnIdle = useCallback(
    (threadId: string, timeoutMs = 5000): Promise<boolean> =>
      new Promise((resolve) => {
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsub();
          resolve(ok);
        };
        const unsub = client.onNotification((method, params) => {
          if (method !== "turn/completed") return;
          const notifThreadId = (params as { threadId?: string } | null)?.threadId;
          if (notifThreadId === threadId) {
            finish(true);
          }
        });
        const timer = setTimeout(() => finish(false), timeoutMs);
      }),
    [client],
  );

  const handleEditAndResend = useCallback(
    async (
      turnId: string,
      parts: UserInput[],
      displayText: string,
      options?: { restoreCheckpointId?: string },
    ): Promise<string | null> => {
      if (!state.threadId || readOnlyMode) return "当前会话为只读模式，无法编辑重跑。";
      if (connectionState !== "open") return "连接已断开，请等待重连后再重试。";
      const threadId = state.threadId;
      setSendError(null);

      if (state.turnActive && state.activeTurnId) {
        const idlePromise = waitForTurnIdle(threadId, 5000);
        try {
          await client.interruptTurn(threadId, state.activeTurnId);
        } catch (err) {
          return `中断当前轮次失败：${err instanceof Error ? err.message : String(err)}`;
        }
        const settled = await idlePromise;
        if (!settled) {
          return "当前轮次未能在预期时间内停止，请先点击停止后再试。";
        }
      }

      if (options?.restoreCheckpointId) {
        try {
          const restoreOut = await restoreWorkspaceCheckpoint(options.restoreCheckpointId);
          if (restoreOut.backupCheckpoint) {
            setRestoreUndoBanner({
              message: `已恢复工作区至该轮前快照（还原 ${restoreOut.filesRestored} 个文件，清理 ${restoreOut.filesDeleted} 个新增文件）`,
              backupCheckpointId: restoreOut.backupCheckpoint.checkpointId,
            });
          }
        } catch (restoreErr) {
          return `恢复工作区快照失败（未回退对话）：${
            restoreErr instanceof Error ? restoreErr.message : String(restoreErr)
          }`;
        }
      }

      suppressRevertSyncRef.current = true;
      try {
        const revertResp = await client.revertThread(threadId, turnId);
        const baseThread = revertResp?.thread ?? (await client.readThread(threadId, false)).thread;
        const turnsResp = await client.listThreadTurns(threadId, {
          cursor: revertResp?.turnsBackwardsCursor ?? null,
          limit: 20,
          sortDirection: "desc",
          itemsView: "full",
        });
        const chronologicalTurns = [...(turnsResp.data ?? [])].reverse();
        const hydratedThread =
          chronologicalTurns.length > 0
            ? { ...baseThread, turns: chronologicalTurns }
            : baseThread;
        const nextGen = generationRef.current;
        const clientMessageId = `client-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const effectiveCwd = cwdOverride.trim() || state.cwd || undefined;

        setState((prev) =>
          appendOptimisticUserMessage(
            {
              ...hydrateThread(prev, nextGen, {
                thread: hydratedThread,
                earlierTurnsCursor: turnsResp.nextCursor ?? null,
                model: prev.model,
                modelProvider: prev.modelProvider,
                reasoningEffort: prev.reasoningEffort,
                serviceTier: prev.serviceTier,
                approvalPolicy: prev.approvalPolicy,
                sandbox: prev.sandbox,
                cwd: prev.cwd,
              }),
              goal: prev.goal,
              queuedSubmissions: prev.queuedSubmissions,
            },
            clientMessageId,
            parts,
          ),
        );
        setEditingItemKey(null);

        try {
          touchRecentThread(threadId, {
            preview: displayText,
            updatedAt: Math.floor(Date.now() / 1000),
          });
          const resp = await client.startTurn(threadId, displayText, {
            model: threadModel.model || undefined,
            effort: effort || undefined,
            serviceTier: turnServiceTier,
            approvalPolicy,
            sandboxPolicy: sandboxModeToPolicy(sandboxMode, effectiveCwd),
            cwd: effectiveCwd,
            clientUserMessageId: clientMessageId,
            input: parts,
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
          return null;
        } catch (startErr) {
          setState((prev) => removeOptimisticUserMessage(prev, clientMessageId));
          if (displayText) {
            insertIntoComposer(displayText, true);
          }
          const msg = `已回退历史，但重新发送失败（新提示词已保留在输入框）：${
            startErr instanceof Error ? startErr.message : String(startErr)
          }`;
          setSendError(msg);
          return null;
        }
      } catch (revertErr) {
        return `回退并重跑失败：${revertErr instanceof Error ? revertErr.message : String(revertErr)}`;
      } finally {
        setTimeout(() => {
          suppressRevertSyncRef.current = false;
        }, 800);
      }
    },
    [
      state.threadId,
      state.turnActive,
      state.activeTurnId,
      state.cwd,
      readOnlyMode,
      connectionState,
      waitForTurnIdle,
      client,
      cwdOverride,
      touchRecentThread,
      threadModel.model,
      effort,
      turnServiceTier,
      approvalPolicy,
      sandboxMode,
      insertIntoComposer,
    ],
  );

  const handleEditAndFork = useCallback(
    async (turnId: string, parts: UserInput[], displayText: string): Promise<string | null> => {
      if (!state.threadId || readOnlyMode) return "当前会话为只读模式，无法创建修改分支。";
      if (connectionState !== "open") return "连接已断开，请等待重连后再重试。";
      const sourceId = state.threadId;
      let previousTurnId = findPreviousTurnId(state.items, state.itemTurnIds, turnId);
      const baseTitle = (state.threadName || "新对话").replace(/\s*\((?:Fork|分支|修改分支)\)$/i, "");
      const forkTitle = `${baseTitle} (修改分支)`;

      try {
        if (!previousTurnId && state.earlierTurnsCursor) {
          const earlierResp = await client.listThreadTurns(sourceId, {
            cursor: state.earlierTurnsCursor,
            limit: 1,
            sortDirection: "desc",
            itemsView: "summary",
          });
          previousTurnId = earlierResp?.data?.[0]?.id ?? null;
        }
        let targetThread;
        if (previousTurnId) {
          const resp = await client.forkThread(sourceId, previousTurnId);
          targetThread = resp.thread;
        } else {
          const started = await client.startThread(
            threadModel.model
              ? { model: threadModel.model, modelProvider: threadModel.modelProvider }
              : undefined,
          );
          targetThread = started.thread;
        }
        try {
          await client.setThreadName(targetThread.id, forkTitle);
          targetThread = { ...targetThread, name: forkTitle };
        } catch {
          // Keep server-assigned name if rename fails
        }
        setEditingItemKey(null);
        upsertRecentThread(targetThread);
        navigate(`/chat?thread=${targetThread.id}`, {
          state: {
            forkedFrom: sourceId,
            pendingResend: {
              nonce: Date.now(),
              targetThreadId: targetThread.id,
              text: displayText,
              input: parts,
            },
          },
        });
        return null;
      } catch (err) {
        return `创建修改分支失败：${err instanceof Error ? err.message : String(err)}`;
      }
    },
    [
      state.threadId,
      state.items,
      state.itemTurnIds,
      state.earlierTurnsCursor,
      state.threadName,
      readOnlyMode,
      connectionState,
      client,
      threadModel.model,
      threadModel.modelProvider,
      upsertRecentThread,
      navigate,
    ],
  );

  const handleSubmitEditMessage = useCallback(
    (
      turnId: string,
      parts: UserInput[],
      displayText: string,
      mode: "resend" | "fork",
      options?: { restoreCheckpointId?: string },
    ) => {
      if (mode === "fork") {
        return handleEditAndFork(turnId, parts, displayText);
      }
      return handleEditAndResend(turnId, parts, displayText, options);
    },
    [handleEditAndFork, handleEditAndResend],
  );

  const handleCancelEditMessage = useCallback(() => {
    setEditingItemKey(null);
  }, []);

  const handleUndoWorkspaceRestore = useCallback(async () => {
    if (!restoreUndoBanner || undoingRestore) return;
    setUndoingRestore(true);
    try {
      const out = await restoreWorkspaceCheckpoint(restoreUndoBanner.backupCheckpointId);
      setRestoreUndoBanner(null);
      setState((prev) => ({
        ...prev,
        notices: [
          ...prev.notices.slice(-4),
          {
            id: `undo-ckpt-${Date.now()}`,
            severity: "info",
            message: `已撤销工作区恢复（还原 ${out.filesRestored} 个文件，清理 ${out.filesDeleted} 个文件）`,
          },
        ],
      }));
    } catch (e) {
      setSendError(`撤销工作区恢复失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setUndoingRestore(false);
    }
  }, [restoreUndoBanner, undoingRestore]);

  useEffect(() => {
    const pending = navState?.pendingResend;
    if (
      !pending ||
      !isActive ||
      state.threadId !== pending.targetThreadId ||
      state.turnActive ||
      connectionState !== "open" ||
      consumedPendingResendNonceRef.current === pending.nonce
    ) {
      return;
    }
    consumedPendingResendNonceRef.current = pending.nonce;
    void sendOrSteerMessage(pending.text, pending.input);
  }, [navState?.pendingResend, isActive, state.threadId, state.turnActive, connectionState, sendOrSteerMessage]);

  useEffect(() => {
    const seed = navState?.seedDraft;
    if (
      !seed ||
      !isActive ||
      state.threadId !== seed.targetThreadId ||
      consumedSeedDraftNonceRef.current === seed.nonce
    ) {
      return;
    }
    consumedSeedDraftNonceRef.current = seed.nonce;
    insertIntoComposer(seed.text, true);
  }, [navState?.seedDraft, isActive, state.threadId, insertIntoComposer]);

  const handleStartPrunedThread = useCallback(async () => {
    if (!state.threadId || state.turnActive) return;
    const brief = buildPinnedContextBrief({
      threadName: state.threadName,
      goal: state.goal,
      items: state.items,
      pinnedItemIds,
    });
    const baseTitle = (state.threadName || "新对话").replace(/\s*\((?:Fork|分支|修改分支|精简)\)$/i, "");
    const prunedTitle = `${baseTitle} (精简)`;
    try {
      const started = await client.startThread(
        threadModel.model
          ? { model: threadModel.model, modelProvider: threadModel.modelProvider }
          : undefined,
      );
      let newThread = started.thread;
      try {
        await client.setThreadName(newThread.id, prunedTitle);
        newThread = { ...newThread, name: prunedTitle };
      } catch {
        // ignore rename error
      }
      upsertRecentThread(newThread);
      navigate(`/chat?thread=${newThread.id}`, {
        state: {
          seedDraft: {
            nonce: Date.now(),
            targetThreadId: newThread.id,
            text: brief,
          },
        },
      });
    } catch (e) {
      setSendError(`创建精简会话失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [
    state.threadId,
    state.turnActive,
    state.threadName,
    state.goal,
    state.items,
    pinnedItemIds,
    client,
    threadModel.model,
    threadModel.modelProvider,
    upsertRecentThread,
    navigate,
  ]);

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
      onStartEditMessage: setEditingItemKey,
      onTogglePinItem: handleTogglePinItem,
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
        case "process":
          handleCycleProcessVisibility();
          break;
        default:
          break;
      }
    },
    [
      navigate,
      handleCompact,
      handleFork,
      handleStartReview,
      handleExportMarkdown,
      handleCycleProcessVisibility,
    ],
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

  const timelineSegments = useMemo(
    () => {
      const next = buildTimelineSegments(state.items, {
        mode: processVisibility,
        itemTurnIds: state.itemTurnIds,
        turnActive: state.turnActive,
        activeTurnId: state.activeTurnId,
        streaming: {
          streamingMessages: state.streamingMessages,
          streamingReasoning: state.streamingReasoning,
          streamingCommandOutput: state.streamingCommandOutput,
          streamingPlans: state.streamingPlans,
          streamingMcpProgress: state.streamingMcpProgress,
        },
      });
      const stabilized = reuseStableTimelineSegments(prevTimelineSegmentsRef.current, next);
      prevTimelineSegmentsRef.current = stabilized;
      return stabilized;
    },
    [
      processVisibility,
      state.items,
      state.itemTurnIds,
      state.turnActive,
      state.activeTurnId,
      state.streamingMessages,
      state.streamingReasoning,
      state.streamingCommandOutput,
      state.streamingPlans,
      state.streamingMcpProgress,
    ],
  );

  const processItemCount = useMemo(
    () => countProcessItems(timelineSegments),
    [timelineSegments],
  );

  const activeTurnStartedAtMs = useMemo(
    () => resolveActiveTurnStartedAtMs(state),
    [state],
  );

  const lastAssistantIdByTurn = useMemo(() => {
    const map: Record<string, string> = {};
    for (const entry of state.items) {
      if (entry.type === "agentMessage" && entry.id) {
        const turnId = state.itemTurnIds[entry.id];
        if (turnId) {
          map[turnId] = entry.id;
        }
      }
    }
    return map;
  }, [state.items, state.itemTurnIds]);

  const turnFileChangesByTurn = useMemo(() => {
    const map: Record<string, TurnFileChangeSummary> = {};
    for (let idx = 0; idx < state.items.length; idx++) {
      const entry = state.items[idx];
      if (entry.type !== "fileChange") continue;
      const itemKey = entry.id || String(idx);
      const turnId = entry.id ? state.itemTurnIds[entry.id] : undefined;
      if (!turnId) continue;
      const changes = Array.isArray(entry.changes) ? entry.changes : [];
      let added = 0;
      let removed = 0;
      for (const ch of changes) {
        const diff = typeof ch?.diff === "string" ? ch.diff : "";
        if (diff) {
          const stats = countDiffLines(diff);
          added += stats.added;
          removed += stats.removed;
        }
      }
      const prev = map[turnId];
      if (!prev) {
        map[turnId] = {
          fileCount: changes.length,
          added,
          removed,
          firstItemKey: itemKey,
        };
      } else {
        prev.fileCount += changes.length;
        prev.added += added;
        prev.removed += removed;
      }
    }
    return map;
  }, [state.items, state.itemTurnIds]);

  const handleJumpToTimelineItem = useCallback((itemKey: string) => {
    if (!scrollRef.current) return;
    const escaped = CSS.escape ? CSS.escape(itemKey) : itemKey;
    const scrollToTarget = () => {
      if (timelineListRef.current?.scrollToItemKey(itemKey, "smooth")) {
        return true;
      }
      const targetEl = scrollRef.current?.querySelector(
        `[data-thread-item-id="${escaped}"]`,
      );
      if (targetEl && "scrollIntoView" in targetEl) {
        targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
        return true;
      }
      return false;
    };
    if (scrollToTarget()) return;

    const containingGroup = timelineSegments.find(
      (seg) => seg.kind === "processGroup" && seg.summary.itemKeys.has(itemKey),
    );
    if (containingGroup && containingGroup.kind === "processGroup") {
      if (processVisibility === "clean") {
        handleProcessVisibilityChange("compact");
      }
      setExpandedProcessGroups((prev) => ({ ...prev, [containingGroup.id]: true }));
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          scrollToTarget();
        });
      });
    }
  }, [timelineSegments, processVisibility, handleProcessVisibilityChange]);

  useEffect(() => {
    if (!activeSearchMatch || !scrollRef.current) return;
    if (timelineListRef.current?.scrollToItemKey(activeSearchMatch.itemId, "smooth")) {
      return;
    }
    const targetEl = scrollRef.current.querySelector(
      `[data-thread-item-id="${CSS.escape ? CSS.escape(activeSearchMatch.itemId) : activeSearchMatch.itemId}"]`,
    );
    if (targetEl && "scrollIntoView" in targetEl) {
      targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeSearchMatch]);

  const composerContext = useMemo(
    () => extractComposerContextFromThread(state.items, state.turnPlan, state.lastTurnFailed),
    [state.items, state.turnPlan, state.lastTurnFailed],
  );

  const streamingStateRef = useRef({
    streamingMessages: state.streamingMessages,
    streamingReasoning: state.streamingReasoning,
    streamingCommandOutput: state.streamingCommandOutput,
    streamingPlans: state.streamingPlans,
    streamingMcpProgress: state.streamingMcpProgress,
  });
  streamingStateRef.current = {
    streamingMessages: state.streamingMessages,
    streamingReasoning: state.streamingReasoning,
    streamingCommandOutput: state.streamingCommandOutput,
    streamingPlans: state.streamingPlans,
    streamingMcpProgress: state.streamingMcpProgress,
  };

  const renderTimelineEntry = useCallback(
    (
      item: ThreadItem,
      itemKey: string,
      options: {
        compactCommentary?: boolean;
        defaultExpandReasoning?: boolean;
      } = {},
    ) => {
      const itemTurnId = item.id ? state.itemTurnIds[item.id] : undefined;
      const streaming = streamingStateRef.current;
      return (
        <ThreadTimelineItem
          key={itemKey}
          item={item}
          itemKey={itemKey}
          itemTurnId={itemTurnId}
          turnTiming={itemTurnId ? state.turnTimings[itemTurnId] : undefined}
          turnTokenUsage={itemTurnId ? state.turnTokenUsages[itemTurnId] ?? null : null}
          isLastAssistantInTurn={Boolean(
            itemTurnId &&
              item.type === "agentMessage" &&
              item.id &&
              lastAssistantIdByTurn[itemTurnId] === item.id,
          )}
          turnCheckpoint={itemTurnId ? turnCheckpoints[itemTurnId] ?? null : null}
          turnFileChanges={itemTurnId ? turnFileChangesByTurn[itemTurnId] ?? null : null}
          isSearchHit={activeSearchMatch?.itemId === itemKey}
          isEditing={editingItemKey === itemKey}
          isPinned={Boolean(item.id && pinnedItemIdSet.has(item.id))}
          compactCommentary={Boolean(options.compactCommentary)}
          defaultExpandReasoning={Boolean(options.defaultExpandReasoning)}
          connectionOpen={connectionState === "open"}
          turnActive={state.turnActive}
          readOnlyMode={readOnlyMode}
          streamingText={streaming.streamingMessages[item.id]}
          streamingReasoning={streaming.streamingReasoning[item.id]}
          streamingCommandOutput={streaming.streamingCommandOutput[item.id]}
          streamingPlan={streaming.streamingPlans[item.id]}
          streamingMcpProgress={streaming.streamingMcpProgress[item.id]}
          onStartEditMessage={setEditingItemKey}
          onCancelEditMessage={handleCancelEditMessage}
          onSubmitEditMessage={handleSubmitEditMessage}
          onPreviewCheckpoint={previewWorkspaceCheckpoint}
          onJumpToFileChange={handleJumpToTimelineItem}
          onTogglePinItem={handleTogglePinItem}
          onRevertBeforeTurn={handleRevertBeforeTurn}
          onFork={handleFork}
          onOpenMessageContextMenu={openMessageContextMenu}
        />
      );
    },
    [
      state.itemTurnIds,
      state.turnTimings,
      state.turnTokenUsages,
      state.turnActive,
      lastAssistantIdByTurn,
      turnCheckpoints,
      turnFileChangesByTurn,
      activeSearchMatch?.itemId,
      editingItemKey,
      pinnedItemIdSet,
      connectionState,
      readOnlyMode,
      handleCancelEditMessage,
      handleSubmitEditMessage,
      handleJumpToTimelineItem,
      handleTogglePinItem,
      handleRevertBeforeTurn,
      handleFork,
      openMessageContextMenu,
    ],
  );

  const renderProcessGroupEntry = useCallback(
    (entry: ProcessGroupEntry) =>
      renderTimelineEntry(entry.item, entry.itemKey, {
        defaultExpandReasoning: true,
      }),
    [renderTimelineEntry],
  );

  const virtualTimelineRows = useMemo<VirtualTimelineRow[]>(() => {
    const estimateItemHeight = (item: ThreadItem): number => {
      if (item.type === "userMessage") return 76;
      if (item.type === "agentMessage") {
        const textLen = (state.streamingMessages[item.id] ?? item.text ?? "").length;
        return Math.min(480, Math.max(96, Math.ceil((textLen / 70) * 24) + 56));
      }
      return 96;
    };

    if (processVisibility === "full") {
      return state.items.map((item, idx) => {
        const itemKey = item.id || String(idx);
        return {
          key: itemKey,
          itemKeys: [itemKey],
          estimateHeight: estimateItemHeight(item),
          render: () => renderTimelineEntry(item, itemKey),
        };
      });
    }

    const rows: VirtualTimelineRow[] = [];
    for (const segment of timelineSegments) {
      if (segment.kind === "item") {
        const compactCommentary =
          segment.isCommentary && processVisibility === "compact";
        rows.push({
          key: segment.itemKey,
          itemKeys: [segment.itemKey],
          estimateHeight: estimateItemHeight(segment.item),
          render: () =>
            renderTimelineEntry(segment.item, segment.itemKey, {
              compactCommentary,
            }),
        });
        continue;
      }

      const containsSearchHit = Boolean(
        activeSearchMatch && segment.summary.itemKeys.has(activeSearchMatch.itemId),
      );
      const manualExpanded = expandedProcessGroups[segment.id];
      const resolution = resolveProcessGroupDisplay(processVisibility, segment, {
        manualExpanded,
        containsSearchHit,
      });
      if (resolution.display === "hidden") {
        continue;
      }

      let liveStreamSignature: string | null = null;
      if (segment.summary.isLive) {
        liveStreamSignature = segment.entries
          .map((entry) => {
            const id = entry.item.id;
            if (!id) return "";
            const r = state.streamingReasoning[id];
            const cmd = state.streamingCommandOutput[id];
            const plan = state.streamingPlans[id];
            const mcp = state.streamingMcpProgress[id];
            const msg = state.streamingMessages[id];
            if (!r && cmd === undefined && plan === undefined && !mcp && msg === undefined) {
              return "";
            }
            return `${id}:${msg?.length ?? 0}:${r ? `${r.summary.join("").length}/${r.content.join("").length}` : 0}:${cmd?.length ?? 0}:${plan?.length ?? 0}:${mcp?.length ?? 0}`;
          })
          .filter(Boolean)
          .join("|");
      }

      rows.push({
        key: segment.id,
        itemKeys: Array.from(segment.summary.itemKeys),
        estimateHeight: resolution.display === "expanded" ? 220 : 56,
        render: () => (
          <ProcessTraceGroup
            group={segment}
            mode={processVisibility}
            manualExpanded={manualExpanded}
            containsSearchHit={containsSearchHit}
            liveStreamSignature={liveStreamSignature}
            onToggleExpand={handleToggleProcessGroup}
            renderEntry={renderProcessGroupEntry}
          />
        ),
      });
    }
    return rows;
  }, [
    processVisibility,
    state.items,
    timelineSegments,
    activeSearchMatch,
    expandedProcessGroups,
    state.streamingMessages,
    state.streamingReasoning,
    state.streamingCommandOutput,
    state.streamingPlans,
    state.streamingMcpProgress,
    renderTimelineEntry,
    handleToggleProcessGroup,
    renderProcessGroupEntry,
  ]);

  if (connectionState !== "open" && !state.threadId) {
    const isReconnecting = connectionState === "reconnecting";
    return (
      <div className="flex flex-1 items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-text-secondary">
          <Loader2 className="h-6 w-6 animate-spin text-accent" />
          <span className="text-sm">
            {isReconnecting ? "正在重连..." : "正在连接 Codex 服务..."}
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
            <h2 className="text-sm font-medium text-text-primary">未找到该会话</h2>
            <p className="mt-1 text-xs text-text-tertiary">
              您访问的会话不存在或已被删除。
            </p>
          </div>
          <button
            onClick={() => navigate("/sessions")}
            className="rounded-md bg-accent/20 px-4 py-2 text-sm text-accent hover:bg-accent/30 transition-colors"
          >
            返回会话列表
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
              title="点击重命名会话"
            >
              {state.threadName || "新对话"}
            </button>
          )}
          <BotThreadBadgeFor threadId={state.threadId} link className="shrink-0 text-[10px]" />
          <span className="shrink-0 font-mono text-[10px] text-text-tertiary">
            {state.threadId.slice(0, 8)}
          </span>
          {state.turnActive && (
            <span className="flex shrink-0 items-center gap-1.5 text-accent">
              <span className="h-2 w-2 rounded-full bg-accent pulse-dot" />
              <span className="text-[10px]">执行中</span>
              {activeTurnStartedAtMs !== null && (
                <LiveElapsed
                  startedAtMs={activeTurnStartedAtMs}
                  className="text-accent/90"
                />
              )}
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
              title={`上下文：${formatCompactNumber(contextRatio.used)} / ${formatCompactNumber(contextRatio.windowSize)} tokens（缓存：${formatCompactNumber(contextRatio.cached)}）。点击压缩。`}
            >
              <Minimize2 className="h-3 w-3" />
              <span>{contextRatio.pct}%</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleStartReview}
            disabled={startingReview || state.turnActive || readOnlyMode}
            className="hidden sm:flex items-center gap-1 rounded-md border border-border-subtle bg-bg-surface px-2 py-1 text-xs text-text-secondary hover:border-border-default hover:text-text-primary disabled:opacity-40 transition-colors"
            title="发起原生代码评审 (/review)"
            aria-label="发起代码评审"
          >
            {startingReview ? (
              <Loader2 className="h-3 w-3 animate-spin text-accent" />
            ) : (
              <GitPullRequest className="h-3 w-3" />
            )}
            <span className="hidden md:inline">评审</span>
          </button>
          <button
            type="button"
            onClick={() => handleFork()}
            disabled={forking || state.items.length === 0}
            className="hidden sm:flex items-center gap-1 rounded-md border border-border-subtle bg-bg-surface px-2 py-1 text-xs text-text-secondary hover:border-border-default hover:text-text-primary disabled:opacity-40 transition-colors"
            title="从当前会话创建新分支"
          >
            {forking ? (
              <Loader2 className="h-3 w-3 animate-spin text-accent" />
            ) : (
              <GitFork className="h-3 w-3" />
            )}
            <span className="hidden md:inline">{forking ? "创建中..." : "分支"}</span>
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
            title="在会话中搜索 (Shift+Cmd/Ctrl+F)"
            aria-label="在会话中搜索"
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
            title={state.goal ? `目标：${state.goal.objective}` : "固定会话目标与 Token 预算"}
            aria-label="固定会话目标"
          >
            <Target className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={handleExportMarkdown}
            disabled={state.items.length === 0}
            className="hidden sm:flex items-center gap-1 rounded-md border border-border-subtle bg-bg-surface px-2 py-1 text-xs text-text-secondary hover:border-border-default hover:text-text-primary disabled:opacity-40 transition-colors"
            title="导出对话为 Markdown"
          >
            <Download className="h-3 w-3" />
          </button>
          <ProcessVisibilityControl
            mode={processVisibility}
            processCount={processItemCount}
            onChange={handleProcessVisibilityChange}
          />
          <button
            type="button"
            onClick={() => setInspectorOpen((prev) => !prev)}
            className={cn(
              "flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors",
              inspectorOpen
                ? "border-accent/50 bg-accent/15 text-accent"
                : "border-border-subtle bg-bg-surface text-text-secondary hover:border-border-default hover:text-text-primary",
            )}
            title="展开/收起检查器（上下文、差异、活动）"
          >
            <PanelRight className="h-3.5 w-3.5" />
          </button>
          <ModelSelector
            value={threadModel}
            onChange={setThreadModel}
            serverModels={models}
            effort={effort}
            onEffortChange={setEffort}
            serviceTier={fastEnabled ? LOGICAL_FAST_TIER : null}
            onServiceTierChange={(tier) => handleFastModeChange(tier !== null)}
            disabled={state.turnActive}
          />
        </div>
      </div>

      {connectionLost && (
        <div className="flex items-center justify-between border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning">
          <span>连接已断开，正在重连 Codex 服务...</span>
          <button
            onClick={() => client.connect().catch(() => {})}
            className="rounded bg-warning/20 px-2 py-0.5 text-warning hover:bg-warning/30 transition-colors"
          >
            重新连接
          </button>
        </div>
      )}

      {readOnlyMode && (
        <div className="flex items-center gap-2 border-b border-info/30 bg-info/10 px-4 py-2 text-xs text-info">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>已以只读快照方式加载（当前会话无法实时恢复）。</span>
        </div>
      )}

      {state.authRecovery && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning"
        >
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span>
            认证恢复（{state.authRecovery.provider}）：{state.authRecovery.message}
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
            aria-label="关闭分支提示"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {restoreUndoBanner && (
        <div className="flex items-center justify-between gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning">
          <span className="min-w-0 truncate">{restoreUndoBanner.message}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleUndoWorkspaceRestore()}
              disabled={undoingRestore}
              className="rounded border border-warning/40 bg-bg-surface px-2 py-0.5 text-[11px] font-medium text-warning hover:bg-warning/20 disabled:opacity-40"
            >
              {undoingRestore ? "撤销中..." : "撤销文件恢复"}
            </button>
            <button
              type="button"
              onClick={() => setRestoreUndoBanner(null)}
              className="rounded p-0.5 hover:bg-bg-elevated"
              aria-label="关闭恢复提示"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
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
            {notice.willRetry ? "（重试中...）" : ""}
          </span>
          <button
            onClick={() => setState((prev) => dismissNotice(prev, notice.id))}
            className="shrink-0 rounded p-0.5 hover:bg-bg-elevated"
            aria-label="关闭通知"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}

      {showTurnDiff && state.turnDiff && (
        <div className="shrink-0 border-b border-border-subtle bg-bg-surface/80 px-4 py-3">
          <div className="mx-auto max-w-3xl space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-text-primary">本轮统一差异</span>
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
            <span>松开以添加文件或图片附件</span>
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
                {loadingEarlierTurns ? "正在加载更早轮次..." : "加载更早轮次"}
              </button>
            </div>
          )}
          {state.items.length === 0 && Object.keys(state.streamingMessages).length === 0 && (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-accent/10">
                <Terminal className="h-6 w-6 text-accent" />
              </div>
              <p className="text-sm text-text-secondary">开始与 Codex 对话</p>
              <p className="mt-1 text-xs text-text-tertiary">
                {state.cwd ? `${state.cwd} · ` : ""}
                {formatTime(Date.now() / 1000)}
              </p>
            </div>
          )}

          <VirtualizedTimelineList
            ref={timelineListRef}
            rows={virtualTimelineRows}
            scrollRef={scrollRef}
            autoStickToBottom={!scrolledUp}
          />

          {state.turnPlan && (processVisibility !== "clean" || state.turnActive) && (
            <TurnPlanStrip
              explanation={state.turnPlan.explanation}
              plan={state.turnPlan.plan}
              stepTimings={state.turnPlanStepTimings}
            />
          )}

          <ActiveWorkStrip state={state} />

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
            回到底部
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
        skills={skills}
        sendError={sendError}
        predictionText={!state.turnActive && !readOnlyMode ? state.prediction?.text ?? null : null}
        onDismissPrediction={() => setState((prev) => dismissPrediction(prev))}
        recentUserPrompts={composerContext.recentUserPrompts}
        turnContext={composerContext.turnContext}
        onCwdChange={setCwdOverride}
        onSearchFiles={handleSearchFiles}
        onUploadFile={handleUploadFile}
        onRemoveStagedFile={handleRemoveStagedFile}
        draftInsert={draftInsert}
        onConsumeDraftInsert={consumeDraftInsert}
        externalFiles={droppedFiles}
        onConsumeExternalFiles={consumeDroppedFiles}
        openFilePickerNonce={openFilePickerNonce}
        onConsumeOpenFilePicker={consumeOpenFilePicker}
        onSlashCommand={handleSlashCommand}
        onSend={(parts, displayText) => sendOrSteerMessage(displayText, parts)}
        onQueue={handleQueueMessage}
        onRunShellCommand={handleRunShellCommand}
        onInterrupt={handleInterrupt}
      />
      <ContextMenu menu={contextMenu} onClose={closeContextMenu} />
      <CodeReviewModal
        open={reviewModalOpen}
        busy={startingReview}
        onClose={() => setReviewModalOpen(false)}
        onStartReview={handleConfirmReview}
      />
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
      pinnedItemIds={pinnedItemIds}
      onTogglePinItem={handleTogglePinItem}
      onJumpToItem={handleJumpToItem}
      onStartPrunedThread={() => {
        void handleStartPrunedThread();
      }}
      onFetchRemoteDiff={handleFetchRemoteDiff}
      onFetchSummary={handleFetchSummary}
    />
    </div>
  );
}

