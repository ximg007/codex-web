import { describe, it, expect, vi, afterEach } from "vitest";
import {
  areQueuedPromptsEqual,
  createAtomicNotificationBatcher,
  createMonotonicDebouncer,
  isCoalescableDeltaNotification,
} from "./state-sync-batcher";
import type { QueuedPrompt } from "./thread-reducer";

afterEach(() => {
  vi.useRealTimers();
});

describe("isCoalescableDeltaNotification", () => {
  it("classifies high-frequency delta methods vs structural lifecycle methods", () => {
    expect(isCoalescableDeltaNotification("item/agentMessage/delta")).toBe(true);
    expect(isCoalescableDeltaNotification("item/reasoning/textDelta")).toBe(true);
    expect(isCoalescableDeltaNotification("item/commandExecution/outputDelta")).toBe(true);
    expect(isCoalescableDeltaNotification("item/mcpToolCall/progress")).toBe(true);
    expect(isCoalescableDeltaNotification("item/started")).toBe(false);
    expect(isCoalescableDeltaNotification("item/completed")).toBe(false);
    expect(isCoalescableDeltaNotification("turn/completed")).toBe(false);
  });
});

describe("createAtomicNotificationBatcher", () => {
  it("coalesces burst delta events into a single debounced flush", () => {
    vi.useFakeTimers();
    const flushed: string[][] = [];
    const batcher = createAtomicNotificationBatcher<string>({
      debounceMs: 16,
      maxWaitMs: 50,
      onFlush: (batch) => flushed.push(batch),
    });

    for (let i = 0; i < 50; i++) {
      batcher.enqueueDelta(`tok-${i}`);
    }
    expect(flushed).toHaveLength(0);
    expect(batcher.pendingCount()).toBe(50);

    vi.advanceTimersByTime(16);
    expect(flushed).toHaveLength(1);
    expect(flushed[0]).toHaveLength(50);
    expect(batcher.pendingCount()).toBe(0);
  });

  it("enforces maxWaitMs ceiling during continuous streams without starvation", () => {
    vi.useFakeTimers();
    const flushed: string[][] = [];
    const batcher = createAtomicNotificationBatcher<string>({
      debounceMs: 20,
      maxWaitMs: 50,
      onFlush: (batch) => flushed.push(batch),
    });

    // Emit every 10ms (shorter than debounceMs=20ms); maxWaitMs=50ms must still flush
    for (let step = 0; step < 6; step++) {
      batcher.enqueueDelta(`chunk-${step}`);
      vi.advanceTimersByTime(10);
    }
    expect(flushed.length).toBeGreaterThanOrEqual(1);
    expect(flushed[0][0]).toBe("chunk-0");
  });

  it("drains pending deltas atomically in FIFO order before a boundary event", () => {
    vi.useFakeTimers();
    const timeline: string[] = [];
    const batcher = createAtomicNotificationBatcher<string>({
      debounceMs: 16,
      maxWaitMs: 50,
      onFlush: (batch) => timeline.push(`flush:${batch.join(",")}`),
    });

    batcher.enqueueDelta("d1");
    batcher.enqueueDelta("d2");
    batcher.drainWithBoundary((pending) => {
      timeline.push(`boundary:${pending.join(",")}|completed`);
    });

    vi.advanceTimersByTime(100);
    expect(timeline).toEqual(["boundary:d1,d2|completed"]);
    expect(batcher.pendingCount()).toBe(0);
  });

  it("discards queued deltas and cancels timers on clear()", () => {
    vi.useFakeTimers();
    const onFlush = vi.fn();
    const batcher = createAtomicNotificationBatcher<string>({
      debounceMs: 16,
      maxWaitMs: 50,
      onFlush,
    });

    batcher.enqueueDelta("stale-1");
    batcher.clear();
    vi.advanceTimersByTime(100);
    expect(onFlush).not.toHaveBeenCalled();
    expect(batcher.pendingCount()).toBe(0);
  });
});

describe("createMonotonicDebouncer", () => {
  it("coalesces burst schedules and rejects stale sequence numbers", () => {
    vi.useFakeTimers();
    const seenSeqs: number[] = [];
    const debouncer = createMonotonicDebouncer({
      delayMs: 50,
      onRun: (seq) => seenSeqs.push(seq),
    });

    debouncer.runNow();
    expect(seenSeqs).toEqual([1]);
    expect(debouncer.isCurrent(1)).toBe(true);

    debouncer.schedule();
    vi.advanceTimersByTime(20);
    debouncer.schedule();
    vi.advanceTimersByTime(20);
    debouncer.schedule();
    expect(seenSeqs).toEqual([1]);

    vi.advanceTimersByTime(50);
    expect(seenSeqs).toEqual([1, 2]);
    expect(debouncer.isCurrent(1)).toBe(false);
    expect(debouncer.isCurrent(2)).toBe(true);

    debouncer.cancel();
    expect(debouncer.isCurrent(2)).toBe(false);
  });
});

describe("areQueuedPromptsEqual", () => {
  it("detects identical vs modified queue snapshots", () => {
    const base: QueuedPrompt[] = [
      { id: "q1", displayText: "hello", input: [{ type: "text", text: "hello", text_elements: [] }], createdAtMs: 100 },
    ];
    const same: QueuedPrompt[] = [
      { id: "q1", displayText: "hello", input: [{ type: "text", text: "hello", text_elements: [] }], createdAtMs: 100 },
    ];
    const diff: QueuedPrompt[] = [
      { id: "q1", displayText: "edited", input: [{ type: "text", text: "edited", text_elements: [] }], createdAtMs: 100 },
    ];

    expect(areQueuedPromptsEqual(base, same)).toBe(true);
    expect(areQueuedPromptsEqual(base, diff)).toBe(false);
    expect(areQueuedPromptsEqual(base, [])).toBe(false);
  });
});
