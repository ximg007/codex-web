import { describe, it, expect } from "vitest";
import {
  appendOptimisticUserMessage,
  applyServerNotification,
  applyServerRequest,
  beginThreadLoad,
  createInitialThreadState,
  dequeueSubmission,
  enqueueSubmission,
  hydrateThread,
  popNextQueuedSubmission,
  prependQueuedSubmission,
  prependEarlierTurns,
  reconcileHydratedThread,
  dismissPrediction,
  dismissContextOverflow,
  appendBoundedOutput,
  isContextOverflowError,
  MAX_STREAMING_COMMAND_OUTPUT_CHARS,
  removeOptimisticUserMessage,
  resolveServerRequest,
  setThreadGoalState,
  updateQueuedSubmission,
} from "./thread-reducer";
import type { Thread } from "./types";

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: "thread-1",
    sessionId: "sess-1",
    forkedFromId: null,
    parentThreadId: null,
    preview: "hello",
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: "full" as Thread["historyMode"],
    modelProvider: "openai",
    model: "gpt-5",
    reasoningEffort: "medium",
    createdAt: 1700000000,
    updatedAt: 1700000001,
    recencyAt: 1700000001,
    status: { type: "idle" },
    path: null,
    cwd: "/workspace",
    cliVersion: "0.177.1",
    originator: "codex-web",
    source: "appServer" as Thread["source"],
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: "Initial Thread",
    turns: [],
    ...overrides,
  };
}

describe("thread-reducer", () => {
  it("enforces generation fencing so stale thread loads cannot overwrite newer intent", () => {
    const firstLoad = beginThreadLoad(createInitialThreadState());
    const secondLoad = beginThreadLoad(firstLoad);

    const afterStale = hydrateThread(secondLoad, firstLoad.generation, {
      thread: makeThread({ id: "stale-thread" }),
    });
    expect(afterStale.threadId).toBeNull();
    expect(afterStale.generation).toBe(secondLoad.generation);

    const afterFresh = hydrateThread(afterStale, secondLoad.generation, {
      thread: makeThread({ id: "fresh-thread", name: "Fresh" }),
      model: "gpt-5.4",
      reasoningEffort: "high",
      serviceTier: "priority",
    });
    expect(afterFresh.threadId).toBe("fresh-thread");
    expect(afterFresh.model).toBe("gpt-5.4");
    expect(afterFresh.reasoningEffort).toBe("high");
    expect(afterFresh.serviceTier).toBe("priority");
  });

  it("reconciles optimistic user message when server echoes userMessage with same clientId", () => {
    let state = hydrateThread(beginThreadLoad(createInitialThreadState()), 1, {
      thread: makeThread(),
    });
    state = appendOptimisticUserMessage(state, "client-msg-1", "Fix the bug");
    expect(state.items).toHaveLength(1);

    state = applyServerNotification(state, "item/started", {
      threadId: "thread-1",
      turnId: "turn-1",
      startedAtMs: 1000,
      item: {
        type: "userMessage",
        id: "server-msg-1",
        clientId: "client-msg-1",
        content: [{ type: "text", text: "Fix the bug", text_elements: [] }],
      },
    });
    expect(state.items).toHaveLength(1);
    expect(state.items[0].id).toBe("server-msg-1");
  });

  it("streams reasoning, command output, agent messages, plan, diff, and token usage cleanly", () => {
    let state = hydrateThread(beginThreadLoad(createInitialThreadState()), 1, {
      thread: makeThread(),
    });

    state = applyServerNotification(state, "turn/started", {
      threadId: "thread-1",
      turn: { id: "turn-9", items: [], status: "inProgress" },
    });
    expect(state.turnActive).toBe(true);
    expect(state.activeTurnId).toBe("turn-9");

    state = applyServerNotification(
      state,
      "item/started",
      {
        threadId: "thread-1",
        turnId: "turn-9",
        startedAtMs: 2000,
        item: { type: "reasoning", id: "r-1", summary: [], content: [] },
      },
      2000,
    );
    state = applyServerNotification(state, "item/reasoning/summaryTextDelta", {
      threadId: "thread-1",
      turnId: "turn-9",
      itemId: "r-1",
      delta: "Checking protocol ",
      summaryIndex: 0,
    });
    state = applyServerNotification(state, "item/reasoning/summaryTextDelta", {
      threadId: "thread-1",
      turnId: "turn-9",
      itemId: "r-1",
      delta: "schema",
      summaryIndex: 0,
    });
    state = applyServerNotification(state, "item/reasoning/textDelta", {
      threadId: "thread-1",
      turnId: "turn-9",
      itemId: "r-1",
      delta: "Deep trace...",
      contentIndex: 0,
    });
    expect(state.streamingReasoning["r-1"].summary).toEqual(["Checking protocol schema"]);
    expect(state.streamingReasoning["r-1"].content).toEqual(["Deep trace..."]);

    state = applyServerNotification(state, "item/started", {
      threadId: "thread-1",
      turnId: "turn-9",
      startedAtMs: 2100,
      item: {
        type: "commandExecution",
        id: "cmd-1",
        pluginId: null,
        scriptPath: null,
        command: "npm test",
        cwd: "/workspace",
        processId: null,
        source: "agent",
        status: "inProgress",
        commandActions: [],
        aggregatedOutput: null,
        exitCode: null,
        durationMs: null,
      },
    });
    state = applyServerNotification(state, "item/commandExecution/outputDelta", {
      threadId: "thread-1",
      turnId: "turn-9",
      itemId: "cmd-1",
      delta: "PASS 48 tests\n",
    });
    expect(state.streamingCommandOutput["cmd-1"]).toBe("PASS 48 tests\n");

    state = applyServerNotification(state, "turn/plan/updated", {
      threadId: "thread-1",
      turnId: "turn-9",
      explanation: "Upgrade in 3 phases",
      plan: [{ step: "Fix protocol", status: "completed" }],
    });
    expect(state.turnPlan?.plan).toHaveLength(1);

    state = applyServerNotification(state, "turn/diff/updated", {
      threadId: "thread-1",
      turnId: "turn-9",
      diff: "diff --git a/a.ts b/a.ts\n+const ok = true;",
    });
    expect(state.turnDiff).toContain("+const ok = true;");

    state = applyServerNotification(state, "thread/tokenUsage/updated", {
      threadId: "thread-1",
      turnId: "turn-9",
      tokenUsage: {
        modelContextWindow: 200000,
        total: {
          totalTokens: 12000,
          inputTokens: 9000,
          cachedInputTokens: 4000,
          cacheWriteInputTokens: 0,
          outputTokens: 3000,
          reasoningOutputTokens: 1500,
        },
        last: {
          totalTokens: 4000,
          inputTokens: 3000,
          cachedInputTokens: 1000,
          cacheWriteInputTokens: 0,
          outputTokens: 1000,
          reasoningOutputTokens: 500,
        },
      },
    });
    expect(state.tokenUsage?.modelContextWindow).toBe(200000);
    expect(state.tokenUsage?.total.totalTokens).toBe(12000);

    state = applyServerNotification(state, "item/completed", {
      threadId: "thread-1",
      turnId: "turn-9",
      completedAtMs: 3000,
      item: {
        type: "reasoning",
        id: "r-1",
        summary: ["Checking protocol schema"],
        content: ["Deep trace..."],
      },
    });
    expect(state.streamingReasoning["r-1"]).toBeUndefined();
  });

  it("tracks approval requests by threadId and clears them on serverRequest/resolved", () => {
    let state = hydrateThread(beginThreadLoad(createInitialThreadState()), 1, {
      thread: makeThread({ id: "thread-1" }),
    });

    state = applyServerRequest(state, "item/commandExecution/requestApproval", 77, {
      threadId: "thread-other",
      command: "ls",
    });
    expect(state.pendingRequests).toHaveLength(0);

    state = applyServerRequest(state, "item/commandExecution/requestApproval", 78, {
      threadId: "thread-1",
      command: "npm test",
    });
    expect(state.pendingRequests).toHaveLength(1);

    state = applyServerNotification(state, "serverRequest/resolved", {
      threadId: "thread-1",
      requestId: 78,
    });
    expect(state.pendingRequests).toHaveLength(0);

    state = applyServerRequest(state, "item/fileChange/requestApproval", 79, {
      threadId: "thread-1",
    });
    state = resolveServerRequest(state, 79);
    expect(state.pendingRequests).toHaveLength(0);
  });

  it("handles 1,500 streaming message and reasoning deltas without loss", () => {
    let state = hydrateThread(beginThreadLoad(createInitialThreadState()), 1, {
      thread: makeThread({ id: "thread-stress" }),
    });
    state = applyServerNotification(state, "item/started", {
      threadId: "thread-stress",
      turnId: "turn-1",
      startedAtMs: 1000,
      item: {
        type: "agentMessage",
        id: "msg-stress",
        text: "",
        moderation: null,
        phase: null,
        memoryCitation: null,
        delivery: null,
        questions: null,
      },
    });

    const startedAt = performance.now();
    for (let idx = 0; idx < 1500; idx++) {
      state = applyServerNotification(state, "item/agentMessage/delta", {
        threadId: "thread-stress",
        turnId: "turn-1",
        itemId: "msg-stress",
        delta: `tok${idx} `,
      });
    }
    const elapsedMs = performance.now() - startedAt;

    expect(state.streamingMessages["msg-stress"]).toContain("tok0 tok1 ");
    expect(state.streamingMessages["msg-stress"]).toContain("tok1499 ");
    expect(elapsedMs).toBeLessThan(1000);
  });

  it("tracks itemTurnIds on hydrate and item/started, and accepts rich optimistic UserInput[]", () => {
    let state = hydrateThread(beginThreadLoad(createInitialThreadState()), 1, {
      thread: makeThread({
        id: "thread-turns",
        turns: [
          {
            id: "turn-a",
            clientTurnId: null,
            rootTurnId: null,
            status: "completed",
            error: null,
            itemsView: "full",
            startedAt: null,
            completedAt: null,
            durationMs: null,
            items: [
              {
                type: "userMessage",
                id: "user-1",
                clientId: null,
                content: [{ type: "text", text: "first", text_elements: [] }],
              },
            ],
          },
        ],
      }),
    });

    expect(state.itemTurnIds["user-1"]).toBe("turn-a");

    state = appendOptimisticUserMessage(state, "client-rich", [
      { type: "skill", name: "pdf", path: "/skills/pdf/SKILL.md" },
      { type: "text", text: "parse invoice", text_elements: [] },
    ]);
    expect(state.items[state.items.length - 1]).toMatchObject({
      type: "userMessage",
      id: "client-rich",
    });

    state = applyServerNotification(state, "item/started", {
      threadId: "thread-turns",
      turnId: "turn-b",
      startedAtMs: 2000,
      item: {
        type: "agentMessage",
        id: "agent-2",
        text: "",
        moderation: null,
        phase: null,
        memoryCitation: null,
        delivery: null,
        questions: null,
      },
    });
    expect(state.itemTurnIds["agent-2"]).toBe("turn-b");
  });

  it("manages queued submissions lifecycle and handles reroute/authRecovery/guardian/goal notifications", () => {
    let state = hydrateThread(createInitialThreadState(1), 1, {
      thread: makeThread({ id: "thread-p1" }),
    });

    state = enqueueSubmission(state, {
      id: "q1",
      displayText: "first follow-up",
      input: [{ type: "text", text: "first follow-up", text_elements: [] }],
      createdAtMs: 1,
    });
    state = enqueueSubmission(state, {
      id: "q2",
      displayText: "second follow-up",
      input: [{ type: "text", text: "second follow-up", text_elements: [] }],
      createdAtMs: 2,
    });
    state = updateQueuedSubmission(state, "q1", "edited follow-up");
    expect(state.queuedSubmissions[0].displayText).toBe("edited follow-up");

    const popped = popNextQueuedSubmission(state);
    expect(popped.next?.id).toBe("q1");
    state = dequeueSubmission(popped.state, "q2");
    expect(state.queuedSubmissions).toHaveLength(0);

    state = applyServerNotification(state, "model/rerouted", {
      threadId: "thread-p1",
      turnId: "t1",
      fromModel: "gpt-5",
      toModel: "gpt-5-mini",
      reason: "rateLimit",
    });
    expect(state.model).toBe("gpt-5-mini");
    expect(state.notices.some((n) => n.message.includes("gpt-5 -> gpt-5-mini"))).toBe(true);

    state = applyServerNotification(state, "modelProvider/authRecoveryStarted", {
      threadId: "thread-p1",
      turnId: "t1",
      provider: "openai",
      message: "Refreshing OAuth token",
    });
    expect(state.authRecovery).toEqual({ provider: "openai", message: "Refreshing OAuth token" });

    state = applyServerNotification(state, "modelProvider/authRecoveryCompleted", {
      threadId: "thread-p1",
      turnId: "t1",
      provider: "openai",
      message: "Token refreshed",
    });
    expect(state.authRecovery).toBeNull();

    state = applyServerNotification(state, "guardianWarning", {
      threadId: "thread-p1",
      message: "High risk command flagged",
    });
    expect(state.notices.some((n) => n.message.includes("守护提示：High risk command flagged"))).toBe(true);

    state = applyServerNotification(state, "thread/goal/updated", {
      threadId: "thread-p1",
      turnId: null,
      goal: {
        threadId: "thread-p1",
        objective: "Ship P1",
        status: "active",
        tokenBudget: 50000,
        tokensUsed: 1200,
        timeUsedSeconds: 10,
        createdAt: 1,
        updatedAt: 2,
      },
    });
    expect(state.goal?.objective).toBe("Ship P1");

    state = applyServerNotification(state, "thread/goal/cleared", {
      threadId: "thread-p1",
    });
    expect(state.goal).toBeNull();

    state = applyServerNotification(state, "turn/completed", {
      threadId: "thread-p1",
      turn: { status: "failed", error: { message: "boom" } },
    });
    expect(state.lastTurnFailed).toBe(true);
  });

  it("restores failed promoted/dispatched prompts to the front without duplicating and cleans failed optimistic messages", () => {
    let state = createInitialThreadState();
    const first = {
      id: "q1",
      displayText: "First",
      input: [{ type: "text" as const, text: "First", text_elements: [] }],
      createdAtMs: 1,
    };
    const second = {
      id: "q2",
      displayText: "Second",
      input: [{ type: "text" as const, text: "Second", text_elements: [] }],
      createdAtMs: 2,
    };
    state = enqueueSubmission(state, second);
    state = prependQueuedSubmission(state, first);
    state = prependQueuedSubmission(state, first);
    expect(state.queuedSubmissions.map((entry) => entry.id)).toEqual(["q1", "q2"]);

    state = appendOptimisticUserMessage(state, "client-fail-1", "First");
    expect(state.items.some((item) => item.id === "client-fail-1")).toBe(true);
    state = removeOptimisticUserMessage(state, "client-fail-1");
    expect(state.items.some((item) => item.id === "client-fail-1")).toBe(false);
  });

  it("handles P3-1 turn pagination, P3-2 hooks/guardian telemetry, P3-3 prediction, and P4 reconnect reconciliation", () => {
    let state = hydrateThread(createInitialThreadState(1), 1, {
      thread: makeThread({
        id: "thr-p3",
        turns: [
          {
            id: "turn-2",
            status: "inProgress",
            error: null,
            items: [{ type: "agentMessage", id: "msg-2", text: "Later" } as never],
          } as never,
        ],
      }),
    });

    state = prependEarlierTurns(
      state,
      [
        {
          id: "turn-1",
          clientTurnId: null,
          rootTurnId: null,
          itemsView: "full",
          status: "completed",
          error: null,
          startedAt: 1,
          completedAt: 2,
          durationMs: 1000,
          items: [
            { type: "agentMessage", id: "msg-1", text: "Earlier" } as never,
            { type: "agentMessage", id: "msg-2", text: "Duplicate" } as never,
          ],
        },
      ],
      "cursor-older",
    );
    expect(state.items.map((item) => item.id)).toEqual(["msg-1", "msg-2"]);
    expect(state.earlierTurnsCursor).toBe("cursor-older");

    state = applyServerNotification(state, "hook/started", {
      threadId: "thr-p3",
      turnId: "turn-2",
      run: {
        id: "hook-1",
        eventName: "preToolUse",
        status: "running",
        durationMs: null,
        statusMessage: "Checking policy",
        entries: [],
      },
    });
    expect(state.hookRuns).toHaveLength(1);
    expect(state.hookRuns[0].status).toBe("running");

    state = applyServerNotification(state, "hook/completed", {
      threadId: "thr-p3",
      turnId: "turn-2",
      run: {
        id: "hook-1",
        eventName: "preToolUse",
        status: "completed",
        durationMs: 42,
        statusMessage: null,
        entries: [{ kind: "stdout", text: "ok" }],
      },
    });
    expect(state.hookRuns).toHaveLength(1);
    expect(state.hookRuns[0].durationMs).toBe(42);
    expect(state.hookRuns[0].outputSummary).toBe("ok");

    state = applyServerNotification(state, "item/autoApprovalReview/started", {
      threadId: "thr-p3",
      turnId: "turn-2",
      reviewId: "rev-1",
      targetItemId: "cmd-1",
      review: { status: "inProgress", riskLevel: "medium", rationale: null },
      action: { type: "command", command: "npm test", cwd: "/repo" },
    });
    state = applyServerNotification(state, "autoApprovalReview/strictReviewRequired", {
      threadId: "thr-p3",
      turnId: "turn-2",
      startedAtMs: 100,
    });
    expect(state.strictReviewRequired).toBe(true);
    state = applyServerNotification(state, "item/autoApprovalReview/completed", {
      threadId: "thr-p3",
      turnId: "turn-2",
      reviewId: "rev-1",
      targetItemId: "cmd-1",
      review: { status: "approved", riskLevel: "low", rationale: "Safe unit tests" },
      action: { type: "command", command: "npm test", cwd: "/repo" },
    });
    expect(state.guardianReviews[0].status).toBe("approved");
    expect(state.guardianReviews[0].actionLabel).toBe("npm test");

    state = applyServerNotification(state, "thread/prediction/updated", {
      threadId: "thr-p3",
      sourceTurnId: "turn-2",
      result: { type: "completed", text: "Run build and check bundle size" },
    });
    expect(state.prediction?.text).toBe("Run build and check bundle size");
    state = dismissPrediction(state);
    expect(state.prediction).toBeNull();

    // Reconcile after reconnect preserves local queue, goal, and earlier paginated items
    state = enqueueSubmission(state, {
      id: "q-keep",
      displayText: "Follow up",
      input: [{ type: "text", text: "Follow up", text_elements: [] }],
      createdAtMs: 1,
    });
    state = setThreadGoalState(state, {
      threadId: "thr-p3",
      objective: "Keep goal",
      status: "active",
      tokenBudget: 50000,
      tokensUsed: 1000,
      timeUsedSeconds: 5,
      createdAt: 1,
      updatedAt: 2,
    });
    state = reconcileHydratedThread(
      state,
      makeThread({
        id: "thr-p3",
        turns: [
          {
            id: "turn-2",
            status: "completed",
            error: null,
            items: [
              { type: "agentMessage", id: "msg-2", text: "Final reconciled answer" } as never,
            ],
          } as never,
        ],
      }),
    );
    expect(state.turnActive).toBe(false);
    expect(state.queuedSubmissions.map((q) => q.id)).toEqual(["q-keep"]);
    expect(state.goal?.objective).toBe("Keep goal");
    expect(state.items.map((item) => item.id)).toEqual(["msg-1", "msg-2"]);
  });

  it("preserves pending optimistic user messages during reconnect reconciliation until echoed by server", () => {
    let state = hydrateThread(beginThreadLoad(createInitialThreadState()), 1, {
      thread: makeThread({
        id: "thr-opt",
        turns: [
          {
            id: "turn-1",
            status: "completed",
            error: null,
            items: [{ type: "agentMessage", id: "msg-1", text: "Earlier" } as never],
          } as never,
        ],
      }),
    });
    state = appendOptimisticUserMessage(state, "client-pending-1", "Just sent before refresh");

    // Server snapshot doesn't yet include client-pending-1
    state = reconcileHydratedThread(
      state,
      makeThread({
        id: "thr-opt",
        turns: [
          {
            id: "turn-1",
            status: "completed",
            error: null,
            items: [{ type: "agentMessage", id: "msg-1", text: "Earlier" } as never],
          } as never,
        ],
      }),
    );
    expect(state.items.map((item) => item.id)).toEqual(["msg-1", "client-pending-1"]);

    // Once server snapshot echoes clientId, optimistic duplicate is replaced
    state = reconcileHydratedThread(
      state,
      makeThread({
        id: "thr-opt",
        turns: [
          {
            id: "turn-1",
            status: "completed",
            error: null,
            items: [{ type: "agentMessage", id: "msg-1", text: "Earlier" } as never],
          } as never,
          {
            id: "turn-2",
            status: "inProgress",
            error: null,
            items: [
              {
                type: "userMessage",
                id: "server-msg-2",
                clientId: "client-pending-1",
                content: [{ type: "text", text: "Just sent before refresh", text_elements: [] }],
              } as never,
            ],
          } as never,
        ],
      }),
    );
    expect(state.items.map((item) => item.id)).toEqual(["msg-1", "server-msg-2"]);
  });

  it("bounds runaway streaming command output and classifies context window overflow errors", () => {
    const huge = "a".repeat(MAX_STREAMING_COMMAND_OUTPUT_CHARS + 5_000);
    const bounded = appendBoundedOutput(huge, "TAIL_MARKER");
    expect(bounded.length).toBeLessThanOrEqual(MAX_STREAMING_COMMAND_OUTPUT_CHARS);
    expect(bounded).toContain("earlier output truncated");
    expect(bounded.endsWith("TAIL_MARKER")).toBe(true);

    expect(isContextOverflowError("CONTEXT_WINDOW_EXCEEDED: maximum context length reached")).toBe(true);
    expect(isContextOverflowError("prompt is too long")).toBe(true);
    expect(isContextOverflowError("permission denied")).toBe(false);

    let state = hydrateThread(createInitialThreadState(1), 1, {
      thread: makeThread({ id: "thr-overflow" }),
    });
    state = applyServerNotification(state, "turn/completed", {
      threadId: "thr-overflow",
      turn: { status: "failed", error: { message: "context_length_exceeded: 210k > 200k" } },
    });
    expect(state.contextOverflow?.message).toContain("context_length_exceeded");

    state = applyServerNotification(state, "thread/compacted", {
      threadId: "thr-overflow",
      turnId: "t1",
    });
    expect(state.contextOverflow).toBeNull();

    state = applyServerNotification(state, "error", {
      threadId: "thr-overflow",
      error: { message: "maximum context length exceeded" },
    });
    expect(state.contextOverflow).not.toBeNull();
    state = dismissContextOverflow(state);
    expect(state.contextOverflow).toBeNull();
  });

  it("deduplicates identical warning and deprecationNotice banners", () => {
    let state = hydrateThread(createInitialThreadState(1), 1, {
      thread: makeThread({ id: "thr-notices" }),
    });
    const params = {
      summary: "Full-history hydration is deprecated for paginated threads",
      details: null,
    };
    state = applyServerNotification(state, "deprecationNotice", params, 1000);
    state = applyServerNotification(state, "deprecationNotice", params, 2000);
    state = applyServerNotification(state, "warning", { message: "Low disk space" }, 3000);
    state = applyServerNotification(state, "warning", { message: "Low disk space" }, 4000);

    expect(state.notices).toHaveLength(2);
    expect(state.notices.map((n) => n.message)).toEqual([
      "Full-history hydration is deprecated for paginated threads",
      "Low disk space",
    ]);
  });

  it("preserves in-flight reasoning and tool items on reconnect and clears stale streaming entries", () => {
    let state = hydrateThread(createInitialThreadState(1), 1, {
      thread: makeThread({
        id: "thr-reconnect-stream",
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
                type: "userMessage",
                id: "u1",
                clientId: null,
                content: [{ type: "text", text: "Fix bug", text_elements: [] }],
              },
            ],
          },
        ],
      }),
    });

    state = applyServerNotification(state, "item/started", {
      threadId: "thr-reconnect-stream",
      turnId: "turn-1",
      item: { type: "reasoning", id: "r-live", summary: [], content: [] },
    }, 1000);
    state = applyServerNotification(state, "item/reasoning/summaryTextDelta", {
      threadId: "thr-reconnect-stream",
      itemId: "r-live",
      summaryIndex: 0,
      delta: "Checking root cause",
    }, 1100);
    state = applyServerNotification(state, "item/started", {
      threadId: "thr-reconnect-stream",
      turnId: "turn-1",
      item: { type: "commandExecution", id: "cmd-done", command: "npm test", status: "inProgress" },
    }, 1200);

    state = reconcileHydratedThread(
      state,
      makeThread({
        id: "thr-reconnect-stream",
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
                type: "userMessage",
                id: "u1",
                clientId: null,
                content: [{ type: "text", text: "Fix bug", text_elements: [] }],
              },
              {
                type: "commandExecution",
                id: "cmd-done",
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
                durationMs: 100,
              },
            ],
          },
        ],
      }),
    );

    expect(state.turnActive).toBe(true);
    expect(state.items.map((item) => item.id)).toEqual(["u1", "cmd-done", "r-live"]);
    expect(state.streamingReasoning["r-live"]?.summary).toEqual(["Checking root cause"]);
    expect(state.streamingCommandOutput["cmd-done"]).toBeUndefined();
  });

  it("replaces retrying error notices with details, auto-clears on recovery, and stops spinners on fatal error", () => {
    let state = hydrateThread(createInitialThreadState(1), 1, {
      thread: makeThread({ id: "thr-retry" }),
    });
    state = applyServerNotification(state, "turn/started", {
      threadId: "thr-retry",
      turn: { id: "turn-1", status: "inProgress" },
    }, 1000);
    state = applyServerNotification(state, "item/started", {
      threadId: "thr-retry",
      turnId: "turn-1",
      item: { type: "reasoning", id: "r1", summary: [], content: [] },
    }, 1050);

    state = applyServerNotification(state, "error", {
      threadId: "thr-retry",
      willRetry: true,
      error: {
        message: "Reconnecting... 1/5",
        additionalDetails: "idle timeout waiting for websocket",
      },
    }, 2000);
    state = applyServerNotification(state, "error", {
      threadId: "thr-retry",
      willRetry: true,
      error: {
        message: "Reconnecting... 2/5",
        additionalDetails: "idle timeout waiting for websocket",
      },
    }, 3000);

    expect(state.turnActive).toBe(true);
    expect(state.notices).toHaveLength(1);
    expect(state.notices[0].severity).toBe("warning");
    expect(state.notices[0].message).toContain("Reconnecting... 2/5");
    expect(state.notices[0].message).toContain("idle timeout waiting for websocket");

    state = applyServerNotification(state, "item/reasoning/summaryTextDelta", {
      threadId: "thr-retry",
      itemId: "r1",
      summaryIndex: 0,
      delta: "Recovered stream",
    }, 4000);
    expect(state.notices).toHaveLength(0);

    state = applyServerNotification(state, "error", {
      threadId: "thr-retry",
      willRetry: false,
      error: { message: "Stream aborted permanently" },
    }, 5000);
    expect(state.turnActive).toBe(false);
    expect(state.activeTurnId).toBeNull();
    expect(state.streamingReasoning).toEqual({});
    expect(state.notices).toHaveLength(1);
    expect(state.notices[0].severity).toBe("error");
  });

  it("surfaces gateway/budgetExceeded notices and keeps turnActive when hydrating an active thread", () => {
    let state = hydrateThread(beginThreadLoad(createInitialThreadState()), 1, {
      thread: makeThread({
        id: "thr-active",
        status: { type: "active", activeFlags: [] },
        turns: [],
      }),
    });
    expect(state.turnActive).toBe(true);

    state = applyServerNotification(
      state,
      "gateway/budgetExceeded",
      {
        threadId: "thr-active",
        reason: "token_budget_exceeded",
        detail: { totalTokens: 168_214, maxTotalTokens: 150_000 },
      },
      6000,
    );
    expect(state.notices).toHaveLength(1);
    expect(state.notices[0].severity).toBe("warning");
    expect(state.notices[0].message).toContain("168,214 / 150,000");
    expect(state.notices[0].message).toContain("观测与守卫");
  });
});

describe("item/fileChange/patchUpdated streaming (apply_patch_streaming_events)", () => {
  const changeA = {
    path: "/workspace/a.ts",
    kind: { type: "update" as const, move_path: null },
    diff: "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;",
  };
  const changeB = {
    path: "/workspace/b.ts",
    kind: { type: "add" as const },
    diff: "+export const b = true;",
  };

  function startTurn() {
    let state = hydrateThread(beginThreadLoad(createInitialThreadState()), 1, {
      thread: makeThread(),
    });
    state = applyServerNotification(state, "turn/started", {
      threadId: "thread-1",
      turn: { id: "turn-p", items: [], status: "inProgress" },
    });
    return state;
  }

  function fileChangeItem(status: string, changes: unknown[] = []) {
    return { type: "fileChange", id: "fc-1", changes, status };
  }

  it("buffers a snapshot that arrives before item/started and merges it on start", () => {
    let state = startTurn();
    state = applyServerNotification(state, "item/fileChange/patchUpdated", {
      threadId: "thread-1",
      turnId: "turn-p",
      itemId: "fc-1",
      changes: [changeA],
    });
    expect(state.items.find((i) => i.id === "fc-1")).toBeUndefined();
    expect(state.pendingFileChanges["fc-1"]).toEqual([changeA]);

    state = applyServerNotification(state, "item/started", {
      threadId: "thread-1",
      turnId: "turn-p",
      item: fileChangeItem("inProgress"),
    });
    expect(state.items.find((i) => i.id === "fc-1")).toMatchObject({
      type: "fileChange",
      changes: [changeA],
    });
    expect(state.pendingFileChanges["fc-1"]).toBeUndefined();
  });

  it("updates changes progressively while the item is inProgress", () => {
    let state = startTurn();
    state = applyServerNotification(state, "item/started", {
      threadId: "thread-1",
      turnId: "turn-p",
      item: fileChangeItem("inProgress"),
    });
    state = applyServerNotification(state, "item/fileChange/patchUpdated", {
      threadId: "thread-1",
      turnId: "turn-p",
      itemId: "fc-1",
      changes: [changeA],
    });
    state = applyServerNotification(state, "item/fileChange/patchUpdated", {
      threadId: "thread-1",
      turnId: "turn-p",
      itemId: "fc-1",
      changes: [changeA, changeB],
    });
    expect(state.items.find((i) => i.id === "fc-1")).toMatchObject({
      changes: [changeA, changeB],
    });
  });

  it("ignores a late snapshot after item/completed wrote the final changes", () => {
    let state = startTurn();
    state = applyServerNotification(state, "item/started", {
      threadId: "thread-1",
      turnId: "turn-p",
      item: fileChangeItem("inProgress"),
    });
    state = applyServerNotification(state, "item/completed", {
      threadId: "thread-1",
      turnId: "turn-p",
      item: fileChangeItem("completed", [changeA, changeB]),
    });
    state = applyServerNotification(state, "item/fileChange/patchUpdated", {
      threadId: "thread-1",
      turnId: "turn-p",
      itemId: "fc-1",
      changes: [changeA],
    });
    expect(state.items.find((i) => i.id === "fc-1")).toMatchObject({
      status: "completed",
      changes: [changeA, changeB],
    });
  });

  it("drops a buffered snapshot when the item completes without item/started", () => {
    let state = startTurn();
    state = applyServerNotification(state, "item/fileChange/patchUpdated", {
      threadId: "thread-1",
      turnId: "turn-p",
      itemId: "fc-1",
      changes: [changeA],
    });
    state = applyServerNotification(state, "item/completed", {
      threadId: "thread-1",
      turnId: "turn-p",
      item: fileChangeItem("completed", [changeA, changeB]),
    });
    expect(state.pendingFileChanges).toEqual({});
    expect(state.items.find((i) => i.id === "fc-1")).toMatchObject({
      changes: [changeA, changeB],
    });
  });
});
