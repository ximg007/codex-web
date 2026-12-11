import type {
  AskForApproval,
  FileUpdateChange,
  PendingServerRequest,
  RequestId,
  SandboxPolicy,
  Thread,
  ThreadGoal,
  ThreadItem,
  ThreadTokenUsage,
  TurnPlanStep,
  UserInput,
} from "./types";

export interface StreamingReasoningState {
  summary: string[];
  content: string[];
  startedAtMs: number;
}

export interface ThreadNotice {
  id: string;
  severity: "warning" | "error" | "info";
  message: string;
  willRetry?: boolean;
}

export interface QueuedPrompt {
  id: string;
  displayText: string;
  input: UserInput[];
  createdAtMs: number;
}

export interface AuthRecoveryState {
  provider: string;
  message: string;
}

export interface ThreadViewState {
  generation: number;
  threadId: string | null;
  threadName: string | null;
  ephemeral: boolean;
  cwd: string | null;
  model: string | null;
  modelProvider: string | null;
  reasoningEffort: string | null;
  approvalPolicy: AskForApproval | null;
  sandbox: SandboxPolicy | null;
  goal: ThreadGoal | null;
  items: ThreadItem[];
  itemTurnIds: Record<string, string>;
  activeTurnId: string | null;
  turnActive: boolean;
  lastTurnFailed: boolean;
  streamingMessages: Record<string, string>;
  streamingReasoning: Record<string, StreamingReasoningState>;
  streamingCommandOutput: Record<string, string>;
  streamingPlans: Record<string, string>;
  streamingMcpProgress: Record<string, string[]>;
  turnPlan: { explanation: string | null; plan: TurnPlanStep[] } | null;
  turnDiff: string | null;
  tokenUsage: ThreadTokenUsage | null;
  pendingRequests: PendingServerRequest[];
  queuedSubmissions: QueuedPrompt[];
  authRecovery: AuthRecoveryState | null;
  notices: ThreadNotice[];
}

export function createInitialThreadState(generation = 0): ThreadViewState {
  return {
    generation,
    threadId: null,
    threadName: null,
    ephemeral: false,
    cwd: null,
    model: null,
    modelProvider: null,
    reasoningEffort: null,
    approvalPolicy: null,
    sandbox: null,
    goal: null,
    items: [],
    itemTurnIds: {},
    activeTurnId: null,
    turnActive: false,
    lastTurnFailed: false,
    streamingMessages: {},
    streamingReasoning: {},
    streamingCommandOutput: {},
    streamingPlans: {},
    streamingMcpProgress: {},
    turnPlan: null,
    turnDiff: null,
    tokenUsage: null,
    pendingRequests: [],
    queuedSubmissions: [],
    authRecovery: null,
    notices: [],
  };
}

export interface ThreadHydrationPayload {
  thread: Thread;
  model?: string | null;
  modelProvider?: string | null;
  reasoningEffort?: string | null;
  approvalPolicy?: AskForApproval | null;
  sandbox?: SandboxPolicy | null;
  cwd?: string | null;
}

export function beginThreadLoad(state: ThreadViewState): ThreadViewState {
  return createInitialThreadState(state.generation + 1);
}

export function hydrateThread(
  state: ThreadViewState,
  expectedGeneration: number,
  payload: ThreadHydrationPayload,
): ThreadViewState {
  if (state.generation !== expectedGeneration) {
    return state;
  }

  const items: ThreadItem[] = [];
  const itemTurnIds: Record<string, string> = {};
  let activeTurnId: string | null = null;
  for (const turn of payload.thread.turns ?? []) {
    for (const item of turn.items) {
      items.push(item);
      if (item.id && turn.id) {
        itemTurnIds[item.id] = turn.id;
      }
    }
    if (turn.status === "inProgress") {
      activeTurnId = turn.id;
    }
  }

  return {
    ...createInitialThreadState(state.generation),
    threadId: payload.thread.id,
    threadName: payload.thread.name ?? null,
    ephemeral: Boolean(payload.thread.ephemeral),
    cwd: payload.cwd ?? payload.thread.cwd ?? null,
    model: payload.model ?? payload.thread.model ?? null,
    modelProvider: payload.modelProvider ?? payload.thread.modelProvider ?? null,
    reasoningEffort: payload.reasoningEffort ?? payload.thread.reasoningEffort ?? null,
    approvalPolicy: payload.approvalPolicy ?? null,
    sandbox: payload.sandbox ?? null,
    items,
    itemTurnIds,
    activeTurnId,
    turnActive: activeTurnId !== null,
  };
}

export function setThreadGoalState(
  state: ThreadViewState,
  goal: ThreadGoal | null,
): ThreadViewState {
  return { ...state, goal };
}

export function enqueueSubmission(
  state: ThreadViewState,
  prompt: QueuedPrompt,
): ThreadViewState {
  if (state.queuedSubmissions.some((entry) => entry.id === prompt.id)) {
    return state;
  }
  return {
    ...state,
    queuedSubmissions: [...state.queuedSubmissions, prompt],
  };
}

export function prependQueuedSubmission(
  state: ThreadViewState,
  prompt: QueuedPrompt,
): ThreadViewState {
  if (state.queuedSubmissions.some((entry) => entry.id === prompt.id)) {
    return state;
  }
  return {
    ...state,
    queuedSubmissions: [prompt, ...state.queuedSubmissions],
  };
}

export function dequeueSubmission(
  state: ThreadViewState,
  id: string,
): ThreadViewState {
  const next = state.queuedSubmissions.filter((entry) => entry.id !== id);
  if (next.length === state.queuedSubmissions.length) return state;
  return { ...state, queuedSubmissions: next };
}

export function updateQueuedSubmission(
  state: ThreadViewState,
  id: string,
  nextText: string,
): ThreadViewState {
  const trimmed = nextText.trim();
  if (!trimmed) return state;
  return {
    ...state,
    queuedSubmissions: state.queuedSubmissions.map((entry) => {
      if (entry.id !== id) return entry;
      const nonText = entry.input.filter((part) => part.type !== "text");
      return {
        ...entry,
        displayText: trimmed,
        input: [...nonText, { type: "text", text: trimmed, text_elements: [] }],
      };
    }),
  };
}

export function popNextQueuedSubmission(
  state: ThreadViewState,
): { state: ThreadViewState; next: QueuedPrompt | null } {
  if (state.queuedSubmissions.length === 0) {
    return { state, next: null };
  }
  const [next, ...rest] = state.queuedSubmissions;
  return {
    state: { ...state, queuedSubmissions: rest },
    next,
  };
}

export function appendOptimisticUserMessage(
  state: ThreadViewState,
  clientId: string,
  contentOrText: string | UserInput[],
): ThreadViewState {
  const content: UserInput[] =
    typeof contentOrText === "string"
      ? [{ type: "text", text: contentOrText, text_elements: [] }]
      : contentOrText;
  const optimisticItem: ThreadItem = {
    type: "userMessage",
    id: clientId,
    clientId,
    content,
    startedAtMs: Date.now(),
    completedAtMs: Date.now(),
  };
  return {
    ...state,
    items: [...state.items, optimisticItem],
  };
}

export function removeOptimisticUserMessage(
  state: ThreadViewState,
  clientId: string,
): ThreadViewState {
  const nextItems = state.items.filter((item) => item.id !== clientId);
  if (nextItems.length === state.items.length) {
    return state;
  }
  return {
    ...state,
    items: nextItems,
  };
}

export function resolveServerRequest(
  state: ThreadViewState,
  requestId: RequestId,
): ThreadViewState {
  const nextRequests = state.pendingRequests.filter(
    (entry) => String(entry.requestId) !== String(requestId),
  );
  if (nextRequests.length === state.pendingRequests.length) {
    return state;
  }
  return {
    ...state,
    pendingRequests: nextRequests,
  };
}

export function dismissNotice(state: ThreadViewState, noticeId: string): ThreadViewState {
  return {
    ...state,
    notices: state.notices.filter((entry) => entry.id !== noticeId),
  };
}

function upsertItem(items: ThreadItem[], incoming: ThreadItem): ThreadItem[] {
  if (incoming.type === "userMessage" && incoming.clientId) {
    const optimisticIndex = items.findIndex(
      (existing) =>
        existing.type === "userMessage" &&
        (existing.id === incoming.id || existing.clientId === incoming.clientId),
    );
    if (optimisticIndex >= 0) {
      const next = [...items];
      next[optimisticIndex] = incoming;
      return next;
    }
  }

  const existingIndex = items.findIndex((existing) => existing.id === incoming.id);
  if (existingIndex >= 0) {
    const next = [...items];
    next[existingIndex] = incoming;
    return next;
  }
  return [...items, incoming];
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function updateStringAtIndex(list: string[], index: number, delta: string): string[] {
  const next = [...list];
  while (next.length <= index) {
    next.push("");
  }
  next[index] = `${next[index]}${delta}`;
  return next;
}

function extractThreadId(params: Record<string, unknown>): string | null {
  if (typeof params.threadId === "string") return params.threadId;
  const nestedParams = params.params as Record<string, unknown> | undefined;
  if (nestedParams && typeof nestedParams.threadId === "string") {
    return nestedParams.threadId;
  }
  return null;
}

export function applyServerRequest(
  state: ThreadViewState,
  method: string,
  requestId: RequestId,
  params: unknown,
): ThreadViewState {
  const record = (params ?? {}) as Record<string, unknown>;
  const reqThreadId = extractThreadId(record);
  if (reqThreadId && state.threadId && reqThreadId !== state.threadId) {
    return state;
  }

  const alreadyExists = state.pendingRequests.some(
    (entry) => String(entry.requestId) === String(requestId),
  );
  if (alreadyExists) return state;

  return {
    ...state,
    pendingRequests: [
      ...state.pendingRequests,
      { requestId, method, params, threadId: reqThreadId },
    ],
  };
}

export function applyServerNotification(
  state: ThreadViewState,
  method: string,
  params: unknown,
  nowMs = Date.now(),
): ThreadViewState {
  if (!state.threadId) return state;
  const payload = (params ?? {}) as Record<string, unknown>;
  const notifThreadId = extractThreadId(payload);
  if (notifThreadId && notifThreadId !== state.threadId) {
    return state;
  }

  switch (method) {
    case "turn/started": {
      const turn = payload.turn as { id?: string } | undefined;
      return {
        ...state,
        turnActive: true,
        lastTurnFailed: false,
        activeTurnId: turn?.id ?? state.activeTurnId,
      };
    }

    case "turn/completed": {
      const turn = payload.turn as { status?: string; error?: { message?: string } | null } | undefined;
      const failed = turn?.status === "failed" || Boolean(turn?.error?.message);
      const nextNotices =
        turn?.error?.message
          ? [
              ...state.notices,
              {
                id: `turn-error-${nowMs}`,
                severity: "error" as const,
                message: turn.error.message,
              },
            ]
          : state.notices;
      return {
        ...state,
        turnActive: false,
        lastTurnFailed: failed,
        activeTurnId: null,
        streamingMessages: {},
        streamingReasoning: {},
        streamingCommandOutput: {},
        streamingPlans: {},
        streamingMcpProgress: {},
        notices: nextNotices,
      };
    }

    case "item/started": {
      const item = payload.item as ThreadItem | undefined;
      if (!item) return state;
      const startedAtMs =
        typeof payload.startedAtMs === "number" ? payload.startedAtMs : nowMs;
      const turnId = typeof payload.turnId === "string" ? payload.turnId : state.activeTurnId;
      const enrichedItem: ThreadItem = { ...item, startedAtMs };
      const nextState: ThreadViewState = {
        ...state,
        items: upsertItem(state.items, enrichedItem),
        itemTurnIds:
          turnId && item.id
            ? { ...state.itemTurnIds, [item.id]: turnId }
            : state.itemTurnIds,
      };
      if (item.type === "agentMessage") {
        nextState.streamingMessages = {
          ...state.streamingMessages,
          [item.id]: item.text ?? "",
        };
      } else if (item.type === "reasoning") {
        nextState.streamingReasoning = {
          ...state.streamingReasoning,
          [item.id]: {
            summary: [...(item.summary ?? [])],
            content: [...(item.content ?? [])],
            startedAtMs,
          },
        };
      } else if (item.type === "commandExecution") {
        nextState.streamingCommandOutput = {
          ...state.streamingCommandOutput,
          [item.id]: item.aggregatedOutput ?? "",
        };
      } else if (item.type === "plan") {
        nextState.streamingPlans = {
          ...state.streamingPlans,
          [item.id]: item.text ?? "",
        };
      }
      return nextState;
    }

    case "item/completed": {
      const item = payload.item as ThreadItem | undefined;
      if (!item) return state;
      const completedAtMs =
        typeof payload.completedAtMs === "number" ? payload.completedAtMs : nowMs;
      const turnId = typeof payload.turnId === "string" ? payload.turnId : state.activeTurnId;
      const existing = state.items.find((entry) => entry.id === item.id);
      const enrichedItem: ThreadItem = {
        ...item,
        startedAtMs: item.startedAtMs ?? existing?.startedAtMs ?? null,
        completedAtMs,
      };
      return {
        ...state,
        items: upsertItem(state.items, enrichedItem),
        itemTurnIds:
          turnId && item.id
            ? { ...state.itemTurnIds, [item.id]: turnId }
            : state.itemTurnIds,
        streamingMessages: omitKey(state.streamingMessages, item.id),
        streamingReasoning: omitKey(state.streamingReasoning, item.id),
        streamingCommandOutput: omitKey(state.streamingCommandOutput, item.id),
        streamingPlans: omitKey(state.streamingPlans, item.id),
        streamingMcpProgress: omitKey(state.streamingMcpProgress, item.id),
      };
    }

    case "item/agentMessage/delta": {
      const itemId = typeof payload.itemId === "string" ? payload.itemId : null;
      const delta = typeof payload.delta === "string" ? payload.delta : "";
      if (!itemId || !delta) return state;
      return {
        ...state,
        streamingMessages: {
          ...state.streamingMessages,
          [itemId]: `${state.streamingMessages[itemId] ?? ""}${delta}`,
        },
      };
    }

    case "item/reasoning/summaryTextDelta": {
      const itemId = typeof payload.itemId === "string" ? payload.itemId : null;
      const delta = typeof payload.delta === "string" ? payload.delta : "";
      const summaryIndex = typeof payload.summaryIndex === "number" ? payload.summaryIndex : 0;
      if (!itemId || !delta) return state;
      const current = state.streamingReasoning[itemId] ?? {
        summary: [],
        content: [],
        startedAtMs: nowMs,
      };
      return {
        ...state,
        streamingReasoning: {
          ...state.streamingReasoning,
          [itemId]: {
            ...current,
            summary: updateStringAtIndex(current.summary, summaryIndex, delta),
          },
        },
      };
    }

    case "item/reasoning/summaryPartAdded": {
      const itemId = typeof payload.itemId === "string" ? payload.itemId : null;
      const summaryIndex = typeof payload.summaryIndex === "number" ? payload.summaryIndex : 0;
      if (!itemId) return state;
      const current = state.streamingReasoning[itemId] ?? {
        summary: [],
        content: [],
        startedAtMs: nowMs,
      };
      return {
        ...state,
        streamingReasoning: {
          ...state.streamingReasoning,
          [itemId]: {
            ...current,
            summary: updateStringAtIndex(current.summary, summaryIndex, ""),
          },
        },
      };
    }

    case "item/reasoning/textDelta": {
      const itemId = typeof payload.itemId === "string" ? payload.itemId : null;
      const delta = typeof payload.delta === "string" ? payload.delta : "";
      const contentIndex = typeof payload.contentIndex === "number" ? payload.contentIndex : 0;
      if (!itemId || !delta) return state;
      const current = state.streamingReasoning[itemId] ?? {
        summary: [],
        content: [],
        startedAtMs: nowMs,
      };
      return {
        ...state,
        streamingReasoning: {
          ...state.streamingReasoning,
          [itemId]: {
            ...current,
            content: updateStringAtIndex(current.content, contentIndex, delta),
          },
        },
      };
    }

    case "item/commandExecution/outputDelta": {
      const itemId = typeof payload.itemId === "string" ? payload.itemId : null;
      const delta = typeof payload.delta === "string" ? payload.delta : "";
      if (!itemId || !delta) return state;
      return {
        ...state,
        streamingCommandOutput: {
          ...state.streamingCommandOutput,
          [itemId]: `${state.streamingCommandOutput[itemId] ?? ""}${delta}`,
        },
      };
    }

    case "item/plan/delta": {
      const itemId = typeof payload.itemId === "string" ? payload.itemId : null;
      const delta = typeof payload.delta === "string" ? payload.delta : "";
      if (!itemId || !delta) return state;
      return {
        ...state,
        streamingPlans: {
          ...state.streamingPlans,
          [itemId]: `${state.streamingPlans[itemId] ?? ""}${delta}`,
        },
      };
    }

    case "item/fileChange/patchUpdated": {
      const itemId = typeof payload.itemId === "string" ? payload.itemId : null;
      const changes = payload.changes as FileUpdateChange[] | undefined;
      if (!itemId || !Array.isArray(changes)) return state;
      const existingIndex = state.items.findIndex((entry) => entry.id === itemId);
      if (existingIndex < 0) return state;
      const existingItem = state.items[existingIndex];
      if (existingItem.type !== "fileChange") return state;
      const nextItems = [...state.items];
      nextItems[existingIndex] = { ...existingItem, changes };
      return { ...state, items: nextItems };
    }

    case "item/mcpToolCall/progress": {
      const itemId = typeof payload.itemId === "string" ? payload.itemId : null;
      const message = typeof payload.message === "string" ? payload.message : null;
      if (!itemId || !message) return state;
      return {
        ...state,
        streamingMcpProgress: {
          ...state.streamingMcpProgress,
          [itemId]: [...(state.streamingMcpProgress[itemId] ?? []), message],
        },
      };
    }

    case "turn/plan/updated": {
      const plan = payload.plan as TurnPlanStep[] | undefined;
      const explanation =
        typeof payload.explanation === "string" ? payload.explanation : null;
      if (!Array.isArray(plan)) return state;
      return {
        ...state,
        turnPlan: { explanation, plan },
      };
    }

    case "turn/diff/updated": {
      const diff = typeof payload.diff === "string" ? payload.diff : null;
      return {
        ...state,
        turnDiff: diff,
      };
    }

    case "thread/tokenUsage/updated": {
      const tokenUsage = payload.tokenUsage as ThreadTokenUsage | undefined;
      if (!tokenUsage) return state;
      return {
        ...state,
        tokenUsage,
      };
    }

    case "thread/name/updated": {
      const threadName =
        typeof payload.threadName === "string" ? payload.threadName : state.threadName;
      return { ...state, threadName };
    }

    case "thread/goal/updated": {
      const goal = payload.goal as ThreadGoal | undefined;
      if (!goal) return state;
      return { ...state, goal };
    }

    case "thread/goal/cleared": {
      return { ...state, goal: null };
    }

    case "thread/compacted": {
      const alreadyHasCompaction =
        state.items.length > 0 && state.items[state.items.length - 1]?.type === "contextCompaction";
      const notices = [
        ...state.notices.slice(-4),
        {
          id: `compacted-${nowMs}`,
          severity: "info" as const,
          message: "Context window compacted.",
        },
      ];
      if (alreadyHasCompaction) {
        return { ...state, notices };
      }
      return {
        ...state,
        items: [
          ...state.items,
          {
            type: "contextCompaction",
            id: `compact-${nowMs}`,
            startedAtMs: nowMs,
            completedAtMs: nowMs,
          },
        ],
        notices,
      };
    }

    case "model/rerouted": {
      const fromModel = typeof payload.fromModel === "string" ? payload.fromModel : "previous";
      const toModel = typeof payload.toModel === "string" ? payload.toModel : "fallback";
      const reason = typeof payload.reason === "string" ? payload.reason : "routing policy";
      return {
        ...state,
        model: typeof payload.toModel === "string" ? payload.toModel : state.model,
        notices: [
          ...state.notices.slice(-4),
          {
            id: `reroute-${nowMs}`,
            severity: "warning",
            message: `Model rerouted: ${fromModel} -> ${toModel} (${reason})`,
          },
        ],
      };
    }

    case "modelProvider/authRecoveryStarted": {
      const provider = typeof payload.provider === "string" ? payload.provider : "provider";
      const message =
        typeof payload.message === "string" && payload.message
          ? payload.message
          : "Refreshing provider credentials...";
      return {
        ...state,
        authRecovery: { provider, message },
      };
    }

    case "modelProvider/authRecoveryCompleted": {
      const provider = typeof payload.provider === "string" ? payload.provider : "provider";
      const message =
        typeof payload.message === "string" && payload.message
          ? payload.message
          : `Credentials recovered for ${provider}.`;
      return {
        ...state,
        authRecovery: null,
        notices: [
          ...state.notices.slice(-4),
          {
            id: `auth-ok-${nowMs}`,
            severity: "info",
            message,
          },
        ],
      };
    }

    case "guardianWarning": {
      const message =
        typeof payload.message === "string" ? payload.message : "Guardian safety warning";
      return {
        ...state,
        notices: [
          ...state.notices.slice(-4),
          {
            id: `guardian-${nowMs}`,
            severity: "warning",
            message: `Guardian: ${message}`,
          },
        ],
      };
    }

    case "configWarning":
    case "deprecationNotice": {
      const summary =
        typeof payload.summary === "string"
          ? payload.summary
          : typeof payload.message === "string"
            ? payload.message
            : method;
      const details = typeof payload.details === "string" && payload.details ? ` — ${payload.details}` : "";
      return {
        ...state,
        notices: [
          ...state.notices.slice(-4),
          {
            id: `${method}-${nowMs}`,
            severity: "warning",
            message: `${summary}${details}`,
          },
        ],
      };
    }

    case "thread/queue/changed": {
      return state;
    }

    case "serverRequest/resolved": {
      const requestId = payload.requestId as RequestId | undefined;
      if (requestId === undefined) return state;
      return resolveServerRequest(state, requestId);
    }

    case "warning": {
      const message =
        typeof payload.message === "string"
          ? payload.message
          : JSON.stringify(payload);
      return {
        ...state,
        notices: [
          ...state.notices.slice(-4),
          { id: `warn-${nowMs}-${state.notices.length}`, severity: "warning", message },
        ],
      };
    }

    case "error": {
      const errObj = payload.error as { message?: string } | string | undefined;
      const message =
        typeof errObj === "string"
          ? errObj
          : typeof errObj?.message === "string"
            ? errObj.message
            : JSON.stringify(errObj ?? payload);
      const willRetry = Boolean(payload.willRetry);
      return {
        ...state,
        turnActive: willRetry ? state.turnActive : false,
        notices: [
          ...state.notices.slice(-4),
          {
            id: `err-${nowMs}-${state.notices.length}`,
            severity: "error",
            message,
            willRetry,
          },
        ],
      };
    }

    default:
      return state;
  }
}
