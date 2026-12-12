import type {
  PendingServerRequest,
  ThreadItem,
} from "./types";
import type {
  GuardianReviewView,
  HookRunView,
  StreamingReasoningState,
  ThreadViewState,
  TurnPlanStepTiming,
  TurnTiming,
} from "./thread-reducer";

const UUID_V7_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MIN_REASONABLE_EPOCH_MS = Date.UTC(2020, 0, 1);
const MAX_REASONABLE_EPOCH_MS = Date.UTC(2100, 0, 1);

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function normalizeEpochSecondsToMs(
  value: number | bigint | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const numeric = typeof value === "bigint" ? Number(value) : value;
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return numeric >= 1_000_000_000_000 ? Math.round(numeric) : Math.round(numeric * 1000);
}

export function extractUuidV7TimestampMs(id: string | null | undefined): number | null {
  if (!id || !UUID_V7_RE.test(id)) return null;
  const hex = `${id.slice(0, 8)}${id.slice(9, 13)}`;
  const parsed = Number.parseInt(hex, 16);
  if (
    !Number.isFinite(parsed) ||
    parsed < MIN_REASONABLE_EPOCH_MS ||
    parsed > MAX_REASONABLE_EPOCH_MS
  ) {
    return null;
  }
  return parsed;
}

export function formatClockTime(
  ms: number | null | undefined,
  nowMs = Date.now(),
  options: { withSeconds?: boolean } = {},
): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return "";
  }
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date(nowMs);
  const timePart = options.withSeconds
    ? `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
    : `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;

  const sameYear = date.getFullYear() === now.getFullYear();
  const sameDay =
    sameYear &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return timePart;
  }
  const monthDay = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  if (sameYear) {
    return `${monthDay} ${timePart}`;
  }
  return `${date.getFullYear()}-${monthDay} ${timePart}`;
}

export function formatFullDateTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return "";
  }
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function formatElapsedDuration(
  ms: number | null | undefined,
  options: { live?: boolean } = {},
): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "";
  const clamped = Math.max(0, Math.round(ms));

  if (!options.live && clamped < 1000) {
    return `${clamped}ms`;
  }
  if (clamped < 60_000) {
    if (options.live) {
      return `${Math.floor(clamped / 1000)}s`;
    }
    return `${(clamped / 1000).toFixed(1)}s`;
  }
  const totalSeconds = Math.floor(clamped / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${pad2(minutes)}m ${pad2(seconds)}s`;
  }
  return `${minutes}m ${pad2(seconds)}s`;
}

export function resolveItemTimestampMs(
  item: ThreadItem,
  turnTiming?: TurnTiming,
  preferCompleted = false,
): number | null {
  const primary = preferCompleted
    ? (item.completedAtMs ?? item.startedAtMs)
    : (item.startedAtMs ?? item.completedAtMs);
  if (typeof primary === "number" && Number.isFinite(primary) && primary > 0) {
    return primary;
  }
  const turnFallback = preferCompleted
    ? (turnTiming?.completedAtMs ?? turnTiming?.startedAtMs)
    : (turnTiming?.startedAtMs ?? turnTiming?.completedAtMs);
  if (typeof turnFallback === "number" && Number.isFinite(turnFallback) && turnFallback > 0) {
    return turnFallback;
  }
  return null;
}

export function resolveItemDurationMs(item: ThreadItem): number | null {
  if (
    (item.type === "commandExecution" ||
      item.type === "mcpToolCall" ||
      item.type === "dynamicToolCall") &&
    typeof item.durationMs === "number" &&
    Number.isFinite(item.durationMs)
  ) {
    return Math.max(0, item.durationMs);
  }
  if (
    typeof item.startedAtMs === "number" &&
    typeof item.completedAtMs === "number" &&
    Number.isFinite(item.startedAtMs) &&
    Number.isFinite(item.completedAtMs)
  ) {
    return Math.max(0, item.completedAtMs - item.startedAtMs);
  }
  return null;
}

export function resolveTurnDurationMs(turnTiming?: TurnTiming): number | null {
  if (!turnTiming) return null;
  if (typeof turnTiming.durationMs === "number" && Number.isFinite(turnTiming.durationMs)) {
    return Math.max(0, turnTiming.durationMs);
  }
  if (
    typeof turnTiming.startedAtMs === "number" &&
    typeof turnTiming.completedAtMs === "number" &&
    Number.isFinite(turnTiming.startedAtMs) &&
    Number.isFinite(turnTiming.completedAtMs)
  ) {
    return Math.max(0, turnTiming.completedAtMs - turnTiming.startedAtMs);
  }
  return null;
}

export function resolveServerRequestStartedAtMs(
  request: PendingServerRequest,
): number | null {
  const params = request.params as { startedAtMs?: unknown } | null | undefined;
  if (typeof params?.startedAtMs === "number" && Number.isFinite(params.startedAtMs)) {
    return params.startedAtMs;
  }
  if (typeof request.receivedAtMs === "number" && Number.isFinite(request.receivedAtMs)) {
    return request.receivedAtMs;
  }
  return null;
}

export function isItemInProgress(
  item: ThreadItem,
  state?: Pick<
    ThreadViewState,
    "streamingMessages" | "streamingReasoning" | "streamingPlans"
  >,
): boolean {
  switch (item.type) {
    case "commandExecution":
    case "fileChange":
    case "mcpToolCall":
    case "dynamicToolCall":
    case "collabAgentToolCall":
      return item.status === "inProgress";
    case "reasoning":
      return Boolean(state?.streamingReasoning[item.id]);
    case "plan":
      return Boolean(state?.streamingPlans[item.id]);
    case "agentMessage":
      return state ? item.id in state.streamingMessages : false;
    default:
      return false;
  }
}

export function resolveActiveTurnStartedAtMs(state: ThreadViewState): number | null {
  if (!state.turnActive) return null;
  const activeTurnId = state.activeTurnId;
  if (activeTurnId) {
    const turnStart = state.turnTimings[activeTurnId]?.startedAtMs;
    if (typeof turnStart === "number" && Number.isFinite(turnStart) && turnStart > 0) {
      return turnStart;
    }
    const uuidTs = extractUuidV7TimestampMs(activeTurnId);
    if (uuidTs !== null) return uuidTs;
  }

  let earliest: number | null = null;
  const consider = (candidate: number | null | undefined) => {
    if (typeof candidate !== "number" || !Number.isFinite(candidate) || candidate <= 0) {
      return;
    }
    if (earliest === null || candidate < earliest) {
      earliest = candidate;
    }
  };

  for (const reasoning of Object.values(state.streamingReasoning)) {
    consider(reasoning.startedAtMs);
  }
  for (const item of state.items) {
    if (activeTurnId && state.itemTurnIds[item.id] === activeTurnId) {
      consider(item.startedAtMs);
    }
  }
  if (earliest !== null) return earliest;

  for (const item of state.items) {
    if (isItemInProgress(item, state)) {
      consider(item.startedAtMs);
    }
  }
  return earliest;
}

export type ActiveTaskKind =
  | "thinking"
  | "command"
  | "mcp"
  | "tool"
  | "fileChange"
  | "subagent"
  | "plan"
  | "planStep"
  | "message"
  | "hook"
  | "review"
  | "approval";

export interface ActiveTaskEntry {
  key: string;
  kind: ActiveTaskKind;
  label: string;
  startedAtMs: number | null;
}

function truncateLabel(value: string, maxLen = 42): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function describePendingRequest(request: PendingServerRequest): string {
  if (request.method === "item/tool/requestUserInput") return "等待用户输入";
  if (request.method === "item/permissions/requestApproval") return "等待权限审批";
  if (
    request.method === "item/commandExecution/requestApproval" ||
    request.method === "execCommandApproval"
  ) {
    return "等待命令审批";
  }
  if (
    request.method === "item/fileChange/requestApproval" ||
    request.method === "applyPatchApproval"
  ) {
    return "等待文件审批";
  }
  if (request.method === "mcpServer/elicitation/request") return "等待 MCP 输入";
  return "等待审批";
}

export function extractActiveTasks(state: {
  items: ThreadItem[];
  itemTurnIds?: Record<string, string>;
  turnTimings?: Record<string, TurnTiming>;
  activeTurnId?: string | null;
  streamingMessages: Record<string, string>;
  streamingReasoning: Record<string, StreamingReasoningState>;
  streamingPlans: Record<string, string>;
  turnPlan: { explanation: string | null; plan: Array<{ step: string; status: string }> } | null;
  turnPlanStepTimings: Record<string, TurnPlanStepTiming>;
  hookRuns: HookRunView[];
  guardianReviews: GuardianReviewView[];
  pendingRequests: PendingServerRequest[];
}): ActiveTaskEntry[] {
  const tasks: ActiveTaskEntry[] = [];
  const itemById = new Map<string, ThreadItem>();
  for (const item of state.items) {
    if (item.id) itemById.set(item.id, item);
  }
  const isStaleFromCompletedTurn = (itemId: string): boolean => {
    if (!state.activeTurnId || !state.itemTurnIds) return false;
    const turnId = state.itemTurnIds[itemId];
    if (!turnId || turnId === state.activeTurnId) return false;
    const timing = state.turnTimings?.[turnId];
    return Boolean(timing && timing.status !== "inProgress");
  };

  for (const [itemId, reasoning] of Object.entries(state.streamingReasoning)) {
    const item = itemById.get(itemId);
    const summaryLine = reasoning.summary.find((line) => line.trim().length > 0);
    tasks.push({
      key: `thinking:${itemId}`,
      kind: "thinking",
      label: summaryLine ? `思考：${truncateLabel(summaryLine, 34)}` : "思考中",
      startedAtMs: reasoning.startedAtMs ?? item?.startedAtMs ?? null,
    });
  }

  for (const [itemId] of Object.entries(state.streamingPlans)) {
    const item = itemById.get(itemId);
    tasks.push({
      key: `plan:${itemId}`,
      kind: "plan",
      label: "规划方案",
      startedAtMs: item?.startedAtMs ?? null,
    });
  }

  for (const item of state.items) {
    if (item.id && isStaleFromCompletedTurn(item.id)) continue;
    if (item.type === "commandExecution" && item.status === "inProgress") {
      tasks.push({
        key: `command:${item.id}`,
        kind: "command",
        label: truncateLabel(item.command || "执行命令"),
        startedAtMs: item.startedAtMs ?? null,
      });
    } else if (item.type === "mcpToolCall" && item.status === "inProgress") {
      tasks.push({
        key: `mcp:${item.id}`,
        kind: "mcp",
        label: truncateLabel(`${item.server}/${item.tool}`),
        startedAtMs: item.startedAtMs ?? null,
      });
    } else if (item.type === "dynamicToolCall" && item.status === "inProgress") {
      tasks.push({
        key: `tool:${item.id}`,
        kind: "tool",
        label: truncateLabel(item.namespace ? `${item.namespace}/${item.tool}` : item.tool),
        startedAtMs: item.startedAtMs ?? null,
      });
    } else if (item.type === "fileChange" && item.status === "inProgress") {
      tasks.push({
        key: `fileChange:${item.id}`,
        kind: "fileChange",
        label:
          item.changes.length > 0
            ? `修改 ${item.changes.length} 个文件`
            : "应用文件变更",
        startedAtMs: item.startedAtMs ?? null,
      });
    } else if (item.type === "collabAgentToolCall" && item.status === "inProgress") {
      tasks.push({
        key: `subagent:${item.id}`,
        kind: "subagent",
        label: truncateLabel(`子代理 ${item.tool}`),
        startedAtMs: item.startedAtMs ?? null,
      });
    }
  }

  for (const [itemId] of Object.entries(state.streamingMessages)) {
    const item = itemById.get(itemId);
    tasks.push({
      key: `message:${itemId}`,
      kind: "message",
      label: "生成回复",
      startedAtMs: item?.startedAtMs ?? null,
    });
  }

  if (state.turnPlan?.plan.length) {
    for (const [idx, step] of state.turnPlan.plan.entries()) {
      if (step.status === "inProgress") {
        const timing = state.turnPlanStepTimings[step.step];
        tasks.push({
          key: `planStep:${idx}:${step.step}`,
          kind: "planStep",
          label: truncateLabel(step.step, 36),
          startedAtMs: timing?.startedAtMs ?? null,
        });
      }
    }
  }

  for (const hook of state.hookRuns) {
    if (hook.status === "running") {
      tasks.push({
        key: `hook:${hook.id}`,
        kind: "hook",
        label: truncateLabel(`钩子 ${hook.eventName}`),
        startedAtMs: hook.startedAtMs ?? null,
      });
    }
  }

  for (const review of state.guardianReviews) {
    if (review.status === "inProgress") {
      tasks.push({
        key: `review:${review.reviewId}`,
        kind: "review",
        label: truncateLabel(`守护审查 ${review.actionLabel}`),
        startedAtMs: review.startedAtMs ?? null,
      });
    }
  }

  for (const req of state.pendingRequests) {
    tasks.push({
      key: `approval:${String(req.requestId)}`,
      kind: "approval",
      label: describePendingRequest(req),
      startedAtMs: resolveServerRequestStartedAtMs(req),
    });
  }

  return tasks;
}
