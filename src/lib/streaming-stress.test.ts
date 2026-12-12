import { describe, it, expect } from "vitest";
import {
  applyServerNotification,
  createInitialThreadState,
  hydrateThread,
  reconcileHydratedThread,
} from "./thread-reducer";
import type { Thread } from "./types";

describe("High-cardinality streaming stress benchmark (1,500 deltas)", () => {
  it("processes 1,500 interleaved reasoning/message/command deltas deterministically within budget", () => {
    let state = hydrateThread(createInitialThreadState(1), 1, {
      thread: {
        id: "stress-thread",
        name: "Stress",
        preview: "",
        ephemeral: true,
        turns: [],
      } as unknown as Thread,
    });

    state = applyServerNotification(state, "turn/started", {
      threadId: "stress-thread",
      turn: { id: "turn-stress" },
    });
    state = applyServerNotification(state, "item/started", {
      threadId: "stress-thread",
      turnId: "turn-stress",
      item: { type: "reasoning", id: "r-1", summary: [], content: [] },
    });
    state = applyServerNotification(state, "item/started", {
      threadId: "stress-thread",
      turnId: "turn-stress",
      item: {
        type: "commandExecution",
        id: "cmd-1",
        command: "npm test",
        cwd: "/repo",
        status: "inProgress",
        commandActions: [],
        aggregatedOutput: "",
        exitCode: null,
        durationMs: null,
      },
    });
    state = applyServerNotification(state, "item/started", {
      threadId: "stress-thread",
      turnId: "turn-stress",
      item: { type: "agentMessage", id: "msg-1", text: "" },
    });

    const startedMs = performance.now();
    for (let idx = 0; idx < 500; idx += 1) {
      state = applyServerNotification(state, "item/reasoning/summaryTextDelta", {
        threadId: "stress-thread",
        itemId: "r-1",
        summaryIndex: 0,
        delta: `r${idx} `,
      });
      state = applyServerNotification(state, "item/commandExecution/outputDelta", {
        threadId: "stress-thread",
        itemId: "cmd-1",
        delta: `line-${idx}\n`,
      });
      state = applyServerNotification(state, "item/agentMessage/delta", {
        threadId: "stress-thread",
        itemId: "msg-1",
        delta: `tok${idx} `,
      });
    }
    const elapsedMs = performance.now() - startedMs;

    expect(state.streamingReasoning["r-1"].summary[0]).toContain("r0 ");
    expect(state.streamingReasoning["r-1"].summary[0]).toContain("r499 ");
    expect(state.streamingCommandOutput["cmd-1"].split("\n").length).toBe(501);
    expect(state.streamingMessages["msg-1"]).toContain("tok0 ");
    expect(state.streamingMessages["msg-1"]).toContain("tok499 ");
    expect(elapsedMs).toBeLessThan(250);
  });

  it("keeps 240-item thread streaming deltas + reconnect reconciliation well within budget", () => {
    const seedItems = Array.from({ length: 240 }, (_, idx) => ({
      type: "agentMessage" as const,
      id: `hist-${idx}`,
      text: `Historical message ${idx}`,
    }));
    let state = hydrateThread(createInitialThreadState(1), 1, {
      thread: {
        id: "long-thread",
        name: "Long",
        preview: "",
        ephemeral: false,
        turns: [{ id: "turn-hist", status: "completed", error: null, items: seedItems }],
      } as unknown as Thread,
    });
    state = applyServerNotification(state, "item/started", {
      threadId: "long-thread",
      turnId: "turn-live",
      item: { type: "agentMessage", id: "live-msg", text: "" },
    });

    const startedMs = performance.now();
    for (let idx = 0; idx < 1000; idx += 1) {
      state = applyServerNotification(state, "item/agentMessage/delta", {
        threadId: "long-thread",
        itemId: "live-msg",
        delta: "x",
      });
    }
    state = reconcileHydratedThread(state, {
      id: "long-thread",
      name: "Long",
      preview: "",
      ephemeral: false,
      turns: [
        {
          id: "turn-hist",
          status: "completed",
          error: null,
          items: [...seedItems, { type: "agentMessage", id: "live-msg", text: "done" }],
        },
      ],
    } as unknown as Thread);
    const elapsedMs = performance.now() - startedMs;

    expect(state.items).toHaveLength(241);
    expect(state.turnActive).toBe(false);
    expect(elapsedMs).toBeLessThan(250);
  });
});
