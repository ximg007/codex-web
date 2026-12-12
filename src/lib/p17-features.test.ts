import { describe, it, expect, vi } from "vitest";
import { computeTurnCacheMetrics } from "./cache-telemetry";
import {
  applyServerNotification,
  createInitialThreadState,
  type ThreadViewState,
} from "./thread-reducer";
import { CodexClient } from "./codex-client";

describe("P17 KV Cache Telemetry & Thread Reducer Capture", () => {
  it("computes cache hit rate tiers accurately and handles zero/missing inputs", () => {
    expect(
      computeTurnCacheMetrics({
        totalTokens: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 0,
        reasoningOutputTokens: 0,
      }),
    ).toBeNull();

    const high = computeTurnCacheMetrics({
      totalTokens: 10500,
      inputTokens: 10000,
      cachedInputTokens: 9350,
      cacheWriteInputTokens: 0,
      outputTokens: 500,
      reasoningOutputTokens: 100,
    });
    expect(high).not.toBeNull();
    expect(high!.hitRate).toBeCloseTo(0.935, 3);
    expect(high!.percentText).toBe("93.5%");
    expect(high!.tier).toBe("high");

    const warm = computeTurnCacheMetrics({
      totalTokens: 10200,
      inputTokens: 10000,
      cachedInputTokens: 6200,
      cacheWriteInputTokens: 0,
      outputTokens: 200,
      reasoningOutputTokens: 0,
    });
    expect(warm!.tier).toBe("warm");

    const cold = computeTurnCacheMetrics({
      totalTokens: 10200,
      inputTokens: 10000,
      cachedInputTokens: 1500,
      cacheWriteInputTokens: 0,
      outputTokens: 200,
      reasoningOutputTokens: 0,
    });
    expect(cold!.tier).toBe("cold");
  });

  it("records per-turn last TokenUsageBreakdown on thread/tokenUsage/updated", () => {
    let state: ThreadViewState = {
      ...createInitialThreadState(),
      threadId: "t-1",
      activeTurnId: "turn-42",
      turnActive: true,
    };
    const lastUsage = {
      totalTokens: 5200,
      inputTokens: 5000,
      cachedInputTokens: 4500,
      cacheWriteInputTokens: 0,
      outputTokens: 200,
      reasoningOutputTokens: 50,
    };
    state = applyServerNotification(state, "thread/tokenUsage/updated", {
      threadId: "t-1",
      turnId: "turn-42",
      tokenUsage: {
        total: lastUsage,
        last: lastUsage,
        modelContextWindow: 200000,
      },
    });
    expect(state.turnTokenUsages["turn-42"]).toEqual(lastUsage);
  });
});

describe("P17 CodexClient hooks/list & plugin/list RPC wrappers", () => {
  it("dispatches hooks/list, plugin/installed, and plugin/list with typed params", async () => {
    const client = new CodexClient("ws://127.0.0.1:9999/ws");
    const reqSpy = vi.spyOn(client, "request").mockResolvedValue({ data: [], marketplaces: [], marketplaceLoadErrors: [], featuredPluginIds: [] });

    await client.listHooks({ cwds: ["/Users/adisonlau/codex-web"] });
    expect(reqSpy).toHaveBeenCalledWith("hooks/list", { cwds: ["/Users/adisonlau/codex-web"] });

    await client.listInstalledPlugins();
    expect(reqSpy).toHaveBeenCalledWith("plugin/installed", {});

    await client.listPlugins({ forceRefetch: true });
    expect(reqSpy).toHaveBeenCalledWith("plugin/list", { forceRefetch: true });
  });
});
