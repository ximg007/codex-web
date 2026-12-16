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
import type { TokenUsageBreakdown } from "@/lib/protocol/generated/v2/TokenUsageBreakdown";
import { extractUuidV7TimestampMs, normalizeEpochSecondsToMs } from "./timing";

export interface StreamingReasoningState {
  summary: string[];
  content: string[];
  startedAtMs: number;
}

export interface TurnTiming {
  startedAtMs: number | null;
  completedAtMs: number | null;
  durationMs: number | null;
  status: string;
}

export interface TurnPlanStepTiming {
  startedAtMs: number;
  completedAtMs: number | null;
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
  startedAtMs?: number | null;
  completedAtMs?: number | null;
}

export interface GuardianReviewView {
  reviewId: string;
  status: string;
  riskLevel: string | null;
  rationale: string | null;
  actionLabel: string;
  targetItemId: string | null;
  startedAtMs?: number | null;
  completedAtMs?: number | null;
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
  serviceTier: string | null;
  approvalPolicy: AskForApproval | null;
  sandbox: SandboxPolicy | null;
  goal: ThreadGoal | null;
  items: ThreadItem[];
  itemTurnIds: Record<string, string>;
  turnTimings: Record<string, TurnTiming>;
  earlierTurnsCursor: string | null;
  activeTurnId: string | null;
  turnActive: boolean;
  lastTurnFailed: boolean;
  streamingMessages: Record<string, string>;
  streamingReasoning: Record<string, StreamingReasoningState>;
  streamingCommandOutput: Record<string, string>;
  streamingPlans: Record<string, string>;
  streamingMcpProgress: Record<string, string[]>;
  /** `item/fileChange/patchUpdated` 先于 `item/started` 到达时暂存的补丁快照，开始时合并。 */
  pendingFileChanges: Record<string, FileUpdateChange[]>;
  turnPlan: { explanation: string | null; plan: TurnPlanStep[] } | null;
  turnPlanStepTimings: Record<string, TurnPlanStepTiming>;
  turnDiff: string | null;
  tokenUsage: ThreadTokenUsage | null;
  turnTokenUsages: Record<string, TokenUsageBreakdown>;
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
    serviceTier: null,
    approvalPolicy: null,
    sandbox: null,
    goal: null,
    items: [],
    itemTurnIds: {},
    turnTimings: {},
    earlierTurnsCursor: null,
    activeTurnId: null,
    turnActive: false,
    lastTurnFailed: false,
    streamingMessages: {},
    streamingReasoning: {},
    streamingCommandOutput: {},
    streamingPlans: {},
    streamingMcpProgress: {},
    pendingFileChanges: {},
    turnPlan: null,
    turnPlanStepTimings: {},
    turnDiff: null,
    tokenUsage: null,
    turnTokenUsages: {},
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
  serviceTier?: string | null;
  approvalPolicy?: AskForApproval | null;
  sandbox?: SandboxPolicy | null;
  cwd?: string | null;
}

export function beginThreadLoad(state: ThreadViewState): ThreadViewState {
  return createInitialThreadState(state.generation + 1);
}

function buildTurnTiming(
  turn: {
    id?: string;
    status?: string;
    startedAt?: number | null;
    completedAt?: number | null;
    durationMs?: number | null;
    items?: ThreadItem[];
  },
  existing?: TurnTiming,
): TurnTiming {
  const items = turn.items ?? [];
  let earliestItemStart: number | null = null;
  let latestItemComplete: number | null = null;
  for (const item of items) {
    if (typeof item.startedAtMs === "number" && Number.isFinite(item.startedAtMs) && item.startedAtMs > 0) {
      if (earliestItemStart === null || item.startedAtMs < earliestItemStart) {
        earliestItemStart = item.startedAtMs;
      }
    }
    const endCandidate = item.completedAtMs ?? item.startedAtMs;
    if (typeof endCandidate === "number" && Number.isFinite(endCandidate) && endCandidate > 0) {
      if (latestItemComplete === null || endCandidate > latestItemComplete) {
        latestItemComplete = endCandidate;
      }
    }
  }

  const status = turn.status ?? existing?.status ?? "completed";
  const startedAtMs =
    normalizeEpochSecondsToMs(turn.startedAt) ??
    existing?.startedAtMs ??
    earliestItemStart ??
    extractUuidV7TimestampMs(turn.id) ??
    null;
  const completedAtMs =
    status === "inProgress"
      ? null
      : (normalizeEpochSecondsToMs(turn.completedAt) ??
        existing?.completedAtMs ??
        latestItemComplete ??
        null);
  const rawDuration =
    typeof turn.durationMs === "number" && Number.isFinite(turn.durationMs)
      ? Math.max(0, turn.durationMs)
      : null;
  const durationMs =
    rawDuration ??
    existing?.durationMs ??
    (startedAtMs !== null && completedAtMs !== null
      ? Math.max(0, completedAtMs - startedAtMs)
      : null);

  return {
    startedAtMs,
    completedAtMs,
    durationMs,
    status,
  };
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
  const turnTimings: Record<string, TurnTiming> = {};
  let activeTurnId: string | null = null;
  for (const turn of payload.thread.turns ?? []) {
    for (const item of turn.items) {
      items.push(item);
      if (item.id && turn.id) {
        itemTurnIds[item.id] = turn.id;
      }
    }
    if (turn.id) {
      turnTimings[turn.id] = buildTurnTiming(turn);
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
    serviceTier: payload.serviceTier ?? null,
    approvalPolicy: payload.approvalPolicy ?? null,
    sandbox: payload.sandbox ?? null,
    items,
    itemTurnIds,
    turnTimings,
    earlierTurnsCursor: payload.earlierTurnsCursor ?? null,
    activeTurnId,
    turnActive: activeTurnId !== null || payload.thread.status?.type === "active",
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
  const nextTurnTimings = { ...state.turnTimings };

  // Descending pages arrive newest-first; sort chronologically by reversing when needed
  const chronological = [...turns].reverse();
  for (const turn of chronological) {
    if (turn.id) {
      nextTurnTimings[turn.id] = buildTurnTiming(turn, nextTurnTimings[turn.id]);
    }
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
    turnTimings: nextTurnTimings,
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
  const turnTimings: Record<string, TurnTiming> = { ...state.turnTimings };
  const existingById = new Map<string, ThreadItem>();
  for (const existing of state.items) {
    if (existing.id) existingById.set(existing.id, existing);
  }
  let activeTurnId: string | null = null;
  for (const turn of thread.turns ?? []) {
    for (const item of turn.items ?? []) {
      const prevItem = item.id ? existingById.get(item.id) : undefined;
      const preservedItem: ThreadItem =
        prevItem &&
        ((item.startedAtMs == null && prevItem.startedAtMs != null) ||
          (item.completedAtMs == null && prevItem.completedAtMs != null))
          ? {
              ...item,
              startedAtMs: item.startedAtMs ?? prevItem.startedAtMs ?? null,
              completedAtMs: item.completedAtMs ?? prevItem.completedAtMs ?? null,
            }
          : item;
      serverItems.push(preservedItem);
      if (item.id && turn.id) {
        itemTurnIds[item.id] = turn.id;
      }
    }
    if (turn.id) {
      turnTimings[turn.id] = buildTurnTiming(turn, turnTimings[turn.id]);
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
  const turnActive = activeTurnId !== null || thread.status?.type === "active";
  const preservedEarlierIds = new Set(preservedEarlier.map((item) => item.id));
  const trailingInFlight = turnActive
    ? state.items.filter(
        (existing) =>
          !serverIds.has(existing.id) &&
          !preservedEarlierIds.has(existing.id) &&
          isInFlightItem(state, existing),
      )
    : [];
  const mergedItems =
    serverItems.length > 0
      ? [...preservedEarlier, ...serverItems, ...trailingInFlight, ...pendingOptimistic]
      : state.items;
  const completedServerIds = new Set(
    serverItems.filter(isCompletedServerItem).map((item) => item.id),
  );

  return {
    ...state,
    threadName: thread.name ?? state.threadName,
    cwd: thread.cwd ?? state.cwd,
    model: thread.model ?? state.model,
    items: mergedItems,
    itemTurnIds,
    turnTimings,
    activeTurnId,
    turnActive,
    streamingMessages: turnActive
      ? omitKeys(state.streamingMessages, completedServerIds)
      : {},
    streamingReasoning: turnActive
      ? omitKeys(state.streamingReasoning, completedServerIds)
      : {},
    streamingCommandOutput: turnActive
      ? omitKeys(state.streamingCommandOutput, completedServerIds)
      : {},
    streamingPlans: turnActive
      ? omitKeys(state.streamingPlans, completedServerIds)
      : {},
    streamingMcpProgress: turnActive
      ? omitKeys(state.streamingMcpProgress, completedServerIds)
      : {},
    pendingFileChanges: turnActive
      ? omitKeys(state.pendingFileChanges, completedServerIds)
      : {},
    notices: turnActive ? state.notices : clearRetryingNotices(state.notices),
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
      const prev = items[optimisticIndex];
      next[optimisticIndex] = {
        ...incoming,
        startedAtMs: incoming.startedAtMs ?? prev.startedAtMs ?? null,
        completedAtMs: incoming.completedAtMs ?? prev.completedAtMs ?? null,
      };
      return next;
    }
  }

  const existingIndex = items.findIndex((existing) => existing.id === incoming.id);
  if (existingIndex >= 0) {
    const next = [...items];
    const prev = items[existingIndex];
    next[existingIndex] = {
      ...incoming,
      startedAtMs: incoming.startedAtMs ?? prev.startedAtMs ?? null,
      completedAtMs: incoming.completedAtMs ?? prev.completedAtMs ?? null,
    };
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

function omitKeys<T>(record: Record<string, T>, keys: Set<string>): Record<string, T> {
  if (keys.size === 0) return record;
  let changed = false;
  const next: Record<string, T> = {};
  for (const [entryKey, entryValue] of Object.entries(record)) {
    if (keys.has(entryKey)) {
      changed = true;
    } else {
      next[entryKey] = entryValue;
    }
  }
  return changed ? next : record;
}

function clearRetryingNotices(notices: ThreadNotice[]): ThreadNotice[] {
  if (!notices.some((notice) => notice.willRetry)) return notices;
  return notices.filter((notice) => !notice.willRetry);
}

function isInFlightItem(state: ThreadViewState, item: ThreadItem): boolean {
  if (!item.id || item.id.startsWith("client-")) return false;
  if (
    item.id in state.streamingMessages ||
    item.id in state.streamingReasoning ||
    item.id in state.streamingCommandOutput ||
    item.id in state.streamingPlans ||
    item.id in state.streamingMcpProgress
  ) {
    return true;
  }
  return "status" in item && item.status === "inProgress";
}

function isCompletedServerItem(item: ThreadItem): boolean {
  if ("status" in item) {
    return item.status !== "inProgress";
  }
  return true;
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
    startedAtMs: normalizeEpochSecondsToMs(toFiniteNumber(rec.startedAt)),
    completedAtMs: normalizeEpochSecondsToMs(toFiniteNumber(rec.completedAt)),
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
    startedAtMs: toFiniteNumber(payload.startedAtMs),
    completedAtMs: toFiniteNumber(payload.completedAtMs),
  };
}

export function applyServerRequest(
  state: ThreadViewState,
  method: string,
  requestId: RequestId,
  params: unknown,
  nowMs = Date.now(),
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
      { requestId, method, params, threadId: reqThreadId, receivedAtMs: nowMs },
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
      const turn = payload.turn as {
        id?: string;
        status?: string;
        startedAt?: number | null;
      } | undefined;
      const nextTurnId = turn?.id ?? state.activeTurnId;
      const startedAtMs =
        normalizeEpochSecondsToMs(turn?.startedAt) ?? nowMs;
      const nextTurnTimings = nextTurnId
        ? {
            ...state.turnTimings,
            [nextTurnId]: {
              startedAtMs: state.turnTimings[nextTurnId]?.startedAtMs ?? startedAtMs,
              completedAtMs: null,
              durationMs: null,
              status: turn?.status ?? "inProgress",
            },
          }
        : state.turnTimings;
      return {
        ...state,
        turnActive: true,
        lastTurnFailed: false,
        activeTurnId: nextTurnId,
        turnTimings: nextTurnTimings,
        turnPlanStepTimings: {},
        prediction: null,
        strictReviewRequired: false,
        contextOverflow: null,
        notices: clearRetryingNotices(state.notices),
      };
    }

    case "turn/completed": {
      const turn = payload.turn as {
        id?: string;
        status?: string;
        startedAt?: number | null;
        completedAt?: number | null;
        durationMs?: number | null;
        error?: { message?: string } | null;
      } | undefined;
      const failed = turn?.status === "failed" || Boolean(turn?.error?.message);
      const turnErrorMessage = turn?.error?.message ?? "";
      const completedTurnId = turn?.id ?? state.activeTurnId;
      let nextTurnTimings = state.turnTimings;
      if (completedTurnId) {
        const prevTiming = state.turnTimings[completedTurnId];
        const startedAtMs =
          normalizeEpochSecondsToMs(turn?.startedAt) ?? prevTiming?.startedAtMs ?? null;
        const completedAtMs =
          normalizeEpochSecondsToMs(turn?.completedAt) ?? nowMs;
        const durationMs =
          typeof turn?.durationMs === "number" && Number.isFinite(turn.durationMs)
            ? Math.max(0, turn.durationMs)
            : startedAtMs !== null
              ? Math.max(0, completedAtMs - startedAtMs)
              : (prevTiming?.durationMs ?? null);
        nextTurnTimings = {
          ...state.turnTimings,
          [completedTurnId]: {
            startedAtMs,
            completedAtMs,
            durationMs,
            status: turn?.status ?? (failed ? "failed" : "completed"),
          },
        };
      }
      const baseNotices = clearRetryingNotices(state.notices);
      const nextNotices = turn?.error?.message
        ? [
            ...baseNotices,
            {
              id: `turn-error-${nowMs}`,
              severity: "error" as const,
              message: turn.error.message,
            },
          ]
        : baseNotices;
      return {
        ...state,
        turnActive: false,
        lastTurnFailed: failed,
        activeTurnId: null,
        turnTimings: nextTurnTimings,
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
      const existing = state.items.find((entry) => entry.id === item.id);
      const startedAtMs =
        typeof payload.startedAtMs === "number"
          ? payload.startedAtMs
          : typeof item.startedAtMs === "number"
            ? item.startedAtMs
            : (existing?.startedAtMs ?? nowMs);
      const turnId = typeof payload.turnId === "string" ? payload.turnId : state.activeTurnId;
      const bufferedChanges =
        item.type === "fileChange" ? state.pendingFileChanges[item.id] : undefined;
      const enrichedItem: ThreadItem =
        item.type === "fileChange" && bufferedChanges && item.changes.length === 0
          ? { ...item, changes: bufferedChanges, startedAtMs }
          : { ...item, startedAtMs };
      const nextState: ThreadViewState = {
        ...state,
        turnActive: true,
        activeTurnId: turnId || state.activeTurnId,
        items: upsertItem(state.items, enrichedItem),
        itemTurnIds:
          turnId && item.id
            ? { ...state.itemTurnIds, [item.id]: turnId }
            : state.itemTurnIds,
        pendingFileChanges: bufferedChanges
          ? omitKey(state.pendingFileChanges, item.id)
          : state.pendingFileChanges,
        notices: clearRetryingNotices(state.notices),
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
      const reasoningStart =
        item.type === "reasoning" ? state.streamingReasoning[item.id]?.startedAtMs : undefined;
      const enrichedItem: ThreadItem = {
        ...item,
        startedAtMs: item.startedAtMs ?? existing?.startedAtMs ?? reasoningStart ?? null,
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
        pendingFileChanges: omitKey(state.pendingFileChanges, item.id),
        notices: clearRetryingNotices(state.notices),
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
        notices: clearRetryingNotices(state.notices),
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
        notices: clearRetryingNotices(state.notices),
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
        notices: clearRetryingNotices(state.notices),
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
      if (existingIndex < 0) {
        return {
          ...state,
          pendingFileChanges: { ...state.pendingFileChanges, [itemId]: changes },
        };
      }
      const existingItem = state.items[existingIndex];
      if (existingItem.type !== "fileChange") return state;
      // 迟到的快照不能覆盖 item/completed 写入的最终结果。
      if (existingItem.status !== "inProgress") return state;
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
      const nextStepTimings: Record<string, TurnPlanStepTiming> = {
        ...state.turnPlanStepTimings,
      };
      for (const step of plan) {
        const prev = nextStepTimings[step.step];
        if (step.status === "inProgress") {
          if (!prev) {
            nextStepTimings[step.step] = { startedAtMs: nowMs, completedAtMs: null };
          } else if (prev.completedAtMs !== null) {
            nextStepTimings[step.step] = { startedAtMs: prev.startedAtMs, completedAtMs: null };
          }
        } else if (step.status === "completed") {
          if (prev && prev.completedAtMs === null) {
            nextStepTimings[step.step] = { ...prev, completedAtMs: nowMs };
          }
        }
      }
      return {
        ...state,
        turnPlan: { explanation, plan },
        turnPlanStepTimings: nextStepTimings,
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
      const usageTurnId =
        (typeof payload.turnId === "string" && payload.turnId) || state.activeTurnId || null;
      const turnTokenUsages =
        usageTurnId && tokenUsage.last
          ? { ...state.turnTokenUsages, [usageTurnId]: tokenUsage.last }
          : state.turnTokenUsages;
      return {
        ...state,
        tokenUsage,
        turnTokenUsages,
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
      const existingHook = existingIdx >= 0 ? state.hookRuns[existingIdx] : null;
      const mergedHook: HookRunView = {
        ...parsed,
        startedAtMs:
          parsed.startedAtMs ??
          existingHook?.startedAtMs ??
          (method === "hook/started" ? nowMs : null),
        completedAtMs:
          parsed.completedAtMs ??
          (method === "hook/completed" ? nowMs : existingHook?.completedAtMs ?? null),
      };
      const nextHooks =
        existingIdx >= 0
          ? state.hookRuns.map((entry, idx) => (idx === existingIdx ? mergedHook : entry))
          : [...state.hookRuns.slice(-7), mergedHook];
      return { ...state, hookRuns: nextHooks };
    }

    case "item/autoApprovalReview/started":
    case "item/autoApprovalReview/completed": {
      const parsed = parseGuardianReviewView(payload);
      if (!parsed) return state;
      const existingIdx = state.guardianReviews.findIndex(
        (entry) => entry.reviewId === parsed.reviewId,
      );
      const existingReview = existingIdx >= 0 ? state.guardianReviews[existingIdx] : null;
      const mergedReview: GuardianReviewView = {
        ...parsed,
        startedAtMs:
          parsed.startedAtMs ??
          existingReview?.startedAtMs ??
          (method === "item/autoApprovalReview/started" ? nowMs : null),
        completedAtMs:
          parsed.completedAtMs ??
          (method === "item/autoApprovalReview/completed"
            ? nowMs
            : existingReview?.completedAtMs ?? null),
      };
      const nextReviews =
        existingIdx >= 0
          ? state.guardianReviews.map((entry, idx) => (idx === existingIdx ? mergedReview : entry))
          : [...state.guardianReviews.slice(-5), mergedReview];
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

    case "gateway/budgetExceeded": {
      const reason = typeof payload.reason === "string" ? payload.reason : "budget_exceeded";
      const detail =
        payload.detail && typeof payload.detail === "object"
          ? (payload.detail as Record<string, unknown>)
          : {};
      let message: string;
      if (reason === "token_budget_exceeded") {
        const used = toFiniteNumber(detail.totalTokens);
        const limit = toFiniteNumber(detail.maxTotalTokens);
        const ratio =
          used !== null && limit !== null
            ? `（${used.toLocaleString("en-US")} / ${limit.toLocaleString("en-US")}）`
            : "";
        message = `任务已被安全护栏自动中断：单次 Token 消耗超过上限${ratio}，可在「观测与守卫」中调整或关闭自动刹车。`;
      } else if (reason === "turn_budget_exceeded") {
        const turns = toFiniteNumber(detail.turnCount);
        const maxTurns = toFiniteNumber(detail.maxTurns);
        const ratio = turns !== null && maxTurns !== null ? `（${turns} / ${maxTurns}）` : "";
        message = `任务已被安全护栏自动中断：连续轮次超过上限${ratio}，可在「观测与守卫」中调整或关闭自动刹车。`;
      } else if (reason === "wall_clock_exceeded") {
        const maxMs = toFiniteNumber(detail.maxWallClockMs);
        const mins = maxMs !== null ? `${Math.max(1, Math.round(maxMs / 60000))} 分钟` : "";
        message = `任务已被安全护栏自动中断：运行时长超过上限${mins ? `（${mins}）` : ""}，可在「观测与守卫」中调整或关闭自动刹车。`;
      } else if (reason === "model_quota_exceeded" && typeof detail.message === "string" && detail.message.trim()) {
        message = detail.message.trim();
      } else {
        message = `任务已被安全护栏自动中断（${reason}），可在「观测与守卫」查看详情。`;
      }
      return {
        ...state,
        notices: appendUniqueNotice(state.notices, {
          id: `budget-${nowMs}-${state.notices.length}`,
          severity: "warning",
          message,
        }),
      };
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
      const errObj = payload.error as
        | { message?: string; additionalDetails?: string | null }
        | string
        | undefined;
      const baseMessage =
        typeof errObj === "string"
          ? errObj
          : typeof errObj?.message === "string"
            ? errObj.message
            : JSON.stringify(errObj ?? payload);
      const additionalDetails =
        typeof errObj === "object" &&
        errObj !== null &&
        typeof errObj.additionalDetails === "string" &&
        errObj.additionalDetails.trim().length > 0
          ? errObj.additionalDetails.trim()
          : "";
      const message =
        additionalDetails && !baseMessage.includes(additionalDetails)
          ? `${baseMessage}：${additionalDetails}`
          : baseMessage;
      const willRetry = Boolean(payload.willRetry);
      const baseNotices = clearRetryingNotices(state.notices);
      return {
        ...state,
        turnActive: willRetry ? state.turnActive : false,
        activeTurnId: willRetry ? state.activeTurnId : null,
        streamingMessages: willRetry ? state.streamingMessages : {},
        streamingReasoning: willRetry ? state.streamingReasoning : {},
        streamingCommandOutput: willRetry ? state.streamingCommandOutput : {},
        streamingPlans: willRetry ? state.streamingPlans : {},
        streamingMcpProgress: willRetry ? state.streamingMcpProgress : {},
        contextOverflow: isContextOverflowError(message)
          ? { message }
          : state.contextOverflow,
        notices: [
          ...baseNotices.slice(-4),
          {
            id: `err-${nowMs}-${state.notices.length}`,
            severity: willRetry ? "warning" : "error",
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
