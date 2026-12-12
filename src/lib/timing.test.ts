import { describe, it, expect } from "vitest";
import {
  extractActiveTasks,
  extractUuidV7TimestampMs,
  formatClockTime,
  formatElapsedDuration,
  formatFullDateTime,
  normalizeEpochSecondsToMs,
  resolveActiveTurnStartedAtMs,
  resolveItemDurationMs,
  resolveItemTimestampMs,
  resolveTurnDurationMs,
} from "./timing";
import {
  applyServerNotification,
  applyServerRequest,
  createInitialThreadState,
  hydrateThread,
  reconcileHydratedThread,
} from "./thread-reducer";
import type { Thread } from "./types";

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: "thread-timing",
    sessionId: "session-1",
    forkedFromId: null,
    parentThreadId: null,
    preview: "Test",
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: "full" as Thread["historyMode"],
    modelProvider: "openai",
    model: "gpt-5",
    reasoningEffort: "medium",
    createdAt: 1_765_500_000,
    updatedAt: 1_765_500_000,
    recencyAt: null,
    status: { type: "idle" },
    path: null,
    cwd: "/repo",
    cliVersion: "0.1.0",
    originator: null,
    source: "cli" as Thread["source"],
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: "Timing Thread",
    turns: [],
    ...overrides,
  };
}

describe("timing formatting helpers", () => {
  it("formats same-day, same-year, and cross-year clock times", () => {
    const now = new Date(2026, 11, 12, 14, 30, 0).getTime();
    const sameDay = new Date(2026, 11, 12, 9, 5, 7).getTime();
    const prevDay = new Date(2026, 11, 11, 21, 8, 9).getTime();
    const prevYear = new Date(2025, 0, 3, 7, 4, 5).getTime();

    expect(formatClockTime(sameDay, now)).toBe("09:05");
    expect(formatClockTime(sameDay, now, { withSeconds: true })).toBe("09:05:07");
    expect(formatClockTime(prevDay, now)).toBe("12-11 21:08");
    expect(formatClockTime(prevYear, now)).toBe("2025-01-03 07:04");
    expect(formatClockTime(null, now)).toBe("");
    expect(formatFullDateTime(sameDay)).toBe("2026-12-12 09:05:07");
  });

  it("formats elapsed durations for both live and completed states", () => {
    expect(formatElapsedDuration(450)).toBe("450ms");
    expect(formatElapsedDuration(450, { live: true })).toBe("0s");
    expect(formatElapsedDuration(4_200)).toBe("4.2s");
    expect(formatElapsedDuration(4_200, { live: true })).toBe("4s");
    expect(formatElapsedDuration(65_000, { live: true })).toBe("1m 05s");
    expect(formatElapsedDuration(3_665_000, { live: true })).toBe("1h 01m 05s");
    expect(formatElapsedDuration(-200, { live: true })).toBe("0s");
  });

  it("normalizes epoch seconds and milliseconds safely", () => {
    expect(normalizeEpochSecondsToMs(1_765_500_000)).toBe(1_765_500_000_000);
    expect(normalizeEpochSecondsToMs(1_765_500_000_123)).toBe(1_765_500_000_123);
    expect(normalizeEpochSecondsToMs(BigInt(1_765_500_000))).toBe(1_765_500_000_000);
    expect(normalizeEpochSecondsToMs(null)).toBeNull();
    expect(normalizeEpochSecondsToMs(0)).toBeNull();
  });

  it("extracts timestamp from valid UUIDv7 and ignores non-v7 IDs", () => {
    const ts = Date.UTC(2026, 11, 12, 10, 0, 0);
    const hex = ts.toString(16).padStart(12, "0");
    const uuidV7 = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7abc-8def-0123456789ab`;
    expect(extractUuidV7TimestampMs(uuidV7)).toBe(ts);
    expect(extractUuidV7TimestampMs("turn-1")).toBeNull();
    expect(extractUuidV7TimestampMs("550e8400-e29b-41d4-a716-446655440000")).toBeNull();
  });
});

describe("thread-reducer timing & concurrent task isolation", () => {
  it("tracks turn timing, multiple concurrent tasks, and plan steps without conflict", () => {
    let state = hydrateThread(createInitialThreadState(), 0, {
      thread: makeThread(),
    });

    state = applyServerNotification(
      state,
      "turn/started",
      { threadId: "thread-timing", turn: { id: "turn-1", status: "inProgress" } },
      10_000,
    );
    expect(state.turnTimings["turn-1"]?.startedAtMs).toBe(10_000);
    expect(resolveActiveTurnStartedAtMs(state)).toBe(10_000);

    // Start reasoning at t=11_000
    state = applyServerNotification(
      state,
      "item/started",
      {
        threadId: "thread-timing",
        turnId: "turn-1",
        startedAtMs: 11_000,
        item: { type: "reasoning", id: "r-1", summary: ["分析架构"], content: [] },
      },
      11_000,
    );

    // Start two concurrent commands at different timestamps
    state = applyServerNotification(
      state,
      "item/started",
      {
        threadId: "thread-timing",
        turnId: "turn-1",
        startedAtMs: 12_000,
        item: {
          type: "commandExecution",
          id: "cmd-1",
          pluginId: null,
          scriptPath: null,
          command: "npm test",
          cwd: "/repo",
          processId: null,
          source: "agent",
          status: "inProgress",
          commandActions: [],
          aggregatedOutput: null,
          exitCode: null,
          durationMs: null,
        },
      },
      12_000,
    );
    state = applyServerNotification(
      state,
      "item/started",
      {
        threadId: "thread-timing",
        turnId: "turn-1",
        startedAtMs: 15_000,
        item: {
          type: "commandExecution",
          id: "cmd-2",
          pluginId: null,
          scriptPath: null,
          command: "npm run build",
          cwd: "/repo",
          processId: null,
          source: "agent",
          status: "inProgress",
          commandActions: [],
          aggregatedOutput: null,
          exitCode: null,
          durationMs: null,
        },
      },
      15_000,
    );

    // Start an MCP tool call concurrently at t=16_000
    state = applyServerNotification(
      state,
      "item/started",
      {
        threadId: "thread-timing",
        turnId: "turn-1",
        startedAtMs: 16_000,
        item: {
          type: "mcpToolCall",
          id: "mcp-1",
          server: "github",
          environmentId: null,
          tool: "search_code",
          status: "inProgress",
          arguments: {},
          appContext: null,
          mcpAppUi: null,
          pluginId: null,
          readOnlyHint: true,
          result: null,
          error: null,
          durationMs: null,
        },
      },
      16_000,
    );

    // Two plan steps in progress at different times
    state = applyServerNotification(
      state,
      "turn/plan/updated",
      {
        threadId: "thread-timing",
        explanation: "Parallel work",
        plan: [
          { step: "Step A", status: "inProgress" },
          { step: "Step B", status: "pending" },
        ],
      },
      13_000,
    );
    state = applyServerNotification(
      state,
      "turn/plan/updated",
      {
        threadId: "thread-timing",
        explanation: "Parallel work",
        plan: [
          { step: "Step A", status: "inProgress" },
          { step: "Step B", status: "inProgress" },
        ],
      },
      17_000,
    );

    // Add a pending approval request at t=18_000
    state = applyServerRequest(
      state,
      "item/commandExecution/requestApproval",
      99,
      { threadId: "thread-timing", command: "rm -i tmp", startedAtMs: 18_000 },
      18_000,
    );

    const tasks = extractActiveTasks(state);
    const byKey = Object.fromEntries(tasks.map((task) => [task.key, task]));
    expect(byKey["thinking:r-1"]?.startedAtMs).toBe(11_000);
    expect(byKey["command:cmd-1"]?.startedAtMs).toBe(12_000);
    expect(byKey["command:cmd-2"]?.startedAtMs).toBe(15_000);
    expect(byKey["mcp:mcp-1"]?.startedAtMs).toBe(16_000);
    expect(byKey["planStep:0:Step A"]?.startedAtMs).toBe(13_000);
    expect(byKey["planStep:1:Step B"]?.startedAtMs).toBe(17_000);
    expect(byKey["approval:99"]?.startedAtMs).toBe(18_000);

    // Reconciling a snapshot that omits startedAtMs preserves local start timestamps
    state = reconcileHydratedThread(
      state,
      makeThread({
        turns: [
          {
            id: "turn-1",
            clientTurnId: null,
            rootTurnId: null,
            itemsView: "full",
            status: "inProgress",
            error: null,
            startedAt: null,
            completedAt: null,
            durationMs: null,
            items: [
              {
                type: "commandExecution",
                id: "cmd-1",
                pluginId: null,
                scriptPath: null,
                command: "npm test",
                cwd: "/repo",
                processId: null,
                source: "agent",
                status: "inProgress",
                commandActions: [],
                aggregatedOutput: null,
                exitCode: null,
                durationMs: null,
              },
            ],
          },
        ],
      }),
    );
    expect(state.items.find((entry) => entry.id === "cmd-1")?.startedAtMs).toBe(12_000);
    expect(state.turnTimings["turn-1"]?.startedAtMs).toBe(10_000);

    // Complete turn and verify total turn duration
    state = applyServerNotification(
      state,
      "turn/completed",
      { threadId: "thread-timing", turn: { id: "turn-1", status: "completed" } },
      24_500,
    );
    expect(resolveTurnDurationMs(state.turnTimings["turn-1"])).toBe(14_500);
    expect(
      resolveItemTimestampMs(
        { type: "userMessage", id: "u-1", clientId: null, content: [] },
        state.turnTimings["turn-1"],
      ),
    ).toBe(10_000);
    expect(
      resolveItemDurationMs({
        type: "reasoning",
        id: "r-done",
        summary: ["done"],
        content: [],
        startedAtMs: 11_000,
        completedAtMs: 14_200,
      }),
    ).toBe(3_200);

    // Starting a new turn must ignore stale inProgress items left over from the completed turn
    state = applyServerNotification(
      state,
      "turn/started",
      { threadId: "thread-timing", turn: { id: "turn-2", status: "inProgress" } },
      30_000,
    );
    const nextTurnTasks = extractActiveTasks(state);
    expect(nextTurnTasks.some((task) => task.key === "command:cmd-1")).toBe(false);
    expect(nextTurnTasks.some((task) => task.key === "command:cmd-2")).toBe(false);
  });
});
