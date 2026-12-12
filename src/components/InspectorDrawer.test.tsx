import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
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

  it("renders pinned goal progress, loads conversation summary, and fetches gitDiffToRemote", async () => {
    const onFetchSummary = vi.fn().mockResolvedValue({
      conversationId: "t-2",
      path: "/tmp/rollout.jsonl",
      preview: "Investigate bundle size",
      timestamp: null,
      updatedAt: null,
      modelProvider: "openai",
      cwd: "/repo/codex-web",
      cliVersion: "0.177.1",
      source: "cli",
      gitInfo: { sha: "abc", branch: "main", originUrl: null },
    });
    const onFetchRemoteDiff = vi.fn().mockResolvedValue({
      sha: "abcdef1234567890",
      diff: "--- a/a.ts\n+++ b/a.ts\n+export const ok = true;",
    });
    const state = {
      ...createInitialThreadState(),
      threadId: "t-2",
      cwd: "/repo/codex-web",
      goal: {
        threadId: "t-2",
        objective: "Ship P3 optimizations",
        status: "active" as const,
        tokenBudget: 100_000,
        tokensUsed: 25_000,
        timeUsedSeconds: 12,
        createdAt: 1,
        updatedAt: 2,
      },
    };

    const { rerender } = render(
      <InspectorDrawer
        open={true}
        activeTab="context"
        onTabChange={vi.fn()}
        onClose={vi.fn()}
        state={state}
        cwd="/repo/codex-web"
        model="gpt-5.3-codex"
        effort="high"
        approvalPolicy="on-request"
        sandboxMode="workspace-write"
        onCompact={vi.fn()}
        compacting={false}
        onFetchSummary={onFetchSummary}
        onFetchRemoteDiff={onFetchRemoteDiff}
      />,
    );

    expect(screen.getAllByText("Ship P3 optimizations").length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole("button", { name: /Load/i })[0]);
    await waitFor(() => expect(onFetchSummary).toHaveBeenCalledWith("t-2"));
    expect((await screen.findAllByText("0.177.1")).length).toBeGreaterThan(0);

    rerender(
      <InspectorDrawer
        open={true}
        activeTab="diff"
        onTabChange={vi.fn()}
        onClose={vi.fn()}
        state={state}
        cwd="/repo/codex-web"
        model="gpt-5.3-codex"
        effort="high"
        approvalPolicy="on-request"
        sandboxMode="workspace-write"
        onCompact={vi.fn()}
        compacting={false}
        onFetchSummary={onFetchSummary}
        onFetchRemoteDiff={onFetchRemoteDiff}
      />,
    );

    fireEvent.click(screen.getAllByRole("button", { name: /Compare to remote/i })[0]);
    await waitFor(() => expect(onFetchRemoteDiff).toHaveBeenCalledWith("/repo/codex-web"));
    expect((await screen.findAllByText(/Base SHA: abcdef123456/)).length).toBeGreaterThan(0);
  });
});
