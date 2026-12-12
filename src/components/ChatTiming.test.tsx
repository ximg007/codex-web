import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { ActiveWorkStrip, LiveElapsed, TimePointBadge } from "./ChatTiming";
import {
  CommandItem,
  MessageItem,
  ReasoningItem,
  TurnPlanStrip,
} from "./ChatItems";
import {
  applyServerNotification,
  createInitialThreadState,
  hydrateThread,
} from "@/lib/thread-reducer";
import type { Thread } from "@/lib/types";

function makeThread(): Thread {
  return {
    id: "thread-ui-timing",
    sessionId: "sess-1",
    forkedFromId: null,
    parentThreadId: null,
    preview: "Timing UI",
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
    name: "Timing UI",
    turns: [],
  };
}

describe("ChatTiming components", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 12, 10, 30, 20));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders TimePointBadge with local clock time and full datetime title", () => {
    const ts = new Date(2026, 11, 12, 10, 28, 45).getTime();
    render(<TimePointBadge timestampMs={ts} withSeconds />);
    const el = screen.getByText("10:28:45");
    expect(el.tagName).toBe("TIME");
    expect(el.getAttribute("title")).toBe("2026-12-12 10:28:45");
  });

  it("ticks multiple concurrent LiveElapsed timers independently without conflict", () => {
    const now = Date.now();
    render(
      <div>
        <div data-testid="t1">
          <LiveElapsed startedAtMs={now - 5_000} />
        </div>
        <div data-testid="t2">
          <LiveElapsed startedAtMs={now - 12_000} />
        </div>
      </div>,
    );

    expect(screen.getByTestId("t1").textContent).toBe("5s");
    expect(screen.getByTestId("t2").textContent).toBe("12s");

    act(() => {
      vi.advanceTimersByTime(3_000);
    });

    expect(screen.getByTestId("t1").textContent).toBe("8s");
    expect(screen.getByTestId("t2").textContent).toBe("15s");
  });

  it("shows live thinking duration on ReasoningItem and final duration after completion", () => {
    const startedAtMs = Date.now() - 4_000;
    const { rerender } = render(
      <ReasoningItem
        summary={["梳理实现方案"]}
        streaming={true}
        startedAtMs={startedAtMs}
      />,
    );

    expect(screen.getByText("思考中...")).toBeDefined();
    expect(screen.getByText("4s")).toBeDefined();

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.getByText("6s")).toBeDefined();

    rerender(
      <ReasoningItem
        summary={["梳理实现方案"]}
        streaming={false}
        startedAtMs={startedAtMs}
        completedAtMs={startedAtMs + 6_400}
      />,
    );
    expect(screen.getByText("推理过程")).toBeDefined();
    expect(screen.getByText("6.4s")).toBeDefined();
  });

  it("renders timestamps on MessageItem, live elapsed on CommandItem and TurnPlanStrip", () => {
    const now = Date.now();
    render(
      <div>
        <MessageItem
          role="user"
          text="请帮我检查"
          timestampMs={new Date(2026, 11, 12, 10, 29, 0).getTime()}
        />
        <MessageItem
          role="assistant"
          text="已完成检查"
          timestampMs={new Date(2026, 11, 12, 10, 30, 0).getTime()}
          durationMs={8_500}
        />
        <CommandItem
          item={{
            type: "commandExecution",
            id: "cmd-live",
            pluginId: null,
            scriptPath: null,
            command: "vitest run",
            cwd: "/repo",
            processId: null,
            source: "agent",
            status: "inProgress",
            commandActions: [],
            aggregatedOutput: null,
            exitCode: null,
            durationMs: null,
            startedAtMs: now - 7_000,
          }}
        />
        <TurnPlanStrip
          explanation="多步执行"
          plan={[
            { step: "第一步", status: "completed" },
            { step: "第二步", status: "inProgress" },
          ]}
          stepTimings={{
            第一步: { startedAtMs: now - 15_000, completedAtMs: now - 11_000 },
            第二步: { startedAtMs: now - 9_000, completedAtMs: null },
          }}
        />
      </div>,
    );

    expect(screen.getByText("10:29")).toBeDefined();
    expect(screen.getByText("10:30")).toBeDefined();
    expect(screen.getByText("耗时 8.5s")).toBeDefined();
    expect(screen.getByText("7s")).toBeDefined();
    expect(screen.getByText("4.0s")).toBeDefined();
    expect(screen.getByText("9s")).toBeDefined();
  });

  it("renders ActiveWorkStrip for multiple concurrent tasks and hides on completion", () => {
    const now = Date.now();
    let state = hydrateThread(createInitialThreadState(), 0, {
      thread: makeThread(),
    });
    state = applyServerNotification(
      state,
      "turn/started",
      { threadId: "thread-ui-timing", turn: { id: "turn-live", status: "inProgress" } },
      now - 10_000,
    );
    state = applyServerNotification(
      state,
      "item/started",
      {
        threadId: "thread-ui-timing",
        turnId: "turn-live",
        startedAtMs: now - 6_000,
        item: { type: "reasoning", id: "r-live", summary: ["排查并发计时"], content: [] },
      },
      now - 6_000,
    );
    state = applyServerNotification(
      state,
      "item/started",
      {
        threadId: "thread-ui-timing",
        turnId: "turn-live",
        startedAtMs: now - 3_000,
        item: {
          type: "commandExecution",
          id: "cmd-a",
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
      now - 3_000,
    );

    const { rerender, container } = render(<ActiveWorkStrip state={state} />);
    expect(screen.getByText("正在并行处理 2 项任务")).toBeDefined();
    expect(screen.getByText("总耗时 10s")).toBeDefined();
    expect(screen.getByText("6s")).toBeDefined();
    expect(screen.getByText("3s")).toBeDefined();

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.getByText("总耗时 12s")).toBeDefined();
    expect(screen.getByText("8s")).toBeDefined();
    expect(screen.getByText("5s")).toBeDefined();

    const completedState = applyServerNotification(
      state,
      "turn/completed",
      { threadId: "thread-ui-timing", turn: { id: "turn-live", status: "completed" } },
      Date.now(),
    );
    rerender(<ActiveWorkStrip state={completedState} />);
    expect(container.querySelector('[data-testid="active-work-strip"]')).toBeNull();
  });
});
