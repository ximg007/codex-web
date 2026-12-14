/**
 * Schema, defaults, validation and migration for 配置 → Magpie 模型同步.
 * Stored as JSON in gateway_settings under MAGPIE_SYNC_SETTING_KEY.
 */
export const DEFAULT_NEW_THREAD_MODEL = "gemini-web/gemini-4-hydrogen";
export const MAGPIE_SYNC_CONFIG_VERSION = 1;
export const MAGPIE_SYNC_SETTING_KEY = "magpie_sync_config";
export const MAGPIE_SYNC_CATALOG_KEY = "magpie_sync_catalog";
export const MAGPIE_SYNC_LOG_KEY = "magpie_sync_log";
export const MAGPIE_SYNC_LOG_LIMIT = 50;
export const MAX_SYNC_INTERVAL_MINUTES = 1440;

/** Defaults match the behaviour before this setting existed. */
export const MAGPIE_SYNC_DEFAULTS = Object.freeze({
  version: MAGPIE_SYNC_CONFIG_VERSION,
  enabled: true,
  gatewayUrl: "",
  intervalMinutes: 30,
  defaultModel: DEFAULT_NEW_THREAD_MODEL,
});

const FIELDS = ["enabled", "gatewayUrl", "intervalMinutes", "defaultModel"];

const CHECKS = {
  enabled(value) {
    return typeof value === "boolean" ? { value } : { error: "同步开关须为 true 或 false" };
  },
  gatewayUrl(value) {
    if (typeof value !== "string") return { error: "网关地址须为字符串" };
    const trimmed = value.trim().replace(/\/+$/, "");
    if (!trimmed) return { value: "" };
    try {
      const url = new URL(trimmed);
      if (url.protocol === "http:" || url.protocol === "https:") return { value: trimmed };
    } catch {
      // fall through to the error below
    }
    return { error: "网关地址须以 http:// 或 https:// 开头，留空则自动检测" };
  },
  intervalMinutes(value) {
    return Number.isInteger(value) && value >= 0 && value <= MAX_SYNC_INTERVAL_MINUTES
      ? { value }
      : { error: `同步间隔须为 0–${MAX_SYNC_INTERVAL_MINUTES} 的整数分钟（0 = 仅手动同步）` };
  },
  defaultModel(value) {
    const id = typeof value === "string" ? value.trim() : "";
    if (!id) return { error: "默认模型不能为空" };
    if (/\s/.test(id) || id.length > 200) return { error: "默认模型 ID 不能含空格，且不超过 200 个字符" };
    return { value: id };
  },
};

/**
 * Apply a partial update onto `base`. Unknown keys are ignored. Returns
 * `{ config, errors }`; `config` is null when any field is invalid.
 * `knownModelIds` (the synced catalog) rejects a default model Magpie lacks.
 */
export function validateMagpieSyncPatch(base, patch, { knownModelIds = null } = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return { config: null, errors: [{ field: "", message: "配置须为 JSON 对象" }] };
  }
  const config = { ...base, version: MAGPIE_SYNC_CONFIG_VERSION };
  const errors = [];
  for (const field of FIELDS) {
    if (!Object.hasOwn(patch, field)) continue;
    const result = CHECKS[field](patch[field]);
    if ("error" in result) errors.push({ field, message: result.error });
    else config[field] = result.value;
  }
  if (
    Object.hasOwn(patch, "defaultModel") &&
    !errors.some((entry) => entry.field === "defaultModel") &&
    knownModelIds &&
    knownModelIds.size > 0 &&
    !knownModelIds.has(config.defaultModel)
  ) {
    errors.push({ field: "defaultModel", message: `${config.defaultModel} 不在当前 Magpie 模型目录中` });
  }
  return { config: errors.length > 0 ? null : config, errors };
}

/** Lenient read: each field falls back to its default when missing or invalid. */
export function normalizeMagpieSyncConfig(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const config = { ...MAGPIE_SYNC_DEFAULTS };
  for (const field of FIELDS) {
    if (!Object.hasOwn(source, field)) continue;
    const result = CHECKS[field](source[field]);
    if (!("error" in result)) config[field] = result.value;
  }
  return config;
}

/**
 * Stored value -> current schema.
 * - Nothing stored (existing deployments): seed from MAGPIE_GATEWAY_URL and
 *   CODEX_WEB_DEFAULT_MODEL. They are read this once; the UI owns them after.
 * - Older version or damaged fields: normalize field by field.
 * `migrated` is "env", "schema" or null when already current.
 */
export function migrateMagpieSyncConfig(stored, env = process.env) {
  if (stored == null) {
    const config = normalizeMagpieSyncConfig({
      gatewayUrl: env?.MAGPIE_GATEWAY_URL ?? "",
      defaultModel: env?.CODEX_WEB_DEFAULT_MODEL ?? "",
    });
    return { config, migrated: "env" };
  }
  const config = normalizeMagpieSyncConfig(stored);
  const current =
    stored?.version === MAGPIE_SYNC_CONFIG_VERSION && FIELDS.every((field) => stored[field] === config[field]);
  return { config, migrated: current ? null : "schema" };
}

/** Field-level differences for the change log. */
export function diffMagpieSyncConfig(previous, next) {
  return FIELDS.filter((field) => previous[field] !== next[field]).map((field) => ({
    field,
    from: previous[field],
    to: next[field],
  }));
}
