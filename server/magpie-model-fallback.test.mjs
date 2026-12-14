import { describe, expect, it } from "vitest";
import LIVE_CATALOG from "./fixtures/magpie-catalog-2026-12-14.json";
import { MAGPIE_MODELS } from "../src/lib/magpie-models.generated";
import { DEFAULT_NEW_THREAD_MODEL as UI_DEFAULT_NEW_THREAD_MODEL } from "../src/lib/models";
import { ConfigIntentService, DEFAULT_INTENT_MODELS } from "./config-intent-service.mjs";
import {
  CodexGateway,
  DEFAULT_NEW_THREAD_MODEL as SERVER_DEFAULT_NEW_THREAD_MODEL,
  resolveDefaultNewThreadModel,
} from "./gateway.mjs";
import { GatewayStore } from "./store.mjs";
import {
  createModelAvailability,
  isReasoningExhausted,
  resolveEffectiveModel,
  resolveLiveCandidates,
  resolveModelCandidates,
} from "./magpie-model-fallback.mjs";
import { MagpieSyncService } from "./magpie-sync-service.mjs";
import { DEFAULT_AI_COMPLETE_MODELS, PromptSuggestService } from "./prompt-suggest-service.mjs";

const API_URL = "http://127.0.0.1:3425/v1/chat/completions";
const catalog = new Map(MAGPIE_MODELS.map((entry) => [entry.id, entry]));
// Live Magpie catalog right after the 2026-12-14 delisting. The bundled
// snapshot still lists the delisted models, and the live list changed between
// reads minutes apart, so side-task defaults are pinned to this recording.
const liveCatalog = new Map(LIVE_CATALOG.models.map((entry) => [entry.id, entry]));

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
  ])("%s defaults are served by the live Magpie catalog with a supported effort", (_name, defaults) => {
    expect(defaults.length).toBeGreaterThan(1);
    for (const candidate of defaults) {
      const entry = liveCatalog.get(candidate.model);
      expect(entry, `${candidate.model} is not in the live catalog fixture; pick another default`).toBeDefined();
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

const exhausted = () => ({
  ok: true,
  status: 200,
  json: async () => ({
    choices: [{ finish_reason: "length", message: { content: null, reasoning_content: "我们需要回答用户" } }],
    usage: { completion_tokens_details: { reasoning_tokens: 80 } },
  }),
});

describe("Live catalog candidates", () => {
  const defaults = [
    { model: "a/gone-flash", reasoningEffort: null, timeoutMs: 1000 },
    { model: "b/kept-flash-lite", reasoningEffort: "none", timeoutMs: 1000 },
    { model: "c/kept-glm", reasoningEffort: "low", timeoutMs: 2000 },
  ];

  it("passes the defaults through without a catalog", () => {
    expect(resolveLiveCandidates(defaults, null)).toBe(defaults);
    expect(resolveLiveCandidates(defaults, [])).toBe(defaults);
  });

  it("drops delisted defaults and fits efforts to what the catalog accepts", () => {
    const live = resolveLiveCandidates(defaults, [
      { id: "b/kept-flash-lite", efforts: ["minimal", "low"] },
      { id: "c/kept-glm", efforts: ["low", "high"] },
      { id: "d/other-flash", efforts: [] },
    ]);
    expect(live).toEqual([
      { model: "b/kept-flash-lite", reasoningEffort: "minimal", timeoutMs: 1000 },
      { model: "c/kept-glm", reasoningEffort: "low", timeoutMs: 2000 },
    ]);
  });

  it("auto-picks fast catalog models when every default is delisted", () => {
    const live = resolveLiveCandidates(defaults, [
      { id: "x/big-pro", efforts: ["high"] },
      { id: "x/thing-flash-trial", efforts: [] },
      { id: "x/thing-fast", efforts: [] },
      { id: "x/thing-flash", efforts: ["low", "high"] },
      { id: "x/thing-flash-lite", efforts: ["none", "low"] },
    ]);
    expect(live.map((c) => [c.model, c.reasoningEffort])).toEqual([
      ["x/thing-flash-lite", "none"],
      ["x/thing-flash", "low"],
      ["x/thing-fast", null],
    ]);
  });

  it("tops up a lone surviving default with auto-picked models", () => {
    const live = resolveLiveCandidates(defaults, [
      { id: "c/kept-glm", efforts: ["low"] },
      { id: "x/thing-flash-lite", efforts: [] },
    ]);
    expect(live.map((c) => c.model)).toEqual(["c/kept-glm", "x/thing-flash-lite"]);
  });

  it("recognises an answer that is all reasoning", () => {
    expect(isReasoningExhausted({ choices: [{ finish_reason: "length", message: { content: null, reasoning_content: "x" } }] })).toBe(true);
    expect(isReasoningExhausted({ choices: [{ finish_reason: "length", message: { content: "补充" } }] })).toBe(false);
    expect(isReasoningExhausted({ choices: [{ finish_reason: "stop", message: { content: null, reasoning_content: "x" } }] })).toBe(false);
  });

  it("Tab completion only calls models the live catalog lists", async () => {
    const { bodies, fetchImpl } = recordingFetch(() => ok("补充单元测试"));
    const catalogModels = [
      { id: "x/thing-flash-lite", efforts: ["minimal"] },
      { id: "x/thing-fast", efforts: [] },
    ];
    const service = new PromptSuggestService({
      env: { CODEX_AUTOCOMPLETE_API_URL: API_URL },
      fetchImpl,
      getCatalogModels: () => catalogModels,
    });
    const result = await service.completePrompt({ prefix: "给这个模块" });
    expect(result).toMatchObject({ suffix: "补充单元测试", model: "x/thing-flash-lite" });
    expect(bodies[0]).toMatchObject({ model: "x/thing-flash-lite", reasoning_effort: "minimal" });
  });

  it("an env override skips catalog filtering", async () => {
    const { bodies, fetchImpl } = recordingFetch(() => ok("补充单元测试"));
    const service = new PromptSuggestService({
      env: { CODEX_AUTOCOMPLETE_API_URL: API_URL, CODEX_AUTOCOMPLETE_MODEL: "y/custom" },
      fetchImpl,
      getCatalogModels: () => [{ id: "x/thing-flash-lite", efforts: [] }],
    });
    await service.completePrompt({ prefix: "给这个模块" });
    expect(bodies.map((body) => body.model)).toEqual(["y/custom"]);
  });

  it.each([400, 405, 422])("Tab completion falls through HTTP %i", async (status) => {
    const [first, second] = DEFAULT_AI_COMPLETE_MODELS;
    const { bodies, fetchImpl } = recordingFetch((body) => (body.model === first.model ? fail(status) : ok("补充单元测试")));
    const service = new PromptSuggestService({ env: { CODEX_AUTOCOMPLETE_API_URL: API_URL }, fetchImpl });
    expect(await service.completePrompt({ prefix: "给这个模块" })).toMatchObject({ model: second.model });
    expect(bodies.map((body) => body.model)).toEqual([first.model, second.model]);
  });

  it("Tab completion falls through an answer that is all reasoning and parks the model", async () => {
    const [first, second] = DEFAULT_AI_COMPLETE_MODELS;
    const { bodies, fetchImpl } = recordingFetch((body) => (body.model === first.model ? exhausted() : ok("补充单元测试")));
    const service = new PromptSuggestService({ env: { CODEX_AUTOCOMPLETE_API_URL: API_URL }, fetchImpl });
    expect(await service.completePrompt({ prefix: "给这个模块" })).toMatchObject({ suffix: "补充单元测试", model: second.model });
    await service.completePrompt({ prefix: "帮我把这个函数" });
    expect(bodies.map((body) => body.model)).toEqual([first.model, second.model, second.model]);
  });

  it("config intent falls through HTTP 405 and an all-reasoning answer", async () => {
    const [first, second, third] = DEFAULT_INTENT_MODELS;
    const reply = JSON.stringify({
      summary: "禁止执行 rm -rf",
      config: { name: "禁止 rm -rf", scope: "all", method: "*", commandRegex: "rm -rf", cwdPrefix: null, action: "deny", priority: 10 },
    });
    const { bodies, fetchImpl } = recordingFetch((body) =>
      body.model === first.model ? fail(405) : body.model === second.model ? exhausted() : ok(reply),
    );
    const service = new ConfigIntentService({ env: { CODEX_INTENT_API_URL: API_URL }, fetchImpl });
    const result = await service.parseIntent({ target: "policy", text: "禁止执行 rm -rf" });
    expect(result.source).toBe("llm");
    expect(bodies.map((body) => body.model)).toEqual([first.model, second.model, third.model]);
  });
});

describe("Magpie sync side-task watch", () => {
  it("logs delisted side-task defaults once per change", async () => {
    let ids = ["a/one", "b/two"];
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ data: ids.map((id) => ({ id })) }) });
    const sync = new MagpieSyncService({
      env: {},
      fetchImpl,
      homeDir: "/nonexistent",
      sideTaskModels: () => ["a/one", "c/three"],
    });
    sync.config = { ...sync.config, enabled: true, gatewayUrl: "http://127.0.0.1:9" };
    const sideLogs = () => sync.getLog().filter((entry) => entry.kind === "side_task");

    await sync.syncNow({ actor: "manual" });
    await sync.syncNow({ actor: "manual" });
    expect(sideLogs()).toHaveLength(1);
    expect(sideLogs()[0]).toMatchObject({ missing: ["c/three"] });

    ids = ["b/two"];
    await sync.syncNow({ actor: "manual" });
    expect(sideLogs()).toHaveLength(1);
    await sync.syncNow({ actor: "manual" });
    expect(sideLogs()).toHaveLength(2);
    expect(sideLogs()[0]).toMatchObject({ missing: ["a/one", "c/three"] });
  });

  it("ignores a side-task default that drops out for a single sync", async () => {
    let ids = ["a/one", "b/two"];
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ data: ids.map((id) => ({ id })) }) });
    const sync = new MagpieSyncService({ env: {}, fetchImpl, homeDir: "/nonexistent", sideTaskModels: () => ["a/one"] });
    sync.config = { ...sync.config, enabled: true, gatewayUrl: "http://127.0.0.1:9" };
    for (const next of [["a/one"], ["b/two"], ["a/one"], ["b/two"], ["a/one"]]) {
      ids = next;
      await sync.syncNow({ actor: "manual" });
    }
    expect(sync.getLog().filter((entry) => entry.kind === "side_task")).toHaveLength(0);
  });
});

describe("New-thread stand-in model", () => {
  const HYDROGEN = "gemini-web/gemini-4-hydrogen";
  const entry = (id, efforts = ["low", "high"]) => ({ id, efforts });

  it("keeps a listed model and passes through without a catalog", () => {
    expect(resolveEffectiveModel(HYDROGEN, [entry(HYDROGEN)])).toBe(HYDROGEN);
    expect(resolveEffectiveModel(HYDROGEN, null)).toBe(HYDROGEN);
    expect(resolveEffectiveModel(HYDROGEN, [])).toBe(HYDROGEN);
  });

  it("prefers the same model via auto/, then another group, never gcp-ai", () => {
    const listed = [entry("gcp-ai/gemini-4-hydrogen"), entry("cursor/gemini-4-hydrogen"), entry("auto/gemini-4-hydrogen")];
    expect(resolveEffectiveModel(HYDROGEN, listed)).toBe("auto/gemini-4-hydrogen");
    expect(resolveEffectiveModel(HYDROGEN, listed.slice(0, 2))).toBe("cursor/gemini-4-hydrogen");
  });

  it("falls back to a fast model with reasoning levels when no same-name model is usable", () => {
    const listed = [
      entry("gcp-ai/gemini-4-hydrogen"),
      entry("x/big-model"),
      entry("y/tiny-flash", []),
      entry("kimi-chat/kimi-k28-instant"),
    ];
    expect(resolveEffectiveModel(HYDROGEN, listed)).toBe("kimi-chat/kimi-k28-instant");
  });

  it("never lands on gcp-ai/gemini-4-hydrogen with the recorded 12-14 catalog", () => {
    const picked = resolveEffectiveModel(HYDROGEN, LIVE_CATALOG.models);
    expect(picked).not.toBe("gcp-ai/gemini-4-hydrogen");
    expect(liveCatalog.get(picked)?.efforts?.length).toBeGreaterThan(0);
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
