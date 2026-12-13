import type { StreamingReasoningState } from "./thread-reducer";
import type { ThreadItem } from "./types";

export type ProcessVisibilityMode = "clean" | "compact" | "full";

export type TimelineItemTier = "conversation" | "keyProcess" | "trace";

export type ProcessCategory =
  | "reasoning"
  | "plan"
  | "command"
  | "fileChange"
  | "tool"
  | "search"
  | "agent"
  | "commentary"
  | "other";

export interface ProcessVisibilityOption {
  id: ProcessVisibilityMode;
  label: string;
  shortLabel: string;
  description: string;
}

export const PROCESS_VISIBILITY_STORAGE_KEY = "codex-process-visibility";
export const DEFAULT_PROCESS_VISIBILITY: ProcessVisibilityMode = "compact";

export const PROCESS_VISIBILITY_OPTIONS: readonly ProcessVisibilityOption[] = [
  {
    id: "clean",
    label: "仅看结论",
    shortLabel: "精简",
    description: "隐藏全部思考与过程，仅保留核心问答与最终结论（保留异常与运行提示）",
  },
  {
    id: "compact",
    label: "折叠过程",
    shortLabel: "折叠",
    description: "保留关键对话进展、计划与文件改动，仅折叠内部思考与底层命令",
  },
  {
    id: "full",
    label: "完整过程",
    shortLabel: "完整",
    description: "按时间线完整展开所有思考过程与程序操作",
  },
] as const;

const MODE_SET = new Set<string>(PROCESS_VISIBILITY_OPTIONS.map((option) => option.id));

export function isProcessVisibilityMode(value: unknown): value is ProcessVisibilityMode {
  return typeof value === "string" && MODE_SET.has(value);
}

export function getStoredProcessVisibility(): ProcessVisibilityMode {
  try {
    const saved = localStorage.getItem(PROCESS_VISIBILITY_STORAGE_KEY);
    if (isProcessVisibilityMode(saved)) {
      return saved;
    }
  } catch {
    // localStorage unavailable
  }
  return DEFAULT_PROCESS_VISIBILITY;
}

export function saveProcessVisibility(mode: ProcessVisibilityMode): void {
  const resolved = isProcessVisibilityMode(mode) ? mode : DEFAULT_PROCESS_VISIBILITY;
  try {
    localStorage.setItem(PROCESS_VISIBILITY_STORAGE_KEY, resolved);
  } catch {
    // localStorage unavailable
  }
}

export function nextProcessVisibilityMode(
  current: ProcessVisibilityMode,
): ProcessVisibilityMode {
  switch (current) {
    case "compact":
      return "clean";
    case "clean":
      return "full";
    case "full":
      return "compact";
  }
}

export interface ProcessStreamingState {
  streamingMessages: Record<string, string>;
  streamingReasoning: Record<string, StreamingReasoningState>;
  streamingCommandOutput: Record<string, string>;
  streamingPlans: Record<string, string>;
  streamingMcpProgress: Record<string, string[]>;
}

const EMPTY_STREAMING: ProcessStreamingState = {
  streamingMessages: {},
  streamingReasoning: {},
  streamingCommandOutput: {},
  streamingPlans: {},
  streamingMcpProgress: {},
};

export interface ProcessGroupEntry {
  item: ThreadItem;
  itemKey: string;
  index: number;
  category: ProcessCategory;
}

export interface ProcessCategoryCounts {
  reasoning: number;
  plan: number;
  command: number;
  fileChange: number;
  tool: number;
  search: number;
  agent: number;
  commentary: number;
  other: number;
}

export interface ProcessGroupSummary {
  totalCount: number;
  counts: ProcessCategoryCounts;
  fileChangedCount: number;
  failedCount: number;
  isLive: boolean;
  durationMs: number | null;
  activeLabel: string | null;
  firstFailureLabel: string | null;
  latestReasoningPreview: string | null;
  itemKeys: ReadonlySet<string>;
}

export interface SignalTimelineSegment {
  kind: "item";
  item: ThreadItem;
  itemKey: string;
  index: number;
  tier: "conversation" | "keyProcess";
  isCommentary: boolean;
}

export interface ProcessGroupTimelineSegment {
  kind: "processGroup";
  id: string;
  entries: ProcessGroupEntry[];
  summary: ProcessGroupSummary;
}

export type TimelineSegment = SignalTimelineSegment | ProcessGroupTimelineSegment;

export type ProcessGroupDisplayState = "hidden" | "collapsed" | "expanded";

export interface ProcessGroupDisplayResolution {
  display: ProcessGroupDisplayState;
  forcedReason: "search" | "error" | "live" | null;
}

function truncateText(value: string, maxLen: number): string {
  const compact = value.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function cleanMarkdownInline(value: string): string {
  return value
    .replace(/^#+\s*/gm, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function classifyThreadItem(
  item: ThreadItem,
  options: { promoteCommentaryToSignal?: boolean } = {},
):
  | { kind: "signal"; tier: "conversation" }
  | { kind: "process"; tier: "keyProcess" | "trace"; category: ProcessCategory } {
  switch (item.type) {
    case "userMessage":
    case "imageGeneration":
    case "contextCompaction":
      return { kind: "signal", tier: "conversation" };
    case "agentMessage":
      if (item.phase === "commentary" && !options.promoteCommentaryToSignal) {
        return { kind: "process", tier: "keyProcess", category: "commentary" };
      }
      return { kind: "signal", tier: "conversation" };
    case "reasoning":
      return { kind: "process", tier: "trace", category: "reasoning" };
    case "plan":
      return { kind: "process", tier: "keyProcess", category: "plan" };
    case "commandExecution":
      return { kind: "process", tier: "trace", category: "command" };
    case "fileChange":
      return { kind: "process", tier: "keyProcess", category: "fileChange" };
    case "mcpToolCall":
    case "dynamicToolCall":
    case "functionCallOutput":
      return { kind: "process", tier: "trace", category: "tool" };
    case "webSearch":
      return { kind: "process", tier: "trace", category: "search" };
    case "collabAgentToolCall":
    case "subAgentActivity":
      return { kind: "process", tier: "trace", category: "agent" };
    default:
      return { kind: "process", tier: "trace", category: "other" };
  }
}

export function isProcessItemFailed(item: ThreadItem): boolean {
  switch (item.type) {
    case "commandExecution":
      return (
        item.status === "failed" ||
        item.status === "declined" ||
        (item.exitCode !== null && item.exitCode !== 0)
      );
    case "fileChange":
      return item.status === "failed" || item.status === "declined";
    case "mcpToolCall":
      return item.status === "failed" || item.error !== null;
    case "dynamicToolCall":
      return item.status === "failed" || item.success === false;
    case "collabAgentToolCall":
      return item.status === "failed";
    default:
      return false;
  }
}

export function isProcessItemLive(
  item: ThreadItem,
  streaming: ProcessStreamingState = EMPTY_STREAMING,
): boolean {
  const itemId = item.id;
  switch (item.type) {
    case "reasoning":
      return Boolean(itemId && streaming.streamingReasoning[itemId]);
    case "plan":
      return Boolean(itemId && streaming.streamingPlans[itemId] !== undefined);
    case "agentMessage":
      return Boolean(itemId && streaming.streamingMessages[itemId] !== undefined);
    case "commandExecution":
      return (
        item.status === "inProgress" ||
        Boolean(itemId && streaming.streamingCommandOutput[itemId] !== undefined)
      );
    case "fileChange":
      return item.status === "inProgress";
    case "mcpToolCall":
      return (
        item.status === "inProgress" ||
        Boolean(itemId && (streaming.streamingMcpProgress[itemId]?.length ?? 0) > 0)
      );
    case "dynamicToolCall":
      return item.status === "inProgress";
    case "collabAgentToolCall":
      return item.status === "inProgress";
    default:
      return false;
  }
}

export function extractReasoningPreview(
  item: Extract<ThreadItem, { type: "reasoning" }>,
  streamingReasoning?: StreamingReasoningState,
): string | null {
  const summaries = streamingReasoning ? streamingReasoning.summary : item.summary;
  const contents = streamingReasoning ? streamingReasoning.content : item.content;
  const pool = [...summaries, ...contents];
  for (let idx = pool.length - 1; idx >= 0; idx -= 1) {
    const raw = pool[idx];
    if (!raw || !raw.trim()) continue;
    const lines = raw
      .split("\n")
      .map((line) => cleanMarkdownInline(line))
      .filter((line) => line.length > 0);
    if (lines.length > 0) {
      return truncateText(lines[0], 84);
    }
  }
  return null;
}

function describeActiveStep(
  entry: ProcessGroupEntry,
  streaming: ProcessStreamingState,
): string {
  const { item } = entry;
  switch (item.type) {
    case "reasoning": {
      const preview = extractReasoningPreview(
        item,
        item.id ? streaming.streamingReasoning[item.id] : undefined,
      );
      return preview ? `思考中：${truncateText(preview, 54)}` : "正在思考...";
    }
    case "plan":
      return "正在制定执行计划...";
    case "commandExecution":
      return `执行命令：${truncateText(item.command, 48)}`;
    case "fileChange":
      return `修改 ${item.changes.length} 个文件`;
    case "mcpToolCall":
      return `调用 MCP：${truncateText(`${item.server}/${item.tool}`, 42)}`;
    case "dynamicToolCall":
      return `调用工具：${truncateText(item.tool, 42)}`;
    case "webSearch":
      return `搜索网页：${truncateText(item.query, 42)}`;
    case "collabAgentToolCall":
      return `协作子代理：${item.tool}`;
    case "agentMessage": {
      const liveText = item.id ? streaming.streamingMessages[item.id] : undefined;
      const text = liveText ?? item.text;
      return text.trim() ? `过程说明：${truncateText(text, 48)}` : "生成过程说明...";
    }
    default:
      return "正在执行操作...";
  }
}

function describeFailedStep(item: ThreadItem): string {
  switch (item.type) {
    case "commandExecution": {
      const exitText =
        item.exitCode !== null ? `（退出码 ${item.exitCode}）` : "";
      return `命令失败：${truncateText(item.command, 46)}${exitText}`;
    }
    case "fileChange":
      return `文件改动失败（${item.changes.length} 个文件）`;
    case "mcpToolCall": {
      const detail = item.error?.message
        ? ` — ${truncateText(item.error.message, 36)}`
        : "";
      return `MCP 失败：${truncateText(`${item.server}/${item.tool}`, 36)}${detail}`;
    }
    case "dynamicToolCall":
      return `工具失败：${truncateText(item.tool, 42)}`;
    case "collabAgentToolCall":
      return `子代理失败：${item.tool}`;
    default:
      return "操作执行失败";
  }
}

function summarizeProcessEntries(
  entries: ProcessGroupEntry[],
  streaming: ProcessStreamingState,
): ProcessGroupSummary {
  const counts: ProcessCategoryCounts = {
    reasoning: 0,
    plan: 0,
    command: 0,
    fileChange: 0,
    tool: 0,
    search: 0,
    agent: 0,
    commentary: 0,
    other: 0,
  };
  let fileChangedCount = 0;
  let failedCount = 0;
  let isLive = false;
  let activeLabel: string | null = null;
  let firstFailureLabel: string | null = null;
  let latestReasoningPreview: string | null = null;
  let minStartMs = Number.POSITIVE_INFINITY;
  let maxEndMs = Number.NEGATIVE_INFINITY;
  let fallbackDurationSum = 0;
  const itemKeys = new Set<string>();

  for (const entry of entries) {
    const { item, itemKey, category } = entry;
    itemKeys.add(itemKey);
    counts[category] += 1;

    if (item.type === "fileChange") {
      fileChangedCount += item.changes.length;
    }

    if (isProcessItemFailed(item)) {
      failedCount += 1;
      if (!firstFailureLabel) {
        firstFailureLabel = describeFailedStep(item);
      }
    }

    const entryLive = isProcessItemLive(item, streaming);
    if (entryLive) {
      isLive = true;
      activeLabel = describeActiveStep(entry, streaming);
    }

    if (item.type === "reasoning") {
      const preview = extractReasoningPreview(
        item,
        item.id ? streaming.streamingReasoning[item.id] : undefined,
      );
      if (preview) {
        latestReasoningPreview = preview;
      }
    }

    if (typeof item.startedAtMs === "number" && item.startedAtMs > 0) {
      minStartMs = Math.min(minStartMs, item.startedAtMs);
    }
    if (typeof item.completedAtMs === "number" && item.completedAtMs > 0) {
      maxEndMs = Math.max(maxEndMs, item.completedAtMs);
    }
    if (
      (item.type === "commandExecution" ||
        item.type === "mcpToolCall" ||
        item.type === "dynamicToolCall") &&
      typeof item.durationMs === "number" &&
      item.durationMs > 0
    ) {
      fallbackDurationSum += item.durationMs;
    }
  }

  let durationMs: number | null = null;
  if (
    Number.isFinite(minStartMs) &&
    Number.isFinite(maxEndMs) &&
    maxEndMs >= minStartMs
  ) {
    durationMs = maxEndMs - minStartMs;
  } else if (fallbackDurationSum > 0) {
    durationMs = fallbackDurationSum;
  }

  return {
    totalCount: entries.length,
    counts,
    fileChangedCount,
    failedCount,
    isLive,
    durationMs,
    activeLabel,
    firstFailureLabel,
    latestReasoningPreview,
    itemKeys,
  };
}

function findPromotedCommentaryKeys(
  items: ThreadItem[],
  itemTurnIds: Record<string, string>,
  turnActive: boolean,
  activeTurnId: string | null,
  streamingMessages: Record<string, string>,
): Set<string> {
  const promoted = new Set<string>();
  const turnsWithSignalReply = new Set<string>();
  const lastCommentaryKeyByTurn = new Map<string, string>();

  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    if (item.type !== "agentMessage") continue;
    const itemKey = item.id || String(idx);
    const turnId = item.id ? itemTurnIds[item.id] : undefined;
    if (!turnId) continue;

    const liveText = item.id ? streamingMessages[item.id] : undefined;
    const text = (liveText ?? item.text ?? "").trim();
    if (!text && liveText === undefined) continue;

    if (item.phase === "commentary") {
      lastCommentaryKeyByTurn.set(turnId, itemKey);
    } else {
      turnsWithSignalReply.add(turnId);
    }
  }

  for (const [turnId, itemKey] of lastCommentaryKeyByTurn.entries()) {
    const isRunningTurn = turnActive && activeTurnId === turnId;
    if (!isRunningTurn && !turnsWithSignalReply.has(turnId)) {
      promoted.add(itemKey);
    }
  }

  return promoted;
}

export function buildTimelineSegments(
  items: ThreadItem[],
  options: {
    mode?: ProcessVisibilityMode;
    itemTurnIds?: Record<string, string>;
    turnActive?: boolean;
    activeTurnId?: string | null;
    streaming?: ProcessStreamingState;
  } = {},
): TimelineSegment[] {
  const mode = options.mode ?? "compact";
  const itemTurnIds = options.itemTurnIds ?? {};
  const turnActive = options.turnActive ?? false;
  const activeTurnId = options.activeTurnId ?? null;
  const streaming = options.streaming ?? EMPTY_STREAMING;

  const promotedCommentaryKeys = findPromotedCommentaryKeys(
    items,
    itemTurnIds,
    turnActive,
    activeTurnId,
    streaming.streamingMessages,
  );

  const segments: TimelineSegment[] = [];
  let pendingProcess: ProcessGroupEntry[] = [];

  const flushPending = () => {
    if (pendingProcess.length === 0) return;
    const entries = pendingProcess;
    pendingProcess = [];
    segments.push({
      kind: "processGroup",
      id: `trace:${entries[0].itemKey}`,
      entries,
      summary: summarizeProcessEntries(entries, streaming),
    });
  };

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const itemKey = item.id || String(index);
    const role = classifyThreadItem(item, {
      promoteCommentaryToSignal: promotedCommentaryKeys.has(itemKey),
    });

    const keepInline =
      role.kind === "signal" ||
      mode === "full" ||
      (mode === "compact" && role.tier === "keyProcess");

    if (keepInline) {
      flushPending();
      segments.push({
        kind: "item",
        item,
        itemKey,
        index,
        tier: role.kind === "signal" ? "conversation" : "keyProcess",
        isCommentary:
          role.kind === "process" && role.category === "commentary",
      });
    } else {
      pendingProcess.push({
        item,
        itemKey,
        index,
        category: role.category,
      });
    }
  }

  flushPending();
  return segments;
}

export function countProcessItems(segments: TimelineSegment[]): number {
  let total = 0;
  for (const segment of segments) {
    if (segment.kind === "processGroup") {
      total += segment.summary.totalCount;
    }
  }
  return total;
}

export function formatProcessBreakdown(summary: ProcessGroupSummary): string[] {
  const parts: string[] = [];
  const { counts, fileChangedCount } = summary;
  if (counts.reasoning > 0) parts.push(`思考 ×${counts.reasoning}`);
  if (counts.plan > 0) parts.push(`计划 ×${counts.plan}`);
  if (counts.command > 0) parts.push(`命令 ×${counts.command}`);
  if (counts.fileChange > 0) {
    parts.push(
      fileChangedCount > 0
        ? `文件改动 ${fileChangedCount} 个`
        : `文件改动 ×${counts.fileChange}`,
    );
  }
  if (counts.tool > 0) parts.push(`工具 ×${counts.tool}`);
  if (counts.search > 0) parts.push(`搜索 ×${counts.search}`);
  if (counts.agent > 0) parts.push(`子代理 ×${counts.agent}`);
  if (counts.commentary > 0) parts.push(`旁白 ×${counts.commentary}`);
  if (counts.other > 0) parts.push(`其他 ×${counts.other}`);
  return parts;
}

export function resolveProcessGroupDisplay(
  mode: ProcessVisibilityMode,
  group: ProcessGroupTimelineSegment,
  options: {
    manualExpanded?: boolean;
    containsSearchHit?: boolean;
  } = {},
): ProcessGroupDisplayResolution {
  if (options.containsSearchHit) {
    return { display: "expanded", forcedReason: "search" };
  }

  if (mode === "full") {
    return {
      display: options.manualExpanded === false ? "collapsed" : "expanded",
      forcedReason: null,
    };
  }

  if (mode === "compact") {
    return {
      display: options.manualExpanded === true ? "expanded" : "collapsed",
      forcedReason: group.summary.failedCount > 0
        ? "error"
        : group.summary.isLive
          ? "live"
          : null,
    };
  }

  if (options.manualExpanded === true) {
    return { display: "expanded", forcedReason: null };
  }
  if (group.summary.isLive) {
    return { display: "collapsed", forcedReason: "live" };
  }
  if (group.summary.failedCount > 0) {
    return { display: "collapsed", forcedReason: "error" };
  }
  return { display: "hidden", forcedReason: null };
}

function areProcessSummariesEqual(
  left: ProcessGroupSummary,
  right: ProcessGroupSummary,
): boolean {
  return (
    left.totalCount === right.totalCount &&
    left.fileChangedCount === right.fileChangedCount &&
    left.failedCount === right.failedCount &&
    left.isLive === right.isLive &&
    left.durationMs === right.durationMs &&
    left.activeLabel === right.activeLabel &&
    left.firstFailureLabel === right.firstFailureLabel &&
    left.latestReasoningPreview === right.latestReasoningPreview &&
    left.counts.reasoning === right.counts.reasoning &&
    left.counts.command === right.counts.command &&
    left.counts.fileChange === right.counts.fileChange &&
    left.counts.tool === right.counts.tool &&
    left.counts.search === right.counts.search &&
    left.counts.agent === right.counts.agent &&
    left.counts.plan === right.counts.plan &&
    left.counts.commentary === right.counts.commentary
  );
}

function areProcessEntriesEqual(
  left: ProcessGroupEntry[],
  right: ProcessGroupEntry[],
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (
      left[i].item !== right[i].item ||
      left[i].itemKey !== right[i].itemKey ||
      left[i].index !== right[i].index ||
      left[i].category !== right[i].category
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Preserves object identity for unchanged TimelineSegments across streaming updates so
 * memoized historical `ProcessTraceGroup` instances avoid unnecessary re-renders.
 */
export function reuseStableTimelineSegments(
  prev: TimelineSegment[],
  next: TimelineSegment[],
): TimelineSegment[] {
  if (prev.length === 0 || next.length === 0) return next;

  const prevGroups = new Map<string, ProcessGroupTimelineSegment>();
  const prevItems = new Map<string, Extract<TimelineSegment, { kind: "item" }>>();
  for (const seg of prev) {
    if (seg.kind === "processGroup") {
      prevGroups.set(seg.id, seg);
    } else {
      prevItems.set(seg.itemKey, seg);
    }
  }

  let allSameAsPrev = prev.length === next.length;
  const stabilized = next.map((seg, idx) => {
    let resolved: TimelineSegment = seg;
    if (seg.kind === "processGroup") {
      const prevSeg = prevGroups.get(seg.id);
      if (
        prevSeg &&
        areProcessEntriesEqual(prevSeg.entries, seg.entries) &&
        areProcessSummariesEqual(prevSeg.summary, seg.summary)
      ) {
        resolved = prevSeg;
      }
    } else {
      const prevSeg = prevItems.get(seg.itemKey);
      if (
        prevSeg &&
        prevSeg.item === seg.item &&
        prevSeg.index === seg.index &&
        prevSeg.tier === seg.tier &&
        prevSeg.isCommentary === seg.isCommentary
      ) {
        resolved = prevSeg;
      }
    }
    if (allSameAsPrev && prev[idx] !== resolved) {
      allSameAsPrev = false;
    }
    return resolved;
  });

  return allSameAsPrev ? prev : stabilized;
}
