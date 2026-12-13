import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildTimelineSegments,
  classifyThreadItem,
  countProcessItems,
  DEFAULT_PROCESS_VISIBILITY,
  formatProcessBreakdown,
  getStoredProcessVisibility,
  nextProcessVisibilityMode,
  PROCESS_VISIBILITY_STORAGE_KEY,
  resolveProcessGroupDisplay,
  reuseStableTimelineSegments,
  saveProcessVisibility,
  type ProcessGroupTimelineSegment,
} from "./process-visibility";
import type { ThreadItem } from "./types";

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

function makeUserMessage(id: string, text: string): ThreadItem {
  return {
    type: "userMessage",
    id,
    clientId: null,
    content: [{ type: "text", text, text_elements: [] }],
  };
}

function makeAgentMessage(
  id: string,
  text: string,
  phase: "commentary" | "partial_answer" | "final_answer" | null = "final_answer",
): ThreadItem {
  return {
    type: "agentMessage",
    id,
    text,
    phase,
    moderation: null,
    memoryCitation: null,
    delivery: null,
    questions: null,
  };
}

function makeReasoning(
  id: string,
  summary: string[],
  timing?: { startedAtMs?: number; completedAtMs?: number },
): ThreadItem {
  return {
    type: "reasoning",
    id,
    summary,
    content: [],
    startedAtMs: timing?.startedAtMs ?? null,
    completedAtMs: timing?.completedAtMs ?? null,
  };
}

function makeCommand(
  id: string,
  command: string,
  overrides: Partial<Extract<ThreadItem, { type: "commandExecution" }>> = {},
): ThreadItem {
  return {
    type: "commandExecution",
    id,
    pluginId: null,
    scriptPath: null,
    command,
    cwd: "/workspace",
    processId: null,
    source: "agent",
    status: "completed",
    commandActions: [],
    aggregatedOutput: "",
    exitCode: 0,
    durationMs: 250,
    ...overrides,
  };
}

function makeFileChange(
  id: string,
  paths: string[],
  status: "completed" | "inProgress" | "failed" | "declined" = "completed",
): ThreadItem {
  return {
    type: "fileChange",
    id,
    status,
    changes: paths.map((path) => ({
      path,
      kind: { type: "update", move_path: null },
      diff: "+line",
    })),
  };
}

describe("process-visibility storage and mode cycling", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createMemoryStorage());
  });

  it("defaults to compact and persists valid modes", () => {
    expect(getStoredProcessVisibility()).toBe(DEFAULT_PROCESS_VISIBILITY);
    saveProcessVisibility("clean");
    expect(localStorage.getItem(PROCESS_VISIBILITY_STORAGE_KEY)).toBe("clean");
    expect(getStoredProcessVisibility()).toBe("clean");
  });

  it("falls back to default when stored value is invalid", () => {
    localStorage.setItem(PROCESS_VISIBILITY_STORAGE_KEY, "invalid-mode");
    expect(getStoredProcessVisibility()).toBe(DEFAULT_PROCESS_VISIBILITY);
  });

  it("cycles compact -> clean -> full -> compact", () => {
    expect(nextProcessVisibilityMode("compact")).toBe("clean");
    expect(nextProcessVisibilityMode("clean")).toBe("full");
    expect(nextProcessVisibilityMode("full")).toBe("compact");
  });
});

describe("classifyThreadItem", () => {
  it("keeps user messages, final answers, and legacy null-phase messages as signal", () => {
    expect(classifyThreadItem(makeUserMessage("u1", "hello"))).toEqual({
      kind: "signal",
      tier: "conversation",
    });
    expect(classifyThreadItem(makeAgentMessage("a1", "done", "final_answer"))).toEqual({
      kind: "signal",
      tier: "conversation",
    });
    expect(classifyThreadItem(makeAgentMessage("a2", "partial", "partial_answer"))).toEqual({
      kind: "signal",
      tier: "conversation",
    });
    expect(classifyThreadItem(makeAgentMessage("a3", "legacy reply", null))).toEqual({
      kind: "signal",
      tier: "conversation",
    });
  });

  it("separates keyProcess (commentary/plan/fileChange) from mechanical trace (reasoning/commands)", () => {
    expect(classifyThreadItem(makeAgentMessage("c1", "checking files", "commentary"))).toEqual({
      kind: "process",
      tier: "keyProcess",
      category: "commentary",
    });
    expect(classifyThreadItem(makeFileChange("fc1", ["src/a.ts"]))).toEqual({
      kind: "process",
      tier: "keyProcess",
      category: "fileChange",
    });
    expect(classifyThreadItem({ type: "plan", id: "p1", text: "1. Fix\n2. Test" })).toEqual({
      kind: "process",
      tier: "keyProcess",
      category: "plan",
    });
    expect(classifyThreadItem(makeReasoning("r1", ["Plan"]))).toEqual({
      kind: "process",
      tier: "trace",
      category: "reasoning",
    });
    expect(classifyThreadItem(makeCommand("cmd1", "npm test"))).toEqual({
      kind: "process",
      tier: "trace",
      category: "command",
    });
  });
});

describe("buildTimelineSegments and resolveProcessGroupDisplay", () => {
  it("keeps key conversation milestones and file changes visible in compact mode while folding reasoning and commands", () => {
    const items: ThreadItem[] = [
      makeUserMessage("u1", "Fix the bug"),
      makeReasoning("r1", ["**Inspecting** the reducer state"], {
        startedAtMs: 1000,
        completedAtMs: 2500,
      }),
      makeCommand("cmd1", "rg -n reducer src/", { completedAtMs: 3200 }),
      makeAgentMessage("c1", "发现根因在 reducer 状态同步，开始修复。", "commentary"),
      makeFileChange("fc1", ["src/a.ts", "src/b.ts"]),
      makeCommand("cmd2", "npm test", { completedAtMs: 6500 }),
      makeAgentMessage("a1", "Fixed the bug and all tests pass.", "final_answer"),
    ];

    const turnMap = {
      u1: "t1",
      r1: "t1",
      cmd1: "t1",
      c1: "t1",
      fc1: "t1",
      cmd2: "t1",
      a1: "t1",
    };

    const compactSegments = buildTimelineSegments(items, {
      mode: "compact",
      itemTurnIds: turnMap,
    });

    expect(compactSegments.map((seg) => seg.kind)).toEqual([
      "item",
      "processGroup",
      "item",
      "item",
      "processGroup",
      "item",
    ]);
    expect(countProcessItems(compactSegments)).toBe(3);

    const firstGroup = compactSegments[1] as ProcessGroupTimelineSegment;
    expect(firstGroup.summary.totalCount).toBe(2);
    expect(firstGroup.summary.counts.reasoning).toBe(1);
    expect(firstGroup.summary.counts.command).toBe(1);
    expect(firstGroup.summary.durationMs).toBe(2200);
    expect(firstGroup.summary.latestReasoningPreview).toBe("Inspecting the reducer state");
    expect(formatProcessBreakdown(firstGroup.summary)).toEqual(["思考 ×1", "命令 ×1"]);

    const commentarySeg = compactSegments[2];
    expect(commentarySeg.kind).toBe("item");
    if (commentarySeg.kind === "item") {
      expect(commentarySeg.tier).toBe("keyProcess");
      expect(commentarySeg.isCommentary).toBe(true);
    }

    const cleanSegments = buildTimelineSegments(items, {
      mode: "clean",
      itemTurnIds: turnMap,
    });
    expect(cleanSegments.map((seg) => seg.kind)).toEqual([
      "item",
      "processGroup",
      "item",
    ]);
    expect(countProcessItems(cleanSegments)).toBe(5);

    const fullSegments = buildTimelineSegments(items, {
      mode: "full",
      itemTurnIds: turnMap,
    });
    expect(fullSegments).toHaveLength(7);
    expect(countProcessItems(fullSegments)).toBe(0);
  });

  it("promotes the last commentary to signal if a completed turn has no final answer", () => {
    const items: ThreadItem[] = [
      makeUserMessage("u1", "Status?"),
      makeReasoning("r1", ["Checking status"]),
      makeAgentMessage("c1", "First note", "commentary"),
      makeAgentMessage("c2", "Only final commentary response", "commentary"),
    ];

    const segments = buildTimelineSegments(items, {
      mode: "clean",
      itemTurnIds: { u1: "t1", r1: "t1", c1: "t1", c2: "t1" },
      turnActive: false,
      activeTurnId: null,
    });

    expect(segments).toHaveLength(3);
    expect(segments[2].kind).toBe("item");
    if (segments[2].kind === "item") {
      expect(segments[2].itemKey).toBe("c2");
    }
  });

  it("enforces clean-mode safety invariants for errors, live execution, and search auto-reveal", () => {
    const cleanGroup = buildTimelineSegments([makeCommand("ok1", "echo ok")])[0] as ProcessGroupTimelineSegment;
    expect(resolveProcessGroupDisplay("clean", cleanGroup)).toEqual({
      display: "hidden",
      forcedReason: null,
    });

    const failedGroup = buildTimelineSegments([
      makeCommand("bad1", "npm test", { exitCode: 1 }),
    ])[0] as ProcessGroupTimelineSegment;
    expect(failedGroup.summary.failedCount).toBe(1);
    expect(failedGroup.summary.firstFailureLabel).toContain("npm test");
    expect(failedGroup.summary.firstFailureLabel).toContain("退出码 1");
    expect(resolveProcessGroupDisplay("clean", failedGroup)).toEqual({
      display: "collapsed",
      forcedReason: "error",
    });

    const liveGroup = buildTimelineSegments(
      [makeCommand("run1", "vitest run", { status: "inProgress", exitCode: null })],
      {
        streaming: {
          streamingMessages: {},
          streamingReasoning: {},
          streamingCommandOutput: { run1: "running..." },
          streamingPlans: {},
          streamingMcpProgress: {},
        },
      },
    )[0] as ProcessGroupTimelineSegment;
    expect(liveGroup.summary.isLive).toBe(true);
    expect(liveGroup.summary.activeLabel).toContain("vitest run");
    expect(resolveProcessGroupDisplay("clean", liveGroup)).toEqual({
      display: "collapsed",
      forcedReason: "live",
    });

    expect(
      resolveProcessGroupDisplay("clean", cleanGroup, { containsSearchHit: true }),
    ).toEqual({
      display: "expanded",
      forcedReason: "search",
    });
    expect(
      resolveProcessGroupDisplay("compact", cleanGroup, { manualExpanded: true }),
    ).toEqual({
      display: "expanded",
      forcedReason: null,
    });
  });

  it("preserves historical ProcessGroup segment object identity across streaming deltas", () => {
    const items = [
      makeUserMessage("u1", "第一轮"),
      makeReasoning("r1", ["完成第一轮思考"]),
      makeAgentMessage("a1", "第一轮回答"),
      makeUserMessage("u2", "第二轮"),
      makeAgentMessage("a2", ""),
    ];

    const first = buildTimelineSegments(items, {
      mode: "compact",
      itemTurnIds: { u1: "t1", r1: "t1", a1: "t1", u2: "t2", a2: "t2" },
      turnActive: true,
      activeTurnId: "t2",
      streaming: {
        streamingMessages: { a2: "正在输出" },
        streamingReasoning: {},
        streamingCommandOutput: {},
        streamingPlans: {},
        streamingMcpProgress: {},
      },
    });

    const secondRaw = buildTimelineSegments(items, {
      mode: "compact",
      itemTurnIds: { u1: "t1", r1: "t1", a1: "t1", u2: "t2", a2: "t2" },
      turnActive: true,
      activeTurnId: "t2",
      streaming: {
        streamingMessages: { a2: "正在输出更多内容..." },
        streamingReasoning: {},
        streamingCommandOutput: {},
        streamingPlans: {},
        streamingMcpProgress: {},
      },
    });

    const stabilized = reuseStableTimelineSegments(first, secondRaw);
    expect(stabilized).toBe(first);
    expect(stabilized[1]).toBe(first[1]);
  });
});
