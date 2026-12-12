import type { QueuedPrompt } from "@/lib/thread-reducer";

export const COALESCABLE_DELTA_METHODS = new Set<string>([
  "item/agentMessage/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/commandExecution/outputDelta",
  "item/plan/delta",
  "item/mcpToolCall/progress",
]);

export function isCoalescableDeltaNotification(method: string): boolean {
  return COALESCABLE_DELTA_METHODS.has(method);
}

export interface AtomicNotificationBatcher<TEvent> {
  enqueueDelta: (event: TEvent) => void;
  flushSync: () => number;
  drainWithBoundary: (onDrain: (pending: TEvent[]) => void) => void;
  clear: () => void;
  pendingCount: () => number;
}

export function createAtomicNotificationBatcher<TEvent>({
  debounceMs = 16,
  maxWaitMs = 50,
  onFlush,
}: {
  debounceMs?: number;
  maxWaitMs?: number;
  onFlush: (batch: TEvent[]) => void;
}): AtomicNotificationBatcher<TEvent> {
  let queue: TEvent[] = [];
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (maxWaitTimer !== null) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = null;
    }
  };

  const takeQueue = (): TEvent[] => {
    clearTimers();
    if (queue.length === 0) return [];
    const batch = queue;
    queue = [];
    return batch;
  };

  const flushSync = (): number => {
    const batch = takeQueue();
    if (batch.length === 0) return 0;
    onFlush(batch);
    return batch.length;
  };

  const enqueueDelta = (event: TEvent) => {
    queue.push(event);

    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      flushSync();
    }, debounceMs);

    if (maxWaitTimer === null && maxWaitMs > debounceMs) {
      maxWaitTimer = setTimeout(() => {
        flushSync();
      }, maxWaitMs);
    }
  };

  const drainWithBoundary = (onDrain: (pending: TEvent[]) => void) => {
    const batch = takeQueue();
    onDrain(batch);
  };

  const clear = () => {
    clearTimers();
    queue = [];
  };

  const pendingCount = () => queue.length;

  return {
    enqueueDelta,
    flushSync,
    drainWithBoundary,
    clear,
    pendingCount,
  };
}

export interface MonotonicDebouncer {
  schedule: () => void;
  runNow: () => void;
  isCurrent: (seq: number) => boolean;
  cancel: () => void;
}

export function createMonotonicDebouncer({
  delayMs = 50,
  onRun,
}: {
  delayMs?: number;
  onRun: (seq: number) => void;
}): MonotonicDebouncer {
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const runNow = () => {
    clearTimer();
    seq += 1;
    onRun(seq);
  };

  const schedule = () => {
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      seq += 1;
      onRun(seq);
    }, delayMs);
  };

  const isCurrent = (candidate: number) => candidate === seq;

  const cancel = () => {
    clearTimer();
    seq += 1;
  };

  return { schedule, runNow, isCurrent, cancel };
}

export function areQueuedPromptsEqual(
  prev: QueuedPrompt[],
  next: QueuedPrompt[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const left = prev[i];
    const right = next[i];
    if (
      left.id !== right.id ||
      left.displayText !== right.displayText ||
      left.createdAtMs !== right.createdAtMs ||
      left.input.length !== right.input.length
    ) {
      return false;
    }
  }
  return true;
}
