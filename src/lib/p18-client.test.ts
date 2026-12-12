import { describe, it, expect, vi } from "vitest";
import { CodexClient } from "./codex-client";

describe("P18 CodexClient RPC wrappers", () => {
  it("calls account/usage/read with optional threadId", async () => {
    const client = new CodexClient("ws://127.0.0.1:5180/ws");
    const reqSpy = vi.spyOn(client, "request").mockResolvedValue({
      summary: {
        lifetimeTokens: 125840,
        peakDailyTokens: 106362,
        longestRunningTurnSec: 6641,
        currentStreakDays: 2,
        longestStreakDays: 2,
      },
      dailyUsageBuckets: [{ startDate: "2026-12-11", tokens: 106362 }],
      threadUsage: null,
    });

    await client.readAccountUsage();
    expect(reqSpy).toHaveBeenCalledWith("account/usage/read", {});

    await client.readAccountUsage("thread-9");
    expect(reqSpy).toHaveBeenCalledWith("account/usage/read", { threadId: "thread-9" });
  });

  it("calls experimentalFeature/list and experimentalFeature/enablement/set", async () => {
    const client = new CodexClient("ws://127.0.0.1:5180/ws");
    const reqSpy = vi
      .spyOn(client, "request")
      .mockResolvedValueOnce({ data: [], nextCursor: null })
      .mockResolvedValueOnce({ enablement: { analytics_plan_history: true } });

    await client.listExperimentalFeatures({ limit: 100 });
    expect(reqSpy).toHaveBeenNthCalledWith(1, "experimentalFeature/list", {
      cursor: null,
      limit: 100,
      threadId: null,
    });

    const res = await client.setExperimentalFeatureEnablement({
      analytics_plan_history: true,
    });
    expect(reqSpy).toHaveBeenNthCalledWith(2, "experimentalFeature/enablement/set", {
      enablement: { analytics_plan_history: true },
    });
    expect(res.enablement.analytics_plan_history).toBe(true);
  });
});
