import { describe, expect, it } from "vitest";
import { ConfigIntentService, DEFAULT_INTENT_MODELS } from "./config-intent-service.mjs";
import { PromptSuggestService, sanitizeAiCompletionSuffix } from "./prompt-suggest-service.mjs";
import { createSideTaskTelemetry } from "./side-task-telemetry.mjs";

const API_URL = "http://127.0.0.1:3425/v1/chat/completions";
const ok = (content) => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content } }] }),
});
const timeout = () => {
  throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
};

function recordingFetch(respond) {
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    return respond(body);
  };
  return { bodies, fetchImpl };
}

describe("side-task telemetry", () => {
  it("summarizes live outcomes, latency and fallbacks over a bounded window", () => {
    let t = 0;
    const telemetry = createSideTaskTelemetry({ limit: 3, now: () => ++t });
    telemetry.record("completion", { outcome: "ok", success: true, latencyMs: 100, model: "a", attempts: 1 });
    telemetry.record("completion", { outcome: "ok", success: true, latencyMs: 200, model: "b", attempts: 2 });
    telemetry.record("completion", { outcome: "timeout", success: false, latencyMs: 3000, model: "a", attempts: 1 });
    telemetry.record("completion", { outcome: "ok", success: true, latencyMs: 0, model: "a", attempts: 0, cached: true });
    const summary = telemetry.summary().completion;
    expect(summary).toMatchObject({
      total: 3,
      live: 2,
      cached: 1,
      successRate: 0.5,
      fallbackRate: 0.5,
      outcomes: { ok: 1, timeout: 1 },
      models: { b: 1, a: 1 },
      latencyMs: { p50: 3000, p95: 3000, max: 3000 },
      since: 2,
    });
    expect(summary.recent.live).toBe(2);
    expect(telemetry.summary().intent.total).toBe(0);
  });

  it("records completions, cache hits and shared in-flight requests", async () => {
    const telemetry = createSideTaskTelemetry();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const { bodies, fetchImpl } = recordingFetch(async () => {
      await gate;
      return ok("补充单元测试");
    });
    const service = new PromptSuggestService({ env: { CODEX_AUTOCOMPLETE_API_URL: API_URL }, fetchImpl, telemetry });
    const both = Promise.all([
      service.completePrompt({ prefix: "给这个模块" }),
      service.completePrompt({ prefix: "给这个模块" }),
    ]);
    release();
    const [first, second] = await both;
    expect(first.suffix).toBe("补充单元测试");
    expect(second.suffix).toBe("补充单元测试");
    expect(bodies).toHaveLength(1);

    await service.completePrompt({ prefix: "给这个模块" });
    expect(telemetry.summary().completion).toMatchObject({
      total: 3,
      live: 1,
      shared: 1,
      cached: 1,
      successRate: 1,
      outcomes: { ok: 1 },
    });
  });

  it("config intent falls through a timeout and records the hit", async () => {
    const [first, second] = DEFAULT_INTENT_MODELS;
    const reply = JSON.stringify({ summary: "飞书通知", config: { name: "飞书", kind: "feishu", config: {} } });
    const telemetry = createSideTaskTelemetry();
    const { bodies, fetchImpl } = recordingFetch((body) => (body.model === first.model ? timeout() : ok(reply)));
    const service = new ConfigIntentService({ env: { CODEX_INTENT_API_URL: API_URL }, fetchImpl, telemetry });
    const result = await service.parseIntent({ target: "channel", text: "通过飞书机器人通知我" });
    expect(result.source).toBe("llm");
    expect(bodies.map((body) => body.model)).toEqual([first.model, second.model]);
    expect(telemetry.summary().intent).toMatchObject({ live: 1, successRate: 1, fallbackRate: 1, outcomes: { llm: 1 } });
  });

  it("records an intent that fell back to the rule parser as a miss", async () => {
    const telemetry = createSideTaskTelemetry();
    const { fetchImpl } = recordingFetch(() => ok("not json"));
    const service = new ConfigIntentService({ env: { CODEX_INTENT_API_URL: API_URL }, fetchImpl, telemetry });
    const result = await service.parseIntent({ target: "policy", text: "禁止执行 rm -rf" });
    expect(result.source).not.toBe("llm");
    expect(telemetry.summary().intent).toMatchObject({ live: 1, successRate: 0 });
  });
});

describe("AI completion spacing", () => {
  it.each([
    ["Refactor the model selector to", " use a searchable dropdown", " use a searchable dropdown"],
    ["Refactor the model selector to ", " use a searchable dropdown", "use a searchable dropdown"],
    ["Refactor the mod", "el selector", "el selector"],
    // Anchor rewrite: the model restates the prefix's last word.
    ["Refactor the model selector to", "to use the new registry API", " use the new registry API"],
    ["Refactor the model selector to", "To use the new registry API", " use the new registry API"],
    ["Refactor the mod", "model selector", "el selector"],
    ["Fix a", "a flaky retry test", " flaky retry test"],
    ["修复 ChatComposer", "ChatComposer 里的输入框", " 里的输入框"],
    ["Refactor the model selector to", "「to use the new registry API」", " use the new registry API"],
    ["Refactor the", "Refactor the model selector", " model selector"],
    ["修复 ChatComposer", " 里的输入框", " 里的输入框"],
    ["帮我把这个函数", " 改成异步写法", "改成异步写法"],
    ["给这个模块", "\n补充单元测试", "补充单元测试"],
  ])("%j + %j -> %j", (prefix, output, expected) => {
    expect(sanitizeAiCompletionSuffix(prefix, output)).toBe(expected);
  });
});
