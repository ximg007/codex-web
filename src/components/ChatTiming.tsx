import { memo, useMemo, useSyncExternalStore } from "react";
import {
  Brain,
  Clock,
  FileCode,
  ListChecks,
  Loader2,
  MessageSquare,
  ShieldCheck,
  Terminal,
  Users,
  Wrench,
  AlertCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  extractActiveTasks,
  formatClockTime,
  formatElapsedDuration,
  formatFullDateTime,
  resolveActiveTurnStartedAtMs,
  type ActiveTaskKind,
} from "@/lib/timing";
import type { ThreadViewState } from "@/lib/thread-reducer";

// ── Shared 1s clock store (zero intervals when idle, 1 shared interval for N timers) ──

let currentTickMs = Date.now();
const listeners = new Set<() => void>();
let timerHandle: ReturnType<typeof setInterval> | null = null;

function startClockIfNeeded() {
  if (timerHandle !== null || listeners.size === 0) return;
  currentTickMs = Date.now();
  timerHandle = setInterval(() => {
    currentTickMs = Date.now();
    for (const listener of listeners) {
      listener();
    }
  }, 1000);
}

function stopClockIfIdle() {
  if (listeners.size === 0 && timerHandle !== null) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
}

function subscribeClock(listener: () => void): () => void {
  listeners.add(listener);
  startClockIfNeeded();
  return () => {
    listeners.delete(listener);
    stopClockIfIdle();
  };
}

function subscribeNoop(): () => void {
  return () => {};
}

function getClockSnapshot(): number {
  return currentTickMs;
}

function getIdleSnapshot(): number {
  return 0;
}

function useLiveNowMs(active: boolean): number {
  const subscribedNow = useSyncExternalStore(
    active ? subscribeClock : subscribeNoop,
    active ? getClockSnapshot : getIdleSnapshot,
    getIdleSnapshot,
  );
  return active ? subscribedNow : 0;
}

// ── Time point badge ──────────────────────────────────────────────────

export const TimePointBadge = memo(function TimePointBadge({
  timestampMs,
  withSeconds = false,
  prefix,
  className,
}: {
  timestampMs: number | null | undefined;
  withSeconds?: boolean;
  prefix?: string;
  className?: string;
}) {
  if (
    timestampMs === null ||
    timestampMs === undefined ||
    !Number.isFinite(timestampMs) ||
    timestampMs <= 0
  ) {
    return null;
  }
  const label = formatClockTime(timestampMs, Date.now(), { withSeconds });
  if (!label) return null;
  const full = formatFullDateTime(timestampMs);
  const iso = new Date(timestampMs).toISOString();
  return (
    <time
      dateTime={iso}
      title={full}
      className={cn(
        "shrink-0 font-mono text-[10px] tabular-nums text-text-tertiary",
        className,
      )}
    >
      {prefix ? `${prefix}${label}` : label}
    </time>
  );
});

// ── Live elapsed duration badge ───────────────────────────────────────

export const LiveElapsed = memo(function LiveElapsed({
  startedAtMs,
  active = true,
  prefix,
  className,
}: {
  startedAtMs: number | null | undefined;
  active?: boolean;
  prefix?: string;
  className?: string;
}) {
  const hasStart =
    typeof startedAtMs === "number" && Number.isFinite(startedAtMs) && startedAtMs > 0;
  const nowMs = useLiveNowMs(active && hasStart);
  if (!hasStart) return null;
  const elapsedMs = Math.max(0, nowMs - startedAtMs);
  const formatted = formatElapsedDuration(elapsedMs, { live: true });
  return (
    <span
      title={`开始于 ${formatFullDateTime(startedAtMs)}`}
      className={cn(
        "shrink-0 font-mono text-[10px] tabular-nums text-text-tertiary",
        className,
      )}
    >
      {prefix ? `${prefix}${formatted}` : formatted}
    </span>
  );
});

// ── Active working / thinking / concurrent tasks strip ────────────────

function renderTaskIcon(kind: ActiveTaskKind) {
  switch (kind) {
    case "thinking":
      return <Brain className="h-3 w-3 shrink-0 text-accent" />;
    case "command":
      return <Terminal className="h-3 w-3 shrink-0 text-warning" />;
    case "mcp":
    case "tool":
      return <Wrench className="h-3 w-3 shrink-0 text-accent" />;
    case "fileChange":
      return <FileCode className="h-3 w-3 shrink-0 text-info" />;
    case "subagent":
      return <Users className="h-3 w-3 shrink-0 text-accent" />;
    case "plan":
    case "planStep":
      return <ListChecks className="h-3 w-3 shrink-0 text-info" />;
    case "message":
      return <MessageSquare className="h-3 w-3 shrink-0 text-accent" />;
    case "review":
      return <ShieldCheck className="h-3 w-3 shrink-0 text-warning" />;
    case "approval":
      return <AlertCircle className="h-3 w-3 shrink-0 text-warning" />;
    case "hook":
    default:
      return <Clock className="h-3 w-3 shrink-0 text-text-tertiary" />;
  }
}

export const ActiveWorkStrip = memo(function ActiveWorkStrip({
  state,
}: {
  state: ThreadViewState;
}) {
  // 只依赖实际读取的字段：state 每次流式更新都是新对象，依赖整个 state 会让 memo 失效
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const activeTasks = useMemo(() => extractActiveTasks(state), [
    state.items,
    state.itemTurnIds,
    state.turnTimings,
    state.activeTurnId,
    state.streamingMessages,
    state.streamingReasoning,
    state.streamingPlans,
    state.turnPlan,
    state.turnPlanStepTimings,
    state.hookRuns,
    state.guardianReviews,
    state.pendingRequests,
  ]);
  const turnStartedAtMs = useMemo(
    () => resolveActiveTurnStartedAtMs(state),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 同上，只依赖实际读取的字段
    [
      state.turnActive,
      state.activeTurnId,
      state.turnTimings,
      state.streamingReasoning,
      state.items,
      state.itemTurnIds,
      state.streamingMessages,
      state.streamingPlans,
    ],
  );

  if (!state.turnActive) {
    return null;
  }

  const thinkingTasks = activeTasks.filter((task) => task.kind === "thinking");
  const otherTasks = activeTasks.filter((task) => task.kind !== "thinking");
  const hasMultipleConcurrent = activeTasks.length > 1;

  const headline = (() => {
    if (hasMultipleConcurrent) {
      return `正在并行处理 ${activeTasks.length} 项任务`;
    }
    if (thinkingTasks.length > 0 && otherTasks.length === 0) {
      return "正在思考";
    }
    return "正在工作";
  })();

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="active-work-strip"
      className="fade-in rounded-lg border border-accent/25 bg-bg-surface/90 px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex items-center gap-1.5 font-medium text-accent">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>{headline}</span>
        </span>
        {turnStartedAtMs !== null && (
          <LiveElapsed
            startedAtMs={turnStartedAtMs}
            prefix="总耗时 "
            className="rounded bg-accent/10 px-1.5 py-0.5 text-accent"
          />
        )}
        {turnStartedAtMs !== null && (
          <TimePointBadge
            timestampMs={turnStartedAtMs}
            withSeconds
            prefix="开始于 "
            className="ml-auto"
          />
        )}
      </div>

      {activeTasks.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5 border-t border-border-subtle pt-1.5">
          {activeTasks.map((task) => (
            <div
              key={task.key}
              data-active-task-key={task.key}
              className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border-subtle bg-bg-base/80 px-2 py-1 text-[11px]"
            >
              {renderTaskIcon(task.kind)}
              <span className="max-w-[220px] truncate text-text-secondary">
                {task.label}
              </span>
              {task.startedAtMs !== null && (
                <LiveElapsed
                  startedAtMs={task.startedAtMs}
                  className="text-text-primary"
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
