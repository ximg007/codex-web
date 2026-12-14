import { buildCatalog, detectMagpieGatewayUrl } from "./magpie-catalog.mjs";
import { resolveEffectiveModel } from "./magpie-model-fallback.mjs";
import {
  MAGPIE_SYNC_CATALOG_KEY,
  MAGPIE_SYNC_DEFAULTS,
  MAGPIE_SYNC_LOG_KEY,
  MAGPIE_SYNC_LOG_LIMIT,
  MAGPIE_SYNC_SETTING_KEY,
  diffMagpieSyncConfig,
  migrateMagpieSyncConfig,
  validateMagpieSyncPatch,
} from "./magpie-sync-config.mjs";

const FETCH_TIMEOUT_MS = 10_000;
/** Syncs in a row a model must be absent before it counts as delisted: the Magpie list flickers. */
export const MISSING_CONFIRM_SYNCS = 2;

function idsOf(models) {
  return models.map((model) => model.id);
}

function readCatalog(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.models) || raw.models.length === 0) return null;
  return {
    models: raw.models,
    groups: Array.isArray(raw.groups) ? raw.groups : [],
    syncedAt: typeof raw.syncedAt === "number" ? raw.syncedAt : null,
    added: Array.isArray(raw.added) ? raw.added : [],
    removed: Array.isArray(raw.removed) ? raw.removed : [],
  };
}

/**
 * Runtime Magpie model sync (配置 → Magpie 模型同步).
 *
 * The settings, the last synced catalog and a 50-entry change log live in
 * gateway_settings. Saving applies at once: the timer is rescheduled and
 * `onChange` hands the new default model to the gateway.
 */
export class MagpieSyncService {
  constructor({
    store = null,
    env = process.env,
    fetchImpl = globalThis.fetch,
    homeDir,
    onChange = null,
    now = () => Date.now(),
    sideTaskModels = null,
  } = {}) {
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.homeDir = homeDir;
    this.onChange = onChange;
    this.now = now;
    // () => model ids Tab completion / config intent fall back through by default.
    this.sideTaskModels = sideTaskModels;
    this.lastSideTaskMissing = null;
    // Missing set seen on the previous sync; a set is only logged once it shows up twice in a row.
    this.pendingSideTaskMissing = null;
    this.memory = new Map();
    this.timer = null;
    this.started = false;
    this.inflight = null;
    this.lastError = null;

    const { config, migrated } = migrateMagpieSyncConfig(this.read(MAGPIE_SYNC_SETTING_KEY), env);
    this.config = config;
    if (migrated) {
      this.write(MAGPIE_SYNC_SETTING_KEY, config);
      this.appendLog({ kind: "migrate", from: migrated });
    }
    this.catalog = readCatalog(this.read(MAGPIE_SYNC_CATALOG_KEY));
    // A stored catalog without the default already counts as one miss, so the first sync after a restart can confirm it.
    this.defaultMissingStreak =
      this.catalog && !this.catalog.models.some((model) => model.id === this.config.defaultModel) ? 1 : 0;
  }

  read(key) {
    if (typeof this.store?.getSetting === "function") return this.store.getSetting(key, null);
    return this.memory.has(key) ? this.memory.get(key) : null;
  }

  write(key, value) {
    if (typeof this.store?.setSetting === "function") this.store.setSetting(key, value);
    else this.memory.set(key, value);
  }

  getConfig() {
    return { ...this.config };
  }

  /** `model` (default: the configured new-thread model), or a stand-in while the synced catalog does not list it. */
  getEffectiveModel(model = this.config.defaultModel) {
    if (!this.config.enabled || !this.catalog) return model;
    return resolveEffectiveModel(model, this.catalog.models);
  }

  getLog() {
    const log = this.read(MAGPIE_SYNC_LOG_KEY);
    return Array.isArray(log) ? log : [];
  }

  appendLog(entry) {
    this.write(MAGPIE_SYNC_LOG_KEY, [{ at: this.now(), ...entry }, ...this.getLog()].slice(0, MAGPIE_SYNC_LOG_LIMIT));
  }

  /** Configured address, else the one Magpie publishes in ~/.config/magpie/gateway.json. */
  resolveGatewayUrl() {
    return this.config.gatewayUrl || detectMagpieGatewayUrl(this.homeDir);
  }

  getState() {
    const catalog = this.catalog;
    return {
      config: this.getConfig(),
      defaults: { ...MAGPIE_SYNC_DEFAULTS },
      gatewayUrl: this.resolveGatewayUrl(),
      catalog,
      status: {
        syncing: this.inflight !== null,
        lastError: this.lastError,
        lastSyncAt: catalog?.syncedAt ?? null,
        modelCount: catalog?.models.length ?? 0,
        // Only after MISSING_CONFIRM_SYNCS syncs in a row; until then new threads quietly use the stand-in.
        defaultModelMissing: Boolean(this.config.enabled && catalog && this.defaultMissingStreak >= MISSING_CONFIRM_SYNCS),
        effectiveDefaultModel: this.getEffectiveModel(),
      },
      log: this.getLog(),
    };
  }

  async update(patch, { actor = "ui" } = {}) {
    const enabledNext = typeof patch?.enabled === "boolean" ? patch.enabled : this.config.enabled;
    const knownModelIds = enabledNext && this.catalog ? new Set(idsOf(this.catalog.models)) : null;
    const { config, errors } = validateMagpieSyncPatch(this.config, patch, { knownModelIds });
    if (!config) {
      const err = new Error(errors.map((entry) => entry.message).join("；"));
      err.statusCode = 400;
      err.fieldErrors = errors;
      throw err;
    }
    const changes = diffMagpieSyncConfig(this.config, config);
    if (changes.length === 0) return this.getState();
    const previous = this.config;
    this.config = config;
    if (changes.some((change) => change.field !== "intervalMinutes")) this.defaultMissingStreak = 0;
    this.write(MAGPIE_SYNC_SETTING_KEY, config);
    this.appendLog({ kind: "config", actor, changes });
    this.reschedule();
    this.onChange?.(this.getConfig(), previous);
    const sourceChanged = changes.some((change) => change.field === "enabled" || change.field === "gatewayUrl");
    if (config.enabled && sourceChanged) return this.syncNow({ actor });
    return this.getState();
  }

  async syncNow({ actor = "auto" } = {}) {
    if (!this.config.enabled) {
      const err = new Error("Magpie 同步已关闭，请先打开开关");
      err.statusCode = 409;
      throw err;
    }
    if (!this.inflight) {
      this.inflight = this.runSync(actor).finally(() => {
        this.inflight = null;
      });
    }
    await this.inflight;
    return this.getState();
  }

  async runSync(actor) {
    const base = this.resolveGatewayUrl();
    try {
      if (!base) throw new Error("找不到 Magpie 网关：请确认 Magpie 已启动，或填写网关地址");
      const url = `${base}/v1/models`;
      const response = await this.fetchImpl(url, {
        headers: { Authorization: "Bearer magpie" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`GET ${url} 返回 HTTP ${response.status}`);
      const { models, groups } = buildCatalog(await response.json());
      if (models.length === 0) throw new Error("Magpie 没有返回对话模型，已保留上次的目录");
      const before = new Set(this.catalog ? idsOf(this.catalog.models) : []);
      const after = new Set(idsOf(models));
      const initial = before.size === 0;
      const added = initial ? [] : [...after].filter((id) => !before.has(id));
      const removed = initial ? [] : [...before].filter((id) => !after.has(id));
      this.catalog = { models, groups, syncedAt: this.now(), added, removed };
      this.write(MAGPIE_SYNC_CATALOG_KEY, this.catalog);
      this.lastError = null;
      this.defaultMissingStreak = after.has(this.config.defaultModel) ? 0 : this.defaultMissingStreak + 1;
      if (initial || added.length > 0 || removed.length > 0 || actor !== "auto") {
        this.appendLog({
          kind: "sync",
          actor,
          modelCount: models.length,
          ...(initial ? { initial: true } : { added, removed }),
        });
      }
      this.checkSideTaskModels(after, actor);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message !== this.lastError || actor !== "auto") this.appendLog({ kind: "sync", actor, error: message });
      this.lastError = message;
    }
  }

  /**
   * Logs (once per change) the side-task default models the catalog no longer
   * lists, so a delisting no longer disables Tab completion without a trace.
   * A set is only logged once two syncs in a row agree, so a model that drops
   * out of the list for a single sync stays quiet. The services still work:
   * they auto-pick fast models from the catalog.
   */
  checkSideTaskModels(liveIds, actor) {
    let watched = [];
    try {
      watched = typeof this.sideTaskModels === "function" ? (this.sideTaskModels() ?? []) : [];
    } catch {
      watched = [];
    }
    const missing = [...new Set(watched)].filter((id) => !liveIds.has(id)).sort();
    const key = missing.join(",");
    const confirmed = key === this.pendingSideTaskMissing;
    this.pendingSideTaskMissing = key;
    if (!confirmed || key === this.lastSideTaskMissing) return;
    this.lastSideTaskMissing = key;
    if (missing.length > 0) this.appendLog({ kind: "side_task", actor, missing });
  }

  reschedule() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!this.started || !this.config.enabled || this.config.intervalMinutes === 0) return;
    this.timer = setInterval(() => {
      void this.syncNow().catch(() => {});
    }, this.config.intervalMinutes * 60_000);
    this.timer.unref?.();
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.reschedule();
    if (this.config.enabled) void this.syncNow().catch(() => {});
  }

  stop() {
    this.started = false;
    this.reschedule();
  }
}
