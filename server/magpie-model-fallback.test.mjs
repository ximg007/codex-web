import { describe, expect, it } from "vitest";
import { MAGPIE_MODELS } from "../src/lib/magpie-models.generated";
import { DEFAULT_NEW_THREAD_MODEL as UI_DEFAULT_NEW_THREAD_MODEL } from "../src/lib/models";
import { ConfigIntentService, DEFAULT_INTENT_MODELS } from "./config-intent-service.mjs";
import {
  CodexGateway,
  DEFAULT_NEW_THREAD_MODEL as SERVER_DEFAULT_NEW_THREAD_MODEL,
  resolveDefaultNewThreadModel,
} from "./gateway.mjs";
import { GatewayStore } from "./store.mjs";
import { createModelAvailability, resolveModelCandidates } from "./magpie-model-fallback.mjs";
import { DEFAULT_AI_COMPLETE_MODELS, PromptSuggestService } from "./prompt-suggest-service.mjs";

const API_URL = "http://127.0.0.1:3425/v1/chat/completions";
const catalog = new Map(MAGPIE_MODELS.map((entry) => [entry.id, entry]));

function recordingFetch(respond) {
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    return respond(body);
  };
  return { bodies, fetchImpl };
}

const ok = (content) => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content } }] }),
});
const fail = (status) => ({ ok: false, status, json: async () => ({ error: { message: `HTTP ${status}` } }) });

describe("Magpie side-task models", () => {
  it.each([
    ["Tab completion", DEFAULT_AI_COMPLETE_MODELS],
    ["config intent", DEFAULT_INTENT_MODELS],
  ])("%s defaults are served by Magpie with a supported effort", (_name, defaults) => {
    expect(defaults.length).toBeGreaterThan(1);
    for (const candidate of defaults) {
      const entry = catalog.get(candidate.model);
      expect(entry, `${candidate.model} is not in magpie-models.generated.ts; pick another default`).toBeDefined();
      if (candidate.reasoningEffort) expect(entry.efforts).toContain(candidate.reasoningEffort);
    }
  });

  it("lets env override the candidate list", () => {
    expect(resolveModelCandidates(DEFAULT_AI_COMPLETE_MODELS, " a/x , b/y ", "none")).toEqual([
      { model: "a/x", reasoningEffort: "none", timeoutMs: null },
      { model: "b/y", reasoningEffort: "none", timeoutMs: null },
    ]);
    expect(resolveModelCandidates(DEFAULT_AI_COMPLETE_MODELS, " ", undefined)).toEqual(
      DEFAULT_AI_COMPLETE_MODELS.map((candidate) => ({ ...candidate })),
    );
  });

  it("skips a delisted model until its TTL runs out", () => {
    let now = 0;
    const availability = createModelAvailability({ ttlMs: 1000, now: () => now });
    const candidates = [
      { model: "a", reasoningEffort: null },
      { model: "b", reasoningEffort: null },
    ];
    availability.markUnavailable("a");
    expect(availability.pick(candidates).map((c) => c.model)).toEqual(["b"]);
    availability.markUnavailable("b");
    // Everything is down: retry all rather than giving up for the whole TTL.
    expect(availability.pick(candidates).map((c) => c.model)).toEqual(["a", "b"]);
    now = 1000;
    expect(availability.isAvailable("a")).toBe(true);
  });

  it("Tab completion falls through a delisted model and remembers it", async () => {
    const [first, second] = DEFAULT_AI_COMPLETE_MODELS;
    const { bodies, fetchImpl } = recordingFetch((body) => (body.model === first.model ? fail(404) : ok("补充单元测试")));
    const service = new PromptSuggestService({ env: { CODEX_AUTOCOMPLETE_API_URL: API_URL }, fetchImpl });

    const result = await service.completePrompt({ prefix: "给这个模块" });
    expect(result).toMatchObject({ suffix: "补充单元测试", model: second.model, cached: false });
    expect(bodies.map((body) => [body.model, body.reasoning_effort ?? null])).toEqual([
      [first.model, first.reasoningEffort],
      [second.model, second.reasoningEffort],
    ]);

    await service.completePrompt({ prefix: "帮我把这个函数" });
    expect(bodies.slice(2).map((body) => body.model)).toEqual([second.model]);

    const cached = await service.completePrompt({ prefix: "给这个模块" });
    expect(cached).toMatchObject({ suffix: "补充单元测试", model: second.model, cached: true });
  });

  it("Tab completion does not burn through fallbacks on a failing model", async () => {
    const { bodies, fetchImpl } = recordingFetch(() => fail(500));
    const service = new PromptSuggestService({ env: { CODEX_AUTOCOMPLETE_API_URL: API_URL }, fetchImpl });
    const result = await service.completePrompt({ prefix: "给这个模块" });
    expect(result.suffix).toBe("");
    expect(bodies).toHaveLength(1);
  });

  it("Tab completion falls through a timeout and parks a model after two in a row", async () => {
    const [first, second] = DEFAULT_AI_COMPLETE_MODELS;
    const { bodies, fetchImpl } = recordingFetch((body) => {
      if (body.model === first.model) throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      return ok("补充单元测试");
    });
    const service = new PromptSuggestService({ env: { CODEX_AUTOCOMPLETE_API_URL: API_URL }, fetchImpl });
    for (const prefix of ["给这个模块", "帮我把这个函数", "检查一下这个组件"]) {
      expect(await service.completePrompt({ prefix })).toMatchObject({ suffix: "补充单元测试", model: second.model });
    }
    expect(bodies.map((body) => body.model)).toEqual([
      first.model,
      second.model,
      first.model,
      second.model,
      second.model,
    ]);
  });

  it("Tab completion stops trying fallbacks once the budget is spent", async () => {
    const { bodies, fetchImpl } = recordingFetch(() => {
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    });
    const service = new PromptSuggestService({ env: { CODEX_AUTOCOMPLETE_API_URL: API_URL }, fetchImpl, aiBudgetMs: 50 });
    expect((await service.completePrompt({ prefix: "给这个模块" })).suffix).toBe("");
    expect(bodies).toHaveLength(1);
  });

  it("parks a model only after consecutive timeouts", () => {
    let now = 0;
    const availability = createModelAvailability({ slowTtlMs: 1000, now: () => now });
    availability.recordTimeout("m");
    availability.recordSuccess("m");
    availability.recordTimeout("m");
    expect(availability.isAvailable("m")).toBe(true);
    availability.recordTimeout("m");
    expect(availability.isAvailable("m")).toBe(false);
    now = 1000;
    expect(availability.isAvailable("m")).toBe(true);
  });

  it("fast primaries time out sooner than the slower fallback", () => {
    for (const defaults of [DEFAULT_AI_COMPLETE_MODELS, DEFAULT_INTENT_MODELS]) {
      expect(defaults.every((c) => typeof c.timeoutMs === "number" && c.timeoutMs > 0)).toBe(true);
      expect(defaults[0].timeoutMs).toBeLessThan(defaults.at(-1).timeoutMs);
    }
  });

  it("config intent falls through a delisted model", async () => {
    const [first, second] = DEFAULT_INTENT_MODELS;
    const reply = JSON.stringify({
      summary: "禁止执行 rm -rf",
      config: {
        name: "禁止 rm -rf",
        scope: "all",
        method: "*",
        commandRegex: "rm -rf",
        cwdPrefix: null,
        action: "deny",
        priority: 10,
      },
    });
    const { bodies, fetchImpl } = recordingFetch((body) => (body.model === first.model ? fail(404) : ok(reply)));
    const service = new ConfigIntentService({ env: { CODEX_INTENT_API_URL: API_URL }, fetchImpl });
    const result = await service.parseIntent({ target: "policy", text: "禁止执行 rm -rf" });
    expect(result.source).toBe("llm");
    expect(bodies.map((body) => body.model)).toEqual([first.model, second.model]);
  });
});

describe("Default new-thread model consistency", () => {
  it("keeps server and UI default new-thread models identical and served by Magpie", () => {
    expect(SERVER_DEFAULT_NEW_THREAD_MODEL).toBe("gemini-web/gemini-4-hydrogen");
    expect(UI_DEFAULT_NEW_THREAD_MODEL).toBe(SERVER_DEFAULT_NEW_THREAD_MODEL);
    const entry = catalog.get(SERVER_DEFAULT_NEW_THREAD_MODEL);
    expect(entry, `${SERVER_DEFAULT_NEW_THREAD_MODEL} must exist in magpie-models.generated.ts`).toBeDefined();
    expect(entry.efforts.length).toBeGreaterThan(0);
  });

  it("supports CODEX_WEB_DEFAULT_MODEL override and falls back when unset or blank", () => {
    expect(resolveDefaultNewThreadModel({})).toBe(SERVER_DEFAULT_NEW_THREAD_MODEL);
    expect(resolveDefaultNewThreadModel({ CODEX_WEB_DEFAULT_MODEL: "   " })).toBe(SERVER_DEFAULT_NEW_THREAD_MODEL);
    expect(resolveDefaultNewThreadModel({ CODEX_WEB_DEFAULT_MODEL: " auto/gpt-6-luna " })).toBe("auto/gpt-6-luna");
  });

  it("injects defaultNewThreadModel on thread/start when model is omitted and preserves explicit model", async () => {
    const requests = [];
    const engine = {
      async start() {},
      async stop() {},
      getStatus() {
        return { state: "ready", runtime: null, initResult: null, capabilities: null, reconnectAttempts: 0, lastError: null };
      },
      getCapabilities() {
        return null;
      },
      async request(method, params) {
        requests.push({ method, params });
        return { thread: { id: `thread-${requests.length}` }, model: params?.model ?? null };
      },
      notify() {},
      respondToServerRequest() {},
      onNotification() { return () => {}; },
      onServerRequest() { return () => {}; },
      onStatusChange() { return () => {}; },
    };
    const store = new GatewayStore(":memory:");
    const gateway = new CodexGateway({ engine, store, env: {}, enableDesktopNotifications: false });
    try {
      await gateway.executeTrackedClientRequest("thread/start", {});
      await gateway.executeTrackedClientRequest("thread/start", { model: "auto/gpt-6-luna" });
      expect(requests[0]).toEqual({
        method: "thread/start",
        params: { model: SERVER_DEFAULT_NEW_THREAD_MODEL },
      });
      expect(requests[1]).toEqual({
        method: "thread/start",
        params: { model: "auto/gpt-6-luna" },
      });
      expect(gateway.getStatusSummary().defaultNewThreadModel).toBe(SERVER_DEFAULT_NEW_THREAD_MODEL);
    } finally {
      await gateway.stop();
    }
  });
});
