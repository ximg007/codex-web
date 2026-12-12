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
  ThreadTurnsListTurn,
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

function appendUniqueNotice(notices: ThreadNotice[], next: ThreadNotice): ThreadNotice[] {
  if (
    notices.some(
      (existing) => existing.severity === next.severity && existing.message === next.message,
    )
  ) {
    return notices;
  }
  return [...notices.slice(-4), next];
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

export interface HookRunView {
  id: string;
  eventName: string;
  status: string;
  durationMs: number | null;
  statusMessage: string | null;
  outputSummary: string | null;
}

export interface GuardianReviewView {
  reviewId: string;
  status: string;
  riskLevel: string | null;
  rationale: string | null;
  actionLabel: string;
  targetItemId: string | null;
}

export interface ThreadPredictionState {
  text: string;
  sourceTurnId: string;
}

export const MAX_STREAMING_COMMAND_OUTPUT_CHARS = 256_000;
const TRUNCATION_BANNER = "... [earlier output truncated to preserve responsiveness] ...\n";

export function appendBoundedOutput(existing: string, delta: string): string {
  const combined = `${existing}${delta}`;
  if (combined.length <= MAX_STREAMING_COMMAND_OUTPUT_CHARS) {
    return combined;
  }
  const keepLen = Math.max(1024, MAX_STREAMING_COMMAND_OUTPUT_CHARS - TRUNCATION_BANNER.length);
  return `${TRUNCATION_BANNER}${combined.slice(-keepLen)}`;
}

export function isContextOverflowError(message: string): boolean {
  return /context[_\s-]*(window|length)[_\s-]*(exceeded|limit|overflow)|maximum context length|prompt is too long|too many tokens|input length.*exceeds/i.test(
    message,
  );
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
  earlierTurnsCursor: string | null;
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
  hookRuns: HookRunView[];
  guardianReviews: GuardianReviewView[];
  strictReviewRequired: boolean;
  prediction: ThreadPredictionState | null;
  contextOverflow: { message: string } | null;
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
    earlierTurnsCursor: null,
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
    hookRuns: [],
    guardianReviews: [],
    strictReviewRequired: false,
    prediction: null,
    contextOverflow: null,
    notices: [],
  };
}

export interface ThreadHydrationPayload {
  thread: Thread;
  earlierTurnsCursor?: string | null;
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
    earlierTurnsCursor: payload.earlierTurnsCursor ?? null,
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

export function setEarlierTurnsCursor(
  state: ThreadViewState,
  cursor: string | null,
): ThreadViewState {
  if (state.earlierTurnsCursor === cursor) return state;
  return { ...state, earlierTurnsCursor: cursor };
}

export function prependEarlierTurns(
  state: ThreadViewState,
  turns: ThreadTurnsListTurn[],
  nextCursor: string | null,
): ThreadViewState {
  const existingIds = new Set(state.items.map((item) => item.id));
  const olderItems: ThreadItem[] = [];
  const nextItemTurnIds = { ...state.itemTurnIds };

  // Descending pages arrive newest-first; sort chronologically by reversing when needed
  const chronological = [...turns].reverse();
  for (const turn of chronological) {
    for (const item of turn.items ?? []) {
      if (!item?.id || existingIds.has(item.id)) continue;
      existingIds.add(item.id);
      olderItems.push(item);
      if (turn.id) {
        nextItemTurnIds[item.id] = turn.id;
      }
    }
  }

  return {
    ...state,
    items: olderItems.length > 0 ? [...olderItems, ...state.items] : state.items,
    itemTurnIds: nextItemTurnIds,
    earlierTurnsCursor: nextCursor,
  };
}

export function dismissPrediction(state: ThreadViewState): ThreadViewState {
  if (!state.prediction) return state;
  return { ...state, prediction: null };
}

export function dismissContextOverflow(state: ThreadViewState): ThreadViewState {
  if (!state.contextOverflow) return state;
  return { ...state, contextOverflow: null };
}

export function reconcileHydratedThread(
  state: ThreadViewState,
  thread: Thread,
): ThreadViewState {
  if (!state.threadId || thread.id !== state.threadId) {
    return state;
  }
  const serverItems: ThreadItem[] = [];
  const itemTurnIds: Record<string, string> = { ...state.itemTurnIds };
  let activeTurnId: string | null = null;
  for (const turn of thread.turns ?? []) {
    for (const item of turn.items ?? []) {
      serverItems.push(item);
      if (item.id && turn.id) {
        itemTurnIds[item.id] = turn.id;
      }
    }
    if (turn.status === "inProgress") {
      activeTurnId = turn.id;
    }
  }

  const serverIds = new Set(serverItems.map((item) => item.id));
  const serverClientIds = new Set(
    serverItems
      .filter((item): item is Extract<ThreadItem, { type: "userMessage" }> => item.type === "userMessage")
      .map((item) => item.clientId)
      .filter((clientId): clientId is string => typeof clientId === "string" && clientId.length > 0),
  );
  // Preserve any older paginated items loaded via thread/turns/list that precede server snapshot
  const preservedEarlier: ThreadItem[] = [];
  for (const existing of state.items) {
    if (serverIds.has(existing.id)) break;
    if (!existing.id.startsWith("client-")) {
      preservedEarlier.push(existing);
    }
  }
  const pendingOptimistic = state.items.filter(
    (existing) =>
      existing.type === "userMessage" &&
      existing.id.startsWith("client-") &&
      !serverIds.has(existing.id) &&
      !(existing.clientId && serverClientIds.has(existing.clientId)),
  );
  const mergedItems =
    serverItems.length > 0
      ? [...preservedEarlier, ...serverItems, ...pendingOptimistic]
      : state.items;
  const turnActive = activeTurnId !== null;

  return {
    ...state,
    threadName: thread.name ?? state.threadName,
    cwd: thread.cwd ?? state.cwd,
    model: thread.model ?? state.model,
    items: mergedItems,
    itemTurnIds,
    activeTurnId,
    turnActive,
    streamingMessages: turnActive ? state.streamingMessages : {},
    streamingReasoning: turnActive ? state.streamingReasoning : {},
    streamingCommandOutput: turnActive ? state.streamingCommandOutput : {},
    streamingPlans: turnActive ? state.streamingPlans : {},
    streamingMcpProgress: turnActive ? state.streamingMcpProgress : {},
  };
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

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseHookRunView(run: unknown): HookRunView | null {
  if (!run || typeof run !== "object") return null;
  const rec = run as Record<string, unknown>;
  const id = typeof rec.id === "string" ? rec.id : null;
  if (!id) return null;
  const entries = Array.isArray(rec.entries) ? rec.entries : [];
  const lastEntry = entries.length > 0 ? (entries[entries.length - 1] as Record<string, unknown>) : null;
  const outputSummary =
    lastEntry && typeof lastEntry.text === "string" && lastEntry.text.trim()
      ? lastEntry.text.trim().slice(0, 160)
      : null;
  return {
    id,
    eventName: typeof rec.eventName === "string" ? rec.eventName : "hook",
    status: typeof rec.status === "string" ? rec.status : "running",
    durationMs: toFiniteNumber(rec.durationMs),
    statusMessage: typeof rec.statusMessage === "string" && rec.statusMessage.trim()
      ? rec.statusMessage.trim()
      : null,
    outputSummary,
  };
}

function describeGuardianAction(action: unknown): string {
  if (!action || typeof action !== "object") return "action";
  const rec = action as Record<string, unknown>;
  const type = typeof rec.type === "string" ? rec.type : "action";
  if (type === "command" && typeof rec.command === "string") {
    return rec.command.slice(0, 72);
  }
  if (type === "execve" && typeof rec.program === "string") {
    return rec.program;
  }
  if (type === "networkAccess" && typeof rec.host === "string") {
    return `${rec.host}:${typeof rec.port === "number" ? rec.port : ""}`.replace(/:$/, "");
  }
  if (type === "mcpToolCall" && typeof rec.toolName === "string") {
    return `${typeof rec.server === "string" ? `${rec.server}:` : ""}${rec.toolName}`;
  }
  if (type === "applyPatch" && Array.isArray(rec.files)) {
    return `patch (${rec.files.length} files)`;
  }
  return type;
}

function parseGuardianReviewView(payload: Record<string, unknown>): GuardianReviewView | null {
  const reviewId = typeof payload.reviewId === "string" ? payload.reviewId : null;
  if (!reviewId) return null;
  const review = (payload.review && typeof payload.review === "object"
    ? payload.review
    : {}) as Record<string, unknown>;
  return {
    reviewId,
    status: typeof review.status === "string" ? review.status : "inProgress",
    riskLevel: typeof review.riskLevel === "string" ? review.riskLevel : null,
    rationale: typeof review.rationale === "string" && review.rationale.trim()
      ? review.rationale.trim()
      : null,
    actionLabel: describeGuardianAction(payload.action),
    targetItemId: typeof payload.targetItemId === "string" ? payload.targetItemId : null,
  };
}

export function applyServerRequest(
  state: ThreadViewState,
  method: string,
  requestId: RequestId,
  params: unknown,
): ThreadViewState {
  if (!state.threadId) return state;
  const record = (params ?? {}) as Record<string, unknown>;
  const reqThreadId = extractThreadId(record);
  if (reqThreadId && reqThreadId !== state.threadId) {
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
        prediction: null,
        strictReviewRequired: false,
        contextOverflow: null,
      };
    }

    case "turn/completed": {
      const turn = payload.turn as { status?: string; error?: { message?: string } | null } | undefined;
      const failed = turn?.status === "failed" || Boolean(turn?.error?.message);
      const turnErrorMessage = turn?.error?.message ?? "";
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
        strictReviewRequired: false,
        contextOverflow: isContextOverflowError(turnErrorMessage)
          ? { message: turnErrorMessage }
          : state.contextOverflow,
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
          [itemId]: appendBoundedOutput(state.streamingCommandOutput[itemId] ?? "", delta),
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
          message: "上下文窗口已压缩。",
        },
      ];
      if (alreadyHasCompaction) {
        return { ...state, contextOverflow: null, notices };
      }
      return {
        ...state,
        contextOverflow: null,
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
      const fromModel = typeof payload.fromModel === "string" ? payload.fromModel : "原模型";
      const toModel = typeof payload.toModel === "string" ? payload.toModel : "备用模型";
      const reason = typeof payload.reason === "string" ? payload.reason : "路由策略";
      return {
        ...state,
        model: typeof payload.toModel === "string" ? payload.toModel : state.model,
        notices: [
          ...state.notices.slice(-4),
          {
            id: `reroute-${nowMs}`,
            severity: "warning",
            message: `模型已切换：${fromModel} -> ${toModel}（${reason}）`,
          },
        ],
      };
    }

    case "modelProvider/authRecoveryStarted": {
      const provider = typeof payload.provider === "string" ? payload.provider : "provider";
      const message =
        typeof payload.message === "string" && payload.message
          ? payload.message
          : "正在刷新提供方凭据...";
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
          : `已恢复 ${provider} 凭据。`;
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
        typeof payload.message === "string" ? payload.message : "守护安全警告";
      return {
        ...state,
        notices: appendUniqueNotice(state.notices, {
          id: `guardian-${nowMs}`,
          severity: "warning",
          message: `守护提示：${message}`,
        }),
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
        notices: appendUniqueNotice(state.notices, {
          id: `${method}-${nowMs}`,
          severity: "warning",
          message: `${summary}${details}`,
        }),
      };
    }

    case "thread/queue/changed": {
      return state;
    }

    case "hook/started":
    case "hook/completed": {
      const parsed = parseHookRunView(payload.run);
      if (!parsed) return state;
      const existingIdx = state.hookRuns.findIndex((entry) => entry.id === parsed.id);
      const nextHooks =
        existingIdx >= 0
          ? state.hookRuns.map((entry, idx) => (idx === existingIdx ? parsed : entry))
          : [...state.hookRuns.slice(-7), parsed];
      return { ...state, hookRuns: nextHooks };
    }

    case "item/autoApprovalReview/started":
    case "item/autoApprovalReview/completed": {
      const parsed = parseGuardianReviewView(payload);
      if (!parsed) return state;
      const existingIdx = state.guardianReviews.findIndex(
        (entry) => entry.reviewId === parsed.reviewId,
      );
      const nextReviews =
        existingIdx >= 0
          ? state.guardianReviews.map((entry, idx) => (idx === existingIdx ? parsed : entry))
          : [...state.guardianReviews.slice(-5), parsed];
      return { ...state, guardianReviews: nextReviews };
    }

    case "autoApprovalReview/strictReviewRequired": {
      return { ...state, strictReviewRequired: true };
    }

    case "thread/prediction/updated": {
      const result = payload.result as { type?: string; text?: string | null } | undefined;
      const sourceTurnId = typeof payload.sourceTurnId === "string" ? payload.sourceTurnId : "";
      if (result?.type === "completed" && typeof result.text === "string" && result.text.trim()) {
        return {
          ...state,
          prediction: { text: result.text.trim(), sourceTurnId },
        };
      }
      return { ...state, prediction: null };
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
        notices: appendUniqueNotice(state.notices, {
          id: `warn-${nowMs}-${state.notices.length}`,
          severity: "warning",
          message,
        }),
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
        contextOverflow: isContextOverflowError(message)
          ? { message }
          : state.contextOverflow,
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
