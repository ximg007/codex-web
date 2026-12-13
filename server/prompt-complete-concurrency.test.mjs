import { describe, expect, it } from "vitest";
import { PromptSuggestService } from "./prompt-suggest-service.mjs";
import { createSideTaskTelemetry } from "./side-task-telemetry.mjs";

const API_URL = "http://127.0.0.1:3425/v1/chat/completions";
const ok = (content) => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content } }] }),
});

describe("AI completion concurrency limit", () => {
  it("answers extra prefixes as busy instead of queueing them upstream", async () => {
    const telemetry = createSideTaskTelemetry();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      await gate;
      return ok("补充单元测试");
    };
    const service = new PromptSuggestService({
      env: { CODEX_AUTOCOMPLETE_API_URL: API_URL },
      fetchImpl,
      telemetry,
      aiMaxConcurrent: 1,
    });

    const first = service.completePrompt({ prefix: "给这个模块" });
    const busy = await service.completePrompt({ prefix: "检查一下这个组件的" });
    expect(busy).toMatchObject({ suffix: "", busy: true });

    // The same prefix still joins the in-flight request rather than being refused.
    const shared = service.completePrompt({ prefix: "给这个模块" });
    release();
    expect((await first).suffix).toBe("补充单元测试");
    expect((await shared).suffix).toBe("补充单元测试");
    expect(calls).toBe(1);

    // The slot is free again once the first request settles.
    const next = await service.completePrompt({ prefix: "检查一下这个组件的" });
    expect(next.busy).toBeUndefined();
    expect(next.suffix).toBe("补充单元测试");
    expect(calls).toBe(2);

    expect(telemetry.summary().completion).toMatchObject({
      total: 4,
      live: 2,
      shared: 1,
      busy: 1,
      successRate: 1,
      outcomes: { ok: 2 },
    });
  });

  it("defaults to 2 and reads CODEX_AUTOCOMPLETE_MAX_CONCURRENT", () => {
    expect(new PromptSuggestService({ env: {} }).aiMaxConcurrent).toBe(2);
    expect(new PromptSuggestService({ env: { CODEX_AUTOCOMPLETE_MAX_CONCURRENT: "3" } }).aiMaxConcurrent).toBe(3);
    expect(new PromptSuggestService({ env: { CODEX_AUTOCOMPLETE_MAX_CONCURRENT: "0" } }).aiMaxConcurrent).toBe(2);
    expect(new PromptSuggestService({ env: {}, aiMaxConcurrent: 4 }).aiMaxConcurrent).toBe(4);
  });
});
