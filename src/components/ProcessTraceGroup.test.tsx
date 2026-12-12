import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ProcessVisibilityControl } from "./ProcessVisibilityControl";
import { CommentaryMilestone, ProcessTraceGroup } from "./ProcessTraceGroup";
import { ReasoningItem } from "./ChatItems";
import {
  buildTimelineSegments,
  type ProcessGroupTimelineSegment,
} from "@/lib/process-visibility";
import type { ThreadItem } from "@/lib/types";

function makeGroup(items: ThreadItem[]): ProcessGroupTimelineSegment {
  const segments = buildTimelineSegments(items);
  const group = segments.find(
    (segment): segment is ProcessGroupTimelineSegment => segment.kind === "processGroup",
  );
  if (!group) throw new Error("Expected processGroup segment");
  return group;
}

const SAMPLE_REASONING: ThreadItem = {
  type: "reasoning",
  id: "r1",
  summary: ["Analyze timeline layout"],
  content: [],
  startedAtMs: 1000,
  completedAtMs: 4200,
};

const SAMPLE_OK_CMD: ThreadItem = {
  type: "commandExecution",
  id: "cmd1",
  pluginId: null,
  scriptPath: null,
  command: "npm test",
  cwd: "/workspace",
  processId: null,
  source: "agent",
  status: "completed",
  commandActions: [],
  aggregatedOutput: "ok",
  exitCode: 0,
  durationMs: 1200,
  startedAtMs: 4200,
  completedAtMs: 5400,
};

const SAMPLE_FAILED_CMD: ThreadItem = {
  ...SAMPLE_OK_CMD,
  id: "cmd2",
  status: "failed",
  exitCode: 1,
};

const SAMPLE_LIVE_CMD: ThreadItem = {
  ...SAMPLE_OK_CMD,
  id: "cmd3",
  status: "inProgress",
  exitCode: null,
};

describe("ProcessVisibilityControl", () => {
  it("renders all three modes with aria-pressed and triggers onChange", () => {
    const onChange = vi.fn();
    render(
      <ProcessVisibilityControl mode="compact" processCount={12} onChange={onChange} />,
    );

    const hideBtn = screen.getByRole("button", { name: /^精简/ });
    const compactBtn = screen.getByRole("button", { name: /^折叠/ });
    const fullBtn = screen.getByRole("button", { name: /^完整/ });

    expect(hideBtn.getAttribute("aria-pressed")).toBe("false");
    expect(compactBtn.getAttribute("aria-pressed")).toBe("true");
    expect(fullBtn.getAttribute("aria-pressed")).toBe("false");
    expect(compactBtn.textContent).toContain("12");

    fireEvent.click(hideBtn);
    expect(onChange).toHaveBeenCalledWith("clean");

    fireEvent.click(fullBtn);
    expect(onChange).toHaveBeenCalledWith("full");

    const mobileCycleBtn = screen.getByRole("button", {
      name: /切换过程展示模式，当前：折叠过程/,
    });
    fireEvent.click(mobileCycleBtn);
    expect(onChange).toHaveBeenCalledWith("clean");
  });
});

describe("ProcessTraceGroup", () => {
  it("hides completed error-free traces completely in clean mode", () => {
    const group = makeGroup([SAMPLE_REASONING, SAMPLE_OK_CMD]);
    const { container } = render(
      <ProcessTraceGroup
        group={group}
        mode="clean"
        onToggleExpand={vi.fn()}
        renderEntry={(entry) => <div>{entry.itemKey}</div>}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders collapsed summary capsule in compact mode and expands locally on click", () => {
    const group = makeGroup([SAMPLE_REASONING, SAMPLE_OK_CMD]);
    const onToggle = vi.fn();
    const { rerender } = render(
      <ProcessTraceGroup
        group={group}
        mode="compact"
        manualExpanded={false}
        onToggleExpand={onToggle}
        renderEntry={(entry) => <div data-testid={`entry-${entry.itemKey}`}>{entry.itemKey}</div>}
      />,
    );

    const trigger = screen.getByRole("button");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.textContent).toContain("思考与操作 · 2 步");
    expect(trigger.textContent).toContain("Analyze timeline layout");
    expect(screen.queryByTestId("entry-r1")).toBeNull();

    fireEvent.click(trigger);
    expect(onToggle).toHaveBeenCalledWith(group.id, true);

    rerender(
      <ProcessTraceGroup
        group={group}
        mode="compact"
        manualExpanded={true}
        onToggleExpand={onToggle}
        renderEntry={(entry) => <div data-testid={`entry-${entry.itemKey}`}>{entry.itemKey}</div>}
      />,
    );

    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("entry-r1")).toBeTruthy();
    expect(screen.getByTestId("entry-cmd1")).toBeTruthy();
  });

  it("keeps failed traces visible with error badge even in clean mode", () => {
    const group = makeGroup([SAMPLE_REASONING, SAMPLE_FAILED_CMD]);
    render(
      <ProcessTraceGroup
        group={group}
        mode="clean"
        onToggleExpand={vi.fn()}
        renderEntry={(entry) => <div>{entry.itemKey}</div>}
      />,
    );

    const trigger = screen.getByRole("button");
    expect(trigger.textContent).toContain("1 处失败");
    expect(trigger.textContent).toContain("1 失败");
    expect(trigger.textContent).toContain("命令失败：npm test（退出码 1）");
  });

  it("keeps live running traces visible as a status ticker in clean mode", () => {
    const group = makeGroup([SAMPLE_LIVE_CMD]);
    render(
      <ProcessTraceGroup
        group={group}
        mode="clean"
        onToggleExpand={vi.fn()}
        renderEntry={(entry) => <div>{entry.itemKey}</div>}
      />,
    );

    const trigger = screen.getByRole("button");
    expect(trigger.textContent).toContain("执行命令：npm test");
  });

  it("auto-expands hidden traces when a search match lands inside", () => {
    const group = makeGroup([SAMPLE_REASONING, SAMPLE_OK_CMD]);
    render(
      <ProcessTraceGroup
        group={group}
        mode="clean"
        containsSearchHit={true}
        onToggleExpand={vi.fn()}
        renderEntry={(entry) => <div data-testid={`entry-${entry.itemKey}`}>{entry.itemKey}</div>}
      />,
    );

    const trigger = screen.getByRole("button");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.textContent).toContain("搜索命中");
    expect(screen.getByTestId("entry-cmd1")).toBeTruthy();
  });

  it("renders DeepSeek-style reasoning headline for pure thinking traces and compresses high-noise turns", () => {
    const pureReasoningGroup = makeGroup([SAMPLE_REASONING]);
    const { unmount } = render(
      <ProcessTraceGroup
        group={pureReasoningGroup}
        mode="compact"
        onToggleExpand={vi.fn()}
        renderEntry={(entry) => <div>{entry.itemKey}</div>}
      />,
    );
    const btn = screen.getByRole("button");
    expect(btn.textContent).toContain("思考过程");
    expect(btn.textContent).toContain("3.2s");
    unmount();

    const noisyTurn: ThreadItem[] = [
      {
        type: "userMessage",
        id: "u1",
        clientId: null,
        content: [{ type: "text", text: "Fix bug", text_elements: [] }],
      },
      ...Array.from({ length: 4 }, (_, idx) => ({
        ...SAMPLE_REASONING,
        id: `r-${idx}`,
      })),
      ...Array.from({ length: 5 }, (_, idx) => ({
        type: "agentMessage" as const,
        id: `c-${idx}`,
        text: `Checking step ${idx}`,
        phase: "commentary" as const,
        moderation: null,
        memoryCitation: null,
        delivery: null,
        questions: null,
      })),
      ...Array.from({ length: 8 }, (_, idx) => ({
        ...SAMPLE_OK_CMD,
        id: `cmd-${idx}`,
      })),
      {
        type: "agentMessage",
        id: "a1",
        text: "Done.",
        phase: "final_answer",
        moderation: null,
        memoryCitation: null,
        delivery: null,
        questions: null,
      },
    ];
    const segments = buildTimelineSegments(noisyTurn, { mode: "compact" });
    expect(noisyTurn).toHaveLength(19);
    expect(segments).toHaveLength(9);
    expect(segments[1].kind).toBe("processGroup");
    if (segments[1].kind === "processGroup") {
      expect(segments[1].summary.totalCount).toBe(4);
    }

    const cleanSegments = buildTimelineSegments(noisyTurn, { mode: "clean" });
    expect(cleanSegments).toHaveLength(3);
    if (cleanSegments[1].kind === "processGroup") {
      expect(cleanSegments[1].summary.totalCount).toBe(17);
    }
  });

  it("renders CommentaryMilestone as a lightweight progress row and opens ReasoningItem immediately when defaultExpanded is set", () => {
    render(
      <>
        <CommentaryMilestone text="已定位根因并开始修复" />
        <ReasoningItem summary={["Direct expanded thought"]} defaultExpanded={true} />
      </>,
    );
    expect(screen.getByText("阶段进展")).toBeTruthy();
    expect(screen.getByText("已定位根因并开始修复")).toBeTruthy();
    expect(screen.getByText("Direct expanded thought")).toBeTruthy();
  });
});
