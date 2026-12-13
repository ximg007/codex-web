import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import {
  CodexProvider,
  useCodexActions,
  useCodexActiveThread,
  useCodexRateLimits,
  useCodexRuntime,
  useCodexThreads,
} from "./CodexContext";
import { makeThread } from "@/test/fixtures";

const notificationHandlers = new Set<(method: string, params: Record<string, unknown>) => void>();

vi.mock("@/lib/codex-client", () => {
  class MockCodexClient {
    connectionState = "open" as const;
    connect = vi.fn().mockResolvedValue(undefined);
    disconnect = vi.fn();
    initialize = vi.fn().mockResolvedValue({ userAgent: "test" });
    readConfig = vi.fn().mockResolvedValue({ config: {} });
    listModels = vi.fn().mockResolvedValue({ data: [] });
    listSkills = vi.fn().mockResolvedValue({ data: [] });
    listMcpServerStatuses = vi.fn().mockResolvedValue({ data: [] });
    readRateLimits = vi.fn().mockResolvedValue({ rateLimits: null });
    listThreads = vi.fn().mockResolvedValue({ data: [] });
    listThreadSections = vi.fn().mockResolvedValue({ data: [] });
    verifyAliveOrReconnect = vi.fn().mockResolvedValue(true);
    onStatus = vi.fn(() => () => {});
    onInitialized = vi.fn(() => () => {});
    onNotification = vi.fn((cb: (method: string, params: Record<string, unknown>) => void) => {
      notificationHandlers.add(cb);
      return () => {
        notificationHandlers.delete(cb);
      };
    });
  }
  return { CodexClient: MockCodexClient };
});

describe("CodexContext slice isolation", () => {
  beforeEach(() => {
    notificationHandlers.clear();
    sessionStorage.clear();
  });

  it("does not re-render runtime/actions/activeThread consumers when recentThreads or rateLimits update", async () => {
    let runtimeRenders = 0;
    let actionsRenders = 0;
    let activeThreadRenders = 0;
    let threadsRenders = 0;
    let rateLimitsRenders = 0;
    let upsertRef: ReturnType<typeof useCodexActions>["upsertRecentThread"] | null = null;

    function RuntimeConsumer() {
      useCodexRuntime();
      runtimeRenders += 1;
      return null;
    }
    function ActionsConsumer() {
      const { upsertRecentThread } = useCodexActions();
      upsertRef = upsertRecentThread;
      actionsRenders += 1;
      return null;
    }
    function ActiveThreadConsumer() {
      useCodexActiveThread();
      activeThreadRenders += 1;
      return null;
    }
    function ThreadsConsumer() {
      useCodexThreads();
      threadsRenders += 1;
      return null;
    }
    function RateLimitsConsumer() {
      useCodexRateLimits();
      rateLimitsRenders += 1;
      return null;
    }

    render(
      <CodexProvider>
        <RuntimeConsumer />
        <ActionsConsumer />
        <ActiveThreadConsumer />
        <ThreadsConsumer />
        <RateLimitsConsumer />
      </CodexProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const runtimeBefore = runtimeRenders;
    const actionsBefore = actionsRenders;
    const activeBefore = activeThreadRenders;
    const threadsBefore = threadsRenders;
    const rateBefore = rateLimitsRenders;

    act(() => {
      upsertRef?.(makeThread({ id: "t-slice-1", name: "背景更新" }));
    });

    expect(threadsRenders).toBeGreaterThan(threadsBefore);
    expect(runtimeRenders).toBe(runtimeBefore);
    expect(actionsRenders).toBe(actionsBefore);
    expect(activeThreadRenders).toBe(activeBefore);
    expect(rateLimitsRenders).toBe(rateBefore);

    const threadsAfterUpsert = threadsRenders;
    act(() => {
      for (const handler of notificationHandlers) {
        handler("account/rateLimits/updated", {
          rateLimits: { primary: { usedPercent: 35, windowDurationMins: 60, resetsAt: null } },
        });
      }
    });

    expect(rateLimitsRenders).toBeGreaterThan(rateBefore);
    expect(runtimeRenders).toBe(runtimeBefore);
    expect(actionsRenders).toBe(actionsBefore);
    expect(activeThreadRenders).toBe(activeBefore);
    expect(threadsRenders).toBe(threadsAfterUpsert);
  });
});
