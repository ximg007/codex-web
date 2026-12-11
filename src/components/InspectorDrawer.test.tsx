import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { InspectorDrawer } from "./InspectorDrawer";
import { createInitialThreadState } from "@/lib/thread-reducer";

describe("InspectorDrawer", () => {
  it("renders token telemetry, switches to Diff and Activity tabs, and triggers compact", () => {
    const onTabChange = vi.fn();
    const onCompact = vi.fn();
    const state = {
      ...createInitialThreadState(),
      threadId: "t-1",
      cwd: "/repo/codex-web",
      turnDiff: "--- a/a.ts\n+++ b/a.ts\n+const x = 1;",
      tokenUsage: {
        modelContextWindow: 200_000,
        last: {
          totalTokens: 50_000,
          inputTokens: 40_000,
          cachedInputTokens: 12_000,
          cacheWriteInputTokens: 0,
          outputTokens: 10_000,
          reasoningOutputTokens: 2_000,
        },
        total: {
          totalTokens: 50_000,
          inputTokens: 40_000,
          cachedInputTokens: 12_000,
          cacheWriteInputTokens: 0,
          outputTokens: 10_000,
          reasoningOutputTokens: 2_000,
        },
      },
      items: [
        {
          type: "commandExecution" as const,
          id: "cmd-1",
          pluginId: null,
          scriptPath: null,
          command: "npm test",
          cwd: "/repo/codex-web",
          processId: null,
          source: "agent" as const,
          status: "completed" as const,
          commandActions: [],
          aggregatedOutput: "ok",
          exitCode: 0,
          durationMs: 250,
        },
      ],
    };

    const { rerender } = render(
      <InspectorDrawer
        open={true}
        activeTab="context"
        onTabChange={onTabChange}
        onClose={vi.fn()}
        state={state}
        cwd="/repo/codex-web"
        model="gpt-5.3-codex"
        effort="high"
        approvalPolicy="on-request"
        sandboxMode="workspace-write"
        onCompact={onCompact}
        compacting={false}
      />,
    );

    expect(screen.getAllByText(/25%/).length).toBeGreaterThan(0);
    const compactButtons = screen.getAllByRole("button", { name: /Compact/i });
    fireEvent.click(compactButtons[0]);
    expect(onCompact).toHaveBeenCalledTimes(1);

    const activityButtons = screen.getAllByRole("button", { name: /Activity/i });
    fireEvent.click(activityButtons[0]);
    expect(onTabChange).toHaveBeenCalledWith("activity");

    rerender(
      <InspectorDrawer
        open={true}
        activeTab="activity"
        onTabChange={onTabChange}
        onClose={vi.fn()}
        state={state}
        cwd="/repo/codex-web"
        model="gpt-5.3-codex"
        effort="high"
        approvalPolicy="on-request"
        sandboxMode="workspace-write"
        onCompact={onCompact}
        compacting={false}
      />,
    );

    expect(screen.getAllByText("npm test").length).toBeGreaterThan(0);
  });
});
