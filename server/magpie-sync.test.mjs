import { describe, expect, it, vi } from "vitest";
import {
  MAGPIE_SYNC_DEFAULTS,
  MAGPIE_SYNC_LOG_LIMIT,
  migrateMagpieSyncConfig,
  validateMagpieSyncPatch,
} from "./magpie-sync-config.mjs";
import { MagpieSyncService } from "./magpie-sync-service.mjs";
import { CodexGateway } from "./gateway.mjs";
import { GatewayStore } from "./store.mjs";

const BASE = "http://127.0.0.1:3425";
const NO_HOME = "/nonexistent-home-for-magpie-sync-tests";

function memoryStore() {
  const data = new Map();
  return {
    getSetting: (key, fallback = null) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    setSetting: (key, value) => data.set(key, structuredClone(value)),
  };
}

function listing(ids) {
  return {
    data: ids.map((id) => ({
      id,
      display_name: id,
      reasoning: true,
      reasoning_levels: ["high"],
      modalities: { input: ["text"], output: ["text"] },
    })),
  };
}

function fetchReturning(getBody, { ok = true, status = 200 } = {}) {
  return vi.fn(async () => ({ ok, status, json: async () => getBody() }));
}

function service(options = {}) {
  return new MagpieSyncService({ store: memoryStore(), env: {}, homeDir: NO_HOME, ...options });
}

describe("magpie sync config", () => {
  it("defaults keep the current behaviour", () => {
    expect(MAGPIE_SYNC_DEFAULTS).toEqual({
      version: 1,
      enabled: true,
      gatewayUrl: "",
      intervalMinutes: 30,
      defaultModel: "gemini-web/gemini-4-hydrogen",
    });
  });

  it("reports every invalid field", () => {
    const { config, errors } = validateMagpieSyncPatch(MAGPIE_SYNC_DEFAULTS, {
      enabled: "yes",
      gatewayUrl: "ftp://example.com",
      intervalMinutes: 1.5,
      defaultModel: "  ",
    });
    expect(config).toBeNull();
    expect(errors.map((entry) => entry.field)).toEqual(["enabled", "gatewayUrl", "intervalMinutes", "defaultModel"]);
  });

  it("normalizes valid input and rejects a default model missing from the catalog", () => {
    const ok = validateMagpieSyncPatch(MAGPIE_SYNC_DEFAULTS, { gatewayUrl: ` ${BASE}/ `, intervalMinutes: 0 });
    expect(ok.config).toMatchObject({ gatewayUrl: BASE, intervalMinutes: 0 });
    const missing = validateMagpieSyncPatch(
      MAGPIE_SYNC_DEFAULTS,
      { defaultModel: "auto/gone" },
      { knownModelIds: new Set(["auto/a"]) },
    );
    expect(missing.errors).toEqual([expect.objectContaining({ field: "defaultModel" })]);
  });

  it("seeds a first boot from the legacy env vars", () => {
    expect(
      migrateMagpieSyncConfig(null, {
        MAGPIE_GATEWAY_URL: "http://10.0.0.2:9000/",
        CODEX_WEB_DEFAULT_MODEL: "auto/gpt-6-luna",
      }),
    ).toEqual({
      config: { ...MAGPIE_SYNC_DEFAULTS, gatewayUrl: "http://10.0.0.2:9000", defaultModel: "auto/gpt-6-luna" },
      migrated: "env",
    });
    expect(migrateMagpieSyncConfig(null, {}).config).toEqual(MAGPIE_SYNC_DEFAULTS);
  });

  it("migrates an old or damaged config field by field", () => {
    const { config, migrated } = migrateMagpieSyncConfig({ enabled: false, intervalMinutes: -5, extra: 1 }, {});
    expect(migrated).toBe("schema");
    expect(config).toEqual({ ...MAGPIE_SYNC_DEFAULTS, enabled: false });
    expect(migrateMagpieSyncConfig({ ...MAGPIE_SYNC_DEFAULTS }, {}).migrated).toBeNull();
  });
});

describe("MagpieSyncService", () => {
  it("migrates once; later boots ignore the env var", () => {
    const store = memoryStore();
    new MagpieSyncService({ store, env: { CODEX_WEB_DEFAULT_MODEL: "auto/gpt-6-luna" }, homeDir: NO_HOME });
    const again = new MagpieSyncService({ store, env: { CODEX_WEB_DEFAULT_MODEL: "cursor/auto" }, homeDir: NO_HOME });
    expect(again.getConfig().defaultModel).toBe("auto/gpt-6-luna");
    expect(again.getState().log.map((entry) => entry.kind)).toEqual(["migrate"]);
  });

  it("syncs the catalog, diffs it, logs changes and survives a restart", async () => {
    const store = memoryStore();
    let ids = ["auto/a", "auto/b"];
    const fetchImpl = fetchReturning(() => listing(ids));
    const svc = new MagpieSyncService({ store, env: { MAGPIE_GATEWAY_URL: BASE }, fetchImpl, homeDir: NO_HOME });
    await svc.syncNow();
    expect(fetchImpl).toHaveBeenCalledWith(`${BASE}/v1/models`, expect.any(Object));
    expect(svc.getState().status).toMatchObject({ modelCount: 2, lastError: null, syncing: false });

    ids = ["auto/b", "auto/c"];
    const state = await svc.syncNow();
    expect(state.catalog).toMatchObject({ added: ["auto/c"], removed: ["auto/a"] });
    expect(state.log[0]).toMatchObject({ kind: "sync", added: ["auto/c"], removed: ["auto/a"] });

    const restarted = new MagpieSyncService({ store, env: {}, homeDir: NO_HOME });
    expect(restarted.getState().catalog.models.map((model) => model.id)).toEqual(["auto/b", "auto/c"]);
  });

  it("keeps the last catalog when Magpie fails or returns nothing", async () => {
    let body = listing(["auto/a"]);
    const svc = service({ env: { MAGPIE_GATEWAY_URL: BASE }, fetchImpl: fetchReturning(() => body) });
    await svc.syncNow();
    body = { data: [] };
    const state = await svc.syncNow({ actor: "manual" });
    expect(state.status.lastError).toMatch(/没有返回对话模型/);
    expect(state.catalog.models.map((model) => model.id)).toEqual(["auto/a"]);
    expect(state.log[0]).toMatchObject({ kind: "sync", error: expect.any(String) });
  });

  it("explains a missing gateway and refuses to sync while disabled", async () => {
    const svc = service({ fetchImpl: fetchReturning(() => listing(["auto/a"])) });
    expect((await svc.syncNow()).status.lastError).toMatch(/找不到 Magpie 网关/);
    await svc.update({ enabled: false });
    await expect(svc.syncNow()).rejects.toMatchObject({ statusCode: 409 });
  });

  it("applies saved changes at once and logs them", async () => {
    const onChange = vi.fn();
    const svc = service({ onChange });
    await expect(svc.update({ intervalMinutes: 5000 })).rejects.toMatchObject({ statusCode: 400 });
    const state = await svc.update({ defaultModel: "auto/gpt-6-luna", intervalMinutes: 10 });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ defaultModel: "auto/gpt-6-luna", intervalMinutes: 10 }),
      expect.objectContaining({ defaultModel: "gemini-web/gemini-4-hydrogen" }),
    );
    expect(state.log[0]).toMatchObject({
      kind: "config",
      changes: [
        { field: "intervalMinutes", from: 30, to: 10 },
        { field: "defaultModel", from: "gemini-web/gemini-4-hydrogen", to: "auto/gpt-6-luna" },
      ],
    });
  });

  it("syncs right away when the gateway address changes", async () => {
    const fetchImpl = fetchReturning(() => listing(["auto/a"]));
    const state = await service({ fetchImpl }).update({ gatewayUrl: BASE });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(state.status.modelCount).toBe(1);
  });

  it("keeps the newest 50 log entries", async () => {
    const svc = service();
    for (let minutes = 1; minutes <= 60; minutes += 1) await svc.update({ intervalMinutes: minutes });
    const { log } = svc.getState();
    expect(log).toHaveLength(MAGPIE_SYNC_LOG_LIMIT);
    expect(log[0].changes[0].to).toBe(60);
  });
});

describe("default model flicker", () => {
  it("counts the default as missing only after two syncs in a row and swaps in a stand-in meanwhile", async () => {
    const HYDROGEN = "gemini-web/gemini-4-hydrogen";
    const VIA_AUTO = "auto/gemini-4-hydrogen";
    const full = [HYDROGEN, VIA_AUTO, "gcp-ai/gemini-4-hydrogen"];
    const thin = [VIA_AUTO, "gcp-ai/gemini-4-hydrogen"];
    let ids = full;
    const store = memoryStore();
    const fetchImpl = fetchReturning(() => listing(ids));
    const svc = new MagpieSyncService({ store, env: { MAGPIE_GATEWAY_URL: BASE }, fetchImpl, homeDir: NO_HOME });

    expect((await svc.syncNow()).status).toMatchObject({ defaultModelMissing: false, effectiveDefaultModel: HYDROGEN });
    ids = thin;
    expect((await svc.syncNow()).status).toMatchObject({ defaultModelMissing: false, effectiveDefaultModel: VIA_AUTO });
    ids = full;
    expect((await svc.syncNow()).status).toMatchObject({ defaultModelMissing: false, effectiveDefaultModel: HYDROGEN });
    ids = thin;
    await svc.syncNow();
    expect((await svc.syncNow()).status).toMatchObject({ defaultModelMissing: true, effectiveDefaultModel: VIA_AUTO });

    // After a restart the stored catalog counts as one miss: the first sync confirms it.
    const restarted = new MagpieSyncService({ store, env: { MAGPIE_GATEWAY_URL: BASE }, fetchImpl, homeDir: NO_HOME });
    expect(restarted.getState().status.defaultModelMissing).toBe(false);
    expect((await restarted.syncNow()).status.defaultModelMissing).toBe(true);
  });
});

describe("gateway wiring", () => {
  it("a saved default model applies to new threads, triggers and channels at once", async () => {
    const engine = {
      getStatus: () => ({ state: "ready", runtime: null, capabilities: null, reconnectAttempts: 0, lastError: null }),
      getCapabilities: () => null,
      request: async () => ({}),
      start: async () => {},
      stop: async () => {},
      onNotification: () => () => {},
      onServerRequest: () => () => {},
      onStatusChange: () => () => {},
    };
    const store = new GatewayStore(":memory:");
    const gateway = new CodexGateway({ engine, store, env: {}, enableDesktopNotifications: false });
    try {
      expect(gateway.defaultNewThreadModel).toBe("gemini-web/gemini-4-hydrogen");
      await gateway.magpieSync.update({ defaultModel: "auto/gpt-6-luna" });
      expect(gateway.defaultNewThreadModel).toBe("auto/gpt-6-luna");
      expect(gateway.triggerEngine.defaultModel).toBe("auto/gpt-6-luna");
      expect(gateway.getStatusSummary().defaultNewThreadModel).toBe("auto/gpt-6-luna");
    } finally {
      await gateway.stop();
    }
  });

  it("new threads, triggers and channels use a stand-in while the catalog does not list the default", async () => {
    const HYDROGEN = "gemini-web/gemini-4-hydrogen";
    const requests = [];
    const engine = {
      getStatus: () => ({ state: "ready", runtime: null, capabilities: null, reconnectAttempts: 0, lastError: null }),
      getCapabilities: () => null,
      request: async (method, params) => {
        requests.push({ method, params });
        return { thread: { id: `thread-${requests.length}` } };
      },
      start: async () => {},
      stop: async () => {},
      onNotification: () => () => {},
      onServerRequest: () => () => {},
      onStatusChange: () => () => {},
    };
    const store = new GatewayStore(":memory:");
    const gateway = new CodexGateway({ engine, store, env: {}, enableDesktopNotifications: false });
    try {
      gateway.magpieSync.catalog = {
        models: [{ id: "auto/gemini-4-hydrogen", efforts: ["low"] }],
        groups: [],
        syncedAt: 1,
        added: [],
        removed: [],
      };
      await gateway.executeTrackedClientRequest("thread/start", {});
      expect(requests.find((entry) => entry.method === "thread/start")?.params.model).toBe("auto/gemini-4-hydrogen");
      expect(gateway.defaultNewThreadModel).toBe(HYDROGEN);
      expect(gateway.effectiveNewThreadModel()).toBe("auto/gemini-4-hydrogen");
      expect(gateway.triggerEngine.resolveModel(HYDROGEN)).toBe("auto/gemini-4-hydrogen");
      expect(gateway.getStatusSummary()).toMatchObject({
        defaultNewThreadModel: HYDROGEN,
        effectiveNewThreadModel: "auto/gemini-4-hydrogen",
      });
    } finally {
      await gateway.stop();
    }
  });
});
