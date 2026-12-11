import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  Loader2,
  Terminal,
  ChevronDown as ArrowDown,
  GitFork,
  FileDiff,
  Minimize2,
  X,
  AlertTriangle,
  PanelRight,
  Download,
  Copy,
  Clipboard,
  Quote,
  Pencil,
  RotateCcw,
  Plus,
  Paperclip,
  Upload,
  Target,
  Search,
} from "lucide-react";
import { useCodex } from "@/contexts/CodexContext";
import { cn, formatTime } from "@/lib/utils";
import type {
  PendingServerRequest,
  SandboxMode,
  ThreadGoalStatus,
  ThreadItem,
  UserInput,
} from "@/lib/types";
import {
  buildUploadPaths,
  formatQuoteMarkdown,
  readFileAsBase64,
} from "@/lib/attachments";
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
  applyServerNotification,
  applyServerRequest,
  beginThreadLoad,
  createInitialThreadState,
  dequeueSubmission,
  dismissNotice,
  enqueueSubmission,
  hydrateThread,
  popNextQueuedSubmission,
  prependQueuedSubmission,
  removeOptimisticUserMessage,
  resolveServerRequest,
  setThreadGoalState,
  updateQueuedSubmission,
  type QueuedPrompt,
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
import {
  ChatComposer,
  type ComposerDraftInsert,
  type ComposerExternalFiles,
  type SlashCommandId,
} from "@/components/ChatComposer";
import {
  ContextMenu,
  type ContextMenuItem,
  type ContextMenuState,
} from "@/components/ContextMenu";
import {
  GoalPinBar,
  MemoryPressureBanner,
  QueuedSubmissionsStrip,
  ThreadSearchBar,
} from "@/components/ChatControlStrips";
import { InspectorDrawer, type InspectorTab } from "@/components/InspectorDrawer";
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
    serverInfo,
    config,
    models,
    skills,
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
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [draftInsert, setDraftInsert] = useState<ComposerDraftInsert | null>(null);
  const [droppedFiles, setDroppedFiles] = useState<ComposerExternalFiles | null>(null);
  const [openFilePickerNonce, setOpenFilePickerNonce] = useState(0);
  const [paneDragging, setPaneDragging] = useState(false);
  const [editingGoal, setEditingGoal] = useState(false);
  const [savingGoal, setSavingGoal] = useState(false);
  const [dismissedPressureBand, setDismissedPressureBand] = useState<number>(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const generationRef = useRef(0);
  const activeThreadIdRef = useRef<string | null>(null);
  const paneDragDepthRef = useRef(0);
  const prevTurnActiveRef = useRef(false);
  const flushingQueueRef = useRef(false);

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
        if (inputRef.current) inputRef.current.focus();
        else navigate("/chat");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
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
    setEditingGoal(false);
    setDismissedPressureBand(0);
    setSearchOpen(false);
    setSearchQuery("");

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

    if (!state.ephemeral) {
      let cancelled = false;
      client
        .getThreadGoal(state.threadId)
        .then((resp) => {
          if (!cancelled && resp?.goal !== undefined) {
            setState((prev) => setThreadGoalState(prev, resp.goal));
          }
        })
        .catch(() => {
          // Thread may be ephemeral or server may not support goals
        });
      return () => {
        cancelled = true;
      };
    }
  }, [state.threadId, state.ephemeral, client]);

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

  const sendOrSteerMessage = useCallback(
    async (text: string, inputItems: UserInput[]): Promise<boolean> => {
      if ((!text && inputItems.length === 0) || !state.threadId || readOnlyMode) return false;

      const clientMessageId = `client-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const effectiveCwd = cwdOverride.trim() || state.cwd || undefined;
      setSendError(null);

      if (state.turnActive && state.activeTurnId) {
        setState((prev) => appendOptimisticUserMessage(prev, clientMessageId, inputItems));
        try {
          await client.steerTurn(
            state.threadId,
            state.activeTurnId,
            text,
            clientMessageId,
            inputItems,
          );
          return true;
        } catch (e) {
          setState((prev) => removeOptimisticUserMessage(prev, clientMessageId));
          setSendError(`Steer failed: ${String(e)}`);
          return false;
        }
      }

      setState((prev) => appendOptimisticUserMessage(prev, clientMessageId, inputItems));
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
      touchRecentThread(state.threadId, {
        preview: previewText,
        updatedAt: Math.floor(Date.now() / 1000),
      });
      try {
        const resp = await client.startTurn(state.threadId, text, {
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

  const handleQueueMessage = useCallback((parts: UserInput[], displayText: string) => {
    const prompt: QueuedPrompt = {
      id: `queue-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      displayText,
      input: parts,
      createdAtMs: Date.now(),
    };
    setState((prev) => enqueueSubmission(prev, prompt));
  }, []);

  const handlePromoteQueuedToSteer = useCallback(
    async (item: QueuedPrompt) => {
      if (!state.threadId || !state.turnActive || !state.activeTurnId) return;
      setState((prev) => dequeueSubmission(prev, item.id));
      const ok = await sendOrSteerMessage(item.displayText, item.input);
      if (!ok) {
        setState((prev) => prependQueuedSubmission(prev, item));
      }
    },
    [state.threadId, state.turnActive, state.activeTurnId, sendOrSteerMessage],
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
  }, [state, readOnlyMode, sendOrSteerMessage]);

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
  }, [state, readOnlyMode, sendOrSteerMessage]);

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

  const handleUploadFile = useCallback(
    async (file: File): Promise<{ path: string }> => {
      const { dirPath, filePath } = buildUploadPaths(
        serverInfo?.codexHome,
        state.threadId,
        file.name,
      );
      const dataBase64 = await readFileAsBase64(file);
      await client.createDirectory(dirPath, true);
      await client.writeFile(filePath, dataBase64);
      return { path: filePath };
    },
    [client, serverInfo?.codexHome, state.threadId],
  );

  const handleRemoveStagedFile = useCallback(
    async (path: string) => {
      await client.removeFile(path, false);
    },
    [client],
  );

  const insertIntoComposer = useCallback((textToInsert: string, replace = false) => {
    if (!textToInsert) return;
    setDraftInsert({ nonce: Date.now() + Math.random(), text: textToInsert, replace });
  }, []);

  const handlePaneDragEnter = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    paneDragDepthRef.current += 1;
    setPaneDragging(true);
  }, []);

  const handlePaneDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }, []);

  const handlePaneDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    paneDragDepthRef.current = Math.max(0, paneDragDepthRef.current - 1);
    if (paneDragDepthRef.current === 0) {
      setPaneDragging(false);
    }
  }, []);

  const handlePaneDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    paneDragDepthRef.current = 0;
    setPaneDragging(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) {
      setDroppedFiles({ nonce: Date.now() + Math.random(), files });
    }
  }, []);

  const openMessageContextMenu = useCallback(
    (
      e: MouseEvent<HTMLDivElement>,
      options: {
        role: "user" | "assistant";
        text: string;
        streaming?: boolean;
        itemTurnId?: string;
      },
    ) => {
      if (e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();

      const selectedText = window.getSelection()?.toString().trim() ?? "";
      const roleLabel = options.role === "user" ? "User" : "Assistant";
      const items: ContextMenuItem[] = [];

      if (selectedText) {
        items.push(
          {
            id: "copy-selection",
            label: "Copy selected text",
            icon: <Copy className="h-3.5 w-3.5" />,
            onSelect: () => {
              navigator.clipboard?.writeText(selectedText).catch(() => {});
            },
          },
          {
            id: "quote-selection",
            label: "Quote selection",
            icon: <Quote className="h-3.5 w-3.5" />,
            disabled: readOnlyMode,
            onSelect: () => insertIntoComposer(formatQuoteMarkdown(selectedText)),
          },
        );
      }

      items.push(
        {
          id: "copy-message",
          label: "Copy message",
          icon: <Copy className="h-3.5 w-3.5" />,
          dividerBefore: selectedText.length > 0,
          disabled: !options.text,
          onSelect: () => {
            navigator.clipboard?.writeText(options.text).catch(() => {});
          },
        },
        {
          id: "copy-markdown",
          label: "Copy as Markdown",
          icon: <Clipboard className="h-3.5 w-3.5" />,
          disabled: !options.text,
          onSelect: () => {
            navigator.clipboard?.writeText(`**${roleLabel}:**\n\n${options.text}`).catch(() => {});
          },
        },
        {
          id: "quote-message",
          label: "Quote into composer",
          icon: <Quote className="h-3.5 w-3.5" />,
          disabled: !options.text || readOnlyMode,
          onSelect: () => insertIntoComposer(formatQuoteMarkdown(options.text)),
        },
      );

      if (options.role === "user" && !options.streaming) {
        items.push({
          id: "edit-reuse",
          label: "Reuse in composer",
          icon: <Pencil className="h-3.5 w-3.5" />,
          dividerBefore: true,
          disabled: !options.text || readOnlyMode,
          onSelect: () => insertIntoComposer(options.text, true),
        });
        if (options.itemTurnId) {
          const turnId = options.itemTurnId;
          items.push({
            id: "revert-before",
            label: "Revert before this turn",
            icon: <RotateCcw className="h-3.5 w-3.5" />,
            danger: true,
            disabled: state.turnActive || readOnlyMode,
            onSelect: () => {
              void handleRevertBeforeTurn(turnId);
            },
          });
        }
      }

      if (options.role === "assistant" && !options.streaming && options.itemTurnId) {
        const turnId = options.itemTurnId;
        items.push({
          id: "fork-here",
          label: "Branch from this turn",
          icon: <GitFork className="h-3.5 w-3.5" />,
          dividerBefore: true,
          disabled: state.turnActive || forking,
          onSelect: () => {
            void handleFork(turnId);
          },
        });
      }

      items.push(
        {
          id: "toggle-inspector",
          label: inspectorOpen ? "Close Inspector" : "Open Inspector",
          icon: <PanelRight className="h-3.5 w-3.5" />,
          dividerBefore: true,
          onSelect: () => setInspectorOpen((prev) => !prev),
        },
        {
          id: "export-md",
          label: "Export Markdown",
          icon: <Download className="h-3.5 w-3.5" />,
          disabled: state.items.length === 0,
          onSelect: handleExportMarkdown,
        },
      );

      setContextMenu({ x: e.clientX, y: e.clientY, items });
    },
    [
      readOnlyMode,
      state.turnActive,
      state.items.length,
      forking,
      inspectorOpen,
      insertIntoComposer,
      handleRevertBeforeTurn,
      handleFork,
      handleExportMarkdown,
    ],
  );

  const openCanvasContextMenu = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, a")) return;
      e.preventDefault();
      const items: ContextMenuItem[] = [
        {
          id: "canvas-new-chat",
          label: "New chat",
          icon: <Plus className="h-3.5 w-3.5" />,
          shortcut: "⇧⌘N",
          onSelect: () => {
            setNewChatKey((k) => k + 1);
            navigate("/chat", { state: { newChat: Date.now() } });
          },
        },
        {
          id: "canvas-attach",
          label: "Attach file or image...",
          icon: <Paperclip className="h-3.5 w-3.5" />,
          disabled: readOnlyMode,
          onSelect: () => setOpenFilePickerNonce((n) => n + 1),
        },
        {
          id: "canvas-compact",
          label: "Compact context",
          icon: <Minimize2 className="h-3.5 w-3.5" />,
          dividerBefore: true,
          disabled: compacting || state.turnActive || state.items.length === 0,
          onSelect: () => {
            void handleCompact();
          },
        },
        {
          id: "canvas-inspector",
          label: inspectorOpen ? "Close Inspector" : "Open Inspector",
          icon: <PanelRight className="h-3.5 w-3.5" />,
          onSelect: () => setInspectorOpen((prev) => !prev),
        },
      ];
      if (state.turnDiff) {
        items.push({
          id: "canvas-diff",
          label: showTurnDiff ? "Hide Turn Diff" : "Show Turn Diff",
          icon: <FileDiff className="h-3.5 w-3.5" />,
          onSelect: () => setShowTurnDiff((prev) => !prev),
        });
      }
      items.push({
        id: "canvas-export",
        label: "Export Markdown",
        icon: <Download className="h-3.5 w-3.5" />,
        dividerBefore: true,
        disabled: state.items.length === 0,
        onSelect: handleExportMarkdown,
      });
      setContextMenu({ x: e.clientX, y: e.clientY, items });
    },
    [
      navigate,
      readOnlyMode,
      compacting,
      state.turnActive,
      state.items.length,
      state.turnDiff,
      inspectorOpen,
      showTurnDiff,
      handleCompact,
      handleExportMarkdown,
    ],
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

  const renderThreadItem = (item: ThreadItem, idx: number) => {
    const key = item.id || String(idx);
    const itemTurnId = item.id ? state.itemTurnIds[item.id] : undefined;
    const isSearchHit = activeSearchMatch?.itemId === key;
    const wrapItem = (node: React.ReactNode) => {
      if (!node) return null;
      return (
        <div
          key={key}
          data-thread-item-id={key}
          className={cn(isSearchHit && "rounded-lg ring-2 ring-accent/60 bg-accent/5")}
        >
          {node}
        </div>
      );
    };
    switch (item.type) {
      case "userMessage": {
        const textParts: string[] = [];
        const attachments: Array<{
          kind: "mention" | "skill" | "image" | "file";
          label: string;
          url?: string;
          path?: string;
        }> = [];
        for (const part of item.content) {
          if (part.type === "text") {
            textParts.push(part.text);
          } else if (part.type === "mention") {
            const isStagedUpload = part.path.includes("/uploads/");
            attachments.push({
              kind: isStagedUpload ? "file" : "mention",
              label: isStagedUpload ? part.name : `@${part.name}`,
              path: part.path,
            });
          } else if (part.type === "skill") {
            attachments.push({ kind: "skill", label: `$${part.name}`, path: part.path });
          } else if (part.type === "image") {
            attachments.push({
              kind: "image",
              label: "image",
              url: "url" in part ? part.url : undefined,
            });
          } else if (part.type === "localImage") {
            attachments.push({ kind: "image", label: part.path, path: part.path });
          }
        }
        const joinedText = textParts.join("\n");
        return wrapItem(
          <MessageItem
            role="user"
            text={joinedText}
            attachments={attachments}
            onRevertBefore={
              itemTurnId && !state.turnActive && !readOnlyMode
                ? () => handleRevertBeforeTurn(itemTurnId)
                : undefined
            }
            onContextMenu={(e) =>
              openMessageContextMenu(e, {
                role: "user",
                text: joinedText,
                itemTurnId,
              })
            }
          />,
        );
      }
      case "agentMessage": {
        const liveDelta = state.streamingMessages[item.id];
        const isStreaming = liveDelta !== undefined;
        const displayText = isStreaming ? liveDelta : item.text;
        if (!displayText && !isStreaming) return null;
        return wrapItem(
          <MessageItem
            role="assistant"
            text={displayText}
            streaming={isStreaming}
            onForkHere={
              itemTurnId && !state.turnActive
                ? () => handleFork(itemTurnId)
                : undefined
            }
            onContextMenu={(e) =>
              openMessageContextMenu(e, {
                role: "assistant",
                text: displayText,
                streaming: isStreaming,
                itemTurnId,
              })
            }
          />,
        );
      }
      case "reasoning": {
        const live = state.streamingReasoning[item.id];
        const durationMs =
          item.startedAtMs && item.completedAtMs
            ? Math.max(0, item.completedAtMs - item.startedAtMs)
            : null;
        return wrapItem(
          <ReasoningItem
            summary={live ? live.summary : item.summary}
            content={live ? live.content : item.content}
            streaming={Boolean(live)}
            durationMs={durationMs}
          />,
        );
      }
      case "commandExecution":
        return wrapItem(
          <CommandItem
            item={item}
            liveOutput={state.streamingCommandOutput[item.id]}
          />,
        );
      case "fileChange":
        return wrapItem(<FileChangeItem changes={item.changes} status={item.status} />);
      case "plan": {
        const livePlan = state.streamingPlans[item.id];
        return wrapItem(
          <PlanItem
            text={livePlan !== undefined ? livePlan : item.text}
            streaming={livePlan !== undefined}
          />,
        );
      }
      case "mcpToolCall":
        return wrapItem(
          <McpToolCallItem
            item={item}
            progress={state.streamingMcpProgress[item.id]}
          />,
        );
      case "webSearch":
        return wrapItem(<WebSearchThreadItem item={item} />);
      case "collabAgentToolCall":
        return wrapItem(<CollabAgentItem item={item} />);
      case "contextCompaction":
        return wrapItem(<ContextCompactionItem />);
      default:
        return wrapItem(<GenericThreadItem item={item} />);
    }
  };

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

      <QueuedSubmissionsStrip
        items={state.queuedSubmissions}
        canPromoteSteer={Boolean(state.turnActive && state.activeTurnId)}
        pausedOnError={Boolean(!state.turnActive && state.lastTurnFailed)}
        onPromoteSteer={(item) => {
          void handlePromoteQueuedToSteer(item);
        }}
        onEdit={(id, nextText) =>
          setState((prev) => updateQueuedSubmission(prev, id, nextText))
        }
        onRemove={(id) => setState((prev) => dequeueSubmission(prev, id))}
        onDispatchNext={() => {
          void handleDispatchNextQueued();
        }}
      />

      <ChatComposer
        inputRef={inputRef}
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
        onSend={async (parts, displayText) => {
          await sendOrSteerMessage(displayText, parts);
        }}
        onQueue={handleQueueMessage}
        onRunShellCommand={handleRunShellCommand}
        onInterrupt={handleInterrupt}
      />
      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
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
    />
    </div>
  );
}

