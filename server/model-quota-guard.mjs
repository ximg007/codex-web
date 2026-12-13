import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const MODEL_QUOTA_RULES_SETTING_KEY = "model_quota_rules";
export const EXPERIENTIAL_FREE_MODEL_ID = "experiential/gpt-6.3-astra:free";
export const EXPERIENTIAL_BARE_MODEL_ID = "gpt-6.3-astra:free";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Default strict free-tier hard caps for Experiential `gpt-6.3-astra:free`.
 * Official free tier limits: 500k in / 75k out per hour; 1.1M in / 225k out per day.
 * Hard caps sit at ~90% safety margin so in-flight turns never cross into paid usage.
 */
export const DEFAULT_MODEL_QUOTA_RULES = Object.freeze([
  Object.freeze({
    modelId: EXPERIENTIAL_FREE_MODEL_ID,
    aliases: [EXPERIENTIAL_BARE_MODEL_ID],
    provider: "experiential",
    displayName: "GPT-6.3 Astra (Free)",
    enabled: true,
    limits: Object.freeze({
      hourlyInputTokens: 450_000,
      hourlyOutputTokens: 67_500,
      dailyInputTokens: 990_000,
      dailyOutputTokens: 200_000,
    }),
    officialLimits: Object.freeze({
      hourlyInputTokens: 500_000,
      hourlyOutputTokens: 75_000,
      dailyInputTokens: 1_100_000,
      dailyOutputTokens: 225_000,
    }),
  }),
]);

export const EXPERIENTIAL_FREE_MODEL_CATALOG_ENTRY = Object.freeze({
  id: EXPERIENTIAL_FREE_MODEL_ID,
  model: EXPERIENTIAL_FREE_MODEL_ID,
  upgrade: null,
  upgradeInfo: null,
  availabilityNux: null,
  displayName: "GPT-6.3 Astra (Free)",
  description: "Experiential 免费通道（硬限额：450k in / 67.5k out 每小时；990k in / 200k out 每日）",
  modelSpecialty: null,
  hidden: false,
  supportedReasoningEfforts: [
    { reasoningEffort: "low", description: "低推理强度（更省输出额度）" },
    { reasoningEffort: "medium", description: "中等推理强度（默认平衡）" },
    { reasoningEffort: "high", description: "高推理强度" },
    { reasoningEffort: "xhigh", description: "极高推理强度" },
    { reasoningEffort: "max", description: "最大推理强度" },
  ],
  defaultReasoningEffort: "medium",
  inputModalities: ["text", "image"],
  supportsPersonality: false,
  multiAgentVersion: null,
  additionalSpeedTiers: [],
  serviceTiers: [],
  defaultServiceTier: null,
  availableAccessPrograms: null,
  isDefault: false,
});

function createHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function normalizePositiveLimit(raw, fieldName) {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    throw createHttpError(`${fieldName} must be a positive finite number or null`, 400);
  }
  return Math.floor(num);
}

function normalizeModelKey(modelId) {
  return typeof modelId === "string" ? modelId.trim().toLowerCase() : "";
}

function cloneRule(rule) {
  return {
    modelId: rule.modelId,
    aliases: Array.isArray(rule.aliases) ? [...rule.aliases] : [],
    provider: rule.provider || null,
    displayName: rule.displayName || rule.modelId,
    enabled: Boolean(rule.enabled),
    limits: {
      hourlyInputTokens: rule.limits?.hourlyInputTokens ?? null,
      hourlyOutputTokens: rule.limits?.hourlyOutputTokens ?? null,
      dailyInputTokens: rule.limits?.dailyInputTokens ?? null,
      dailyOutputTokens: rule.limits?.dailyOutputTokens ?? null,
    },
    officialLimits: rule.officialLimits
      ? {
          hourlyInputTokens: rule.officialLimits.hourlyInputTokens ?? null,
          hourlyOutputTokens: rule.officialLimits.hourlyOutputTokens ?? null,
          dailyInputTokens: rule.officialLimits.dailyInputTokens ?? null,
          dailyOutputTokens: rule.officialLimits.dailyOutputTokens ?? null,
        }
      : null,
  };
}

export function extractInFlightUsageTokens(usageParams) {
  if (!usageParams || typeof usageParams !== "object") {
    return { inputTokens: 0, outputTokens: 0 };
  }
  // Protocol cachedInputTokens and reasoningOutputTokens are subsets of input/output.
  // Magpie usage.jsonl stores cache_read separately and is summed in getQuotaStatus.
  const breakdown =
    usageParams.tokenUsage?.last ||
    usageParams.tokenUsage?.total ||
    usageParams.last ||
    usageParams.total ||
    usageParams;

  const inputRaw =
    breakdown?.inputTokens ??
    breakdown?.input_tokens ??
    breakdown?.promptTokens ??
    breakdown?.prompt_tokens ??
    0;
  const outputRaw =
    breakdown?.outputTokens ??
    breakdown?.output_tokens ??
    breakdown?.completionTokens ??
    breakdown?.completion_tokens ??
    0;

  const inputTokens = Number.isFinite(Number(inputRaw)) ? Math.max(0, Number(inputRaw)) : 0;
  const outputTokens = Number.isFinite(Number(outputRaw)) ? Math.max(0, Number(outputRaw)) : 0;

  return { inputTokens, outputTokens };
}

function entryMatchesRule(entry, rule) {
  if (!entry || typeof entry !== "object") return false;
  const ruleKeys = new Set(
    [rule.modelId, ...(Array.isArray(rule.aliases) ? rule.aliases : [])]
      .map(normalizeModelKey)
      .filter(Boolean),
  );
  const reqKey = normalizeModelKey(entry.req);
  const modelKey = normalizeModelKey(entry.model);
  if (reqKey && ruleKeys.has(reqKey)) return true;
  if (modelKey && ruleKeys.has(modelKey)) return true;
  if (rule.provider && normalizeModelKey(entry.provider) === normalizeModelKey(rule.provider)) {
    if (!modelKey || ruleKeys.has(modelKey)) {
      return true;
    }
  }
  return false;
}

function formatNum(value) {
  return Number(value || 0).toLocaleString("en-US");
}

function buildBreachReason(rule, breaches) {
  const summary = breaches
    .map(
      (item) =>
        `${item.window === "hourly" ? "每小时" : "每日"}${item.metric === "input" ? "输入" : "输出"}已用 ${formatNum(item.used)} / 上限 ${formatNum(item.limit)}`,
    )
    .join("；");
  return `模型 ${rule.modelId} 已触发免费额度硬保护（${summary}），已拦截请求以避免超出免费上限。`;
}

/**
 * ModelQuotaGuard: Rolling 1h / 24h input+output token hard quota guard backed by
 * Magpie's `usage.jsonl` plus live in-flight turn token telemetry.
 */
export class ModelQuotaGuard {
  constructor({
    store = null,
    usageLogPath = join(homedir(), ".config", "magpie", "usage.jsonl"),
    nowFn = () => Date.now(),
  } = {}) {
    this.store = store;
    this.usageLogPath = usageLogPath;
    this.nowFn = nowFn;
    this.cachedStatKey = null;
    this.cachedEntries = [];
  }

  listRules() {
    const map = new Map();
    for (const def of DEFAULT_MODEL_QUOTA_RULES) {
      map.set(normalizeModelKey(def.modelId), cloneRule(def));
    }
    const saved =
      this.store && typeof this.store.getSetting === "function"
        ? this.store.getSetting(MODEL_QUOTA_RULES_SETTING_KEY, null)
        : null;
    if (Array.isArray(saved)) {
      for (const item of saved) {
        if (!item || typeof item !== "object" || typeof item.modelId !== "string" || !item.modelId.trim()) {
          continue;
        }
        const key = normalizeModelKey(item.modelId);
        const existing = map.get(key);
        map.set(key, {
          ...(existing || cloneRule(item)),
          ...cloneRule(item),
          aliases:
            Array.isArray(item.aliases) && item.aliases.length > 0
              ? item.aliases.map(String)
              : existing?.aliases || [],
          officialLimits: item.officialLimits ?? existing?.officialLimits ?? null,
        });
      }
    }
    return Array.from(map.values());
  }

  upsertRule(input = {}) {
    if (!input || typeof input !== "object") {
      throw createHttpError("Model quota rule payload must be an object", 400);
    }
    const modelId = typeof input.modelId === "string" ? input.modelId.trim() : "";
    if (!modelId) {
      throw createHttpError("modelId is required", 400);
    }
    const rules = this.listRules();
    const targetKey = normalizeModelKey(modelId);
    const existing = rules.find((rule) => normalizeModelKey(rule.modelId) === targetKey);
    const rawLimits = input.limits && typeof input.limits === "object" ? input.limits : input;

    const nextRule = {
      modelId: existing?.modelId || modelId,
      aliases: Array.isArray(input.aliases)
        ? input.aliases.map((item) => String(item).trim()).filter(Boolean)
        : existing?.aliases || [],
      provider:
        typeof input.provider === "string" && input.provider.trim()
          ? input.provider.trim()
          : existing?.provider || null,
      displayName:
        typeof input.displayName === "string" && input.displayName.trim()
          ? input.displayName.trim()
          : existing?.displayName || modelId,
      enabled: "enabled" in input ? Boolean(input.enabled) : (existing?.enabled ?? true),
      limits: {
        hourlyInputTokens:
          "hourlyInputTokens" in rawLimits
            ? normalizePositiveLimit(rawLimits.hourlyInputTokens, "hourlyInputTokens")
            : (existing?.limits?.hourlyInputTokens ?? null),
        hourlyOutputTokens:
          "hourlyOutputTokens" in rawLimits
            ? normalizePositiveLimit(rawLimits.hourlyOutputTokens, "hourlyOutputTokens")
            : (existing?.limits?.hourlyOutputTokens ?? null),
        dailyInputTokens:
          "dailyInputTokens" in rawLimits
            ? normalizePositiveLimit(rawLimits.dailyInputTokens, "dailyInputTokens")
            : (existing?.limits?.dailyInputTokens ?? null),
        dailyOutputTokens:
          "dailyOutputTokens" in rawLimits
            ? normalizePositiveLimit(rawLimits.dailyOutputTokens, "dailyOutputTokens")
            : (existing?.limits?.dailyOutputTokens ?? null),
      },
      officialLimits: existing?.officialLimits ?? null,
    };

    const updated = rules.filter((rule) => normalizeModelKey(rule.modelId) !== targetKey);
    updated.push(nextRule);
    if (this.store && typeof this.store.setSetting === "function") {
      this.store.setSetting(MODEL_QUOTA_RULES_SETTING_KEY, updated);
    }
    return this.getQuotaStatus(nextRule.modelId);
  }

  findRule(modelId) {
    const key = normalizeModelKey(modelId);
    if (!key) return null;
    for (const rule of this.listRules()) {
      if (normalizeModelKey(rule.modelId) === key) return rule;
      if (rule.aliases.some((alias) => normalizeModelKey(alias) === key)) return rule;
    }
    return null;
  }

  readUsageEntries(nowMs) {
    if (!this.usageLogPath || !existsSync(this.usageLogPath)) {
      this.cachedStatKey = null;
      this.cachedEntries = [];
      return [];
    }
    let statInfo;
    try {
      statInfo = statSync(this.usageLogPath);
    } catch {
      return [];
    }
    const statKey = `${statInfo.mtimeMs}:${statInfo.size}`;
    if (this.cachedStatKey === statKey) {
      return this.cachedEntries;
    }

    const entries = [];
    const cutoffMs = nowMs - DAY_MS - HOUR_MS;
    try {
      const content = readFileSync(this.usageLogPath, "utf8");
      const lines = content.split("\n");
      for (let idx = lines.length - 1; idx >= 0; idx -= 1) {
        const line = lines[idx].trim();
        if (!line) continue;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        const tsMs = typeof parsed.t === "string" ? Date.parse(parsed.t) : Number(parsed.t);
        if (!Number.isFinite(tsMs)) continue;
        if (tsMs < cutoffMs) continue;
        entries.push({ ...parsed, _tsMs: tsMs });
      }
    } catch {
      return [];
    }
    this.cachedStatKey = statKey;
    this.cachedEntries = entries;
    return entries;
  }

  getQuotaStatus(modelId, inFlightTokens = null) {
    const rule = this.findRule(modelId);
    if (!rule) {
      return {
        matched: false,
        modelId: modelId || "",
        rule: null,
        usage: null,
        blocked: false,
        breaches: [],
        reason: null,
      };
    }

    const nowMs = this.nowFn();
    const hourCutoff = nowMs - HOUR_MS;
    const dayCutoff = nowMs - DAY_MS;
    const entries = this.readUsageEntries(nowMs);

    const hourly = { inputTokens: 0, outputTokens: 0, calls: 0 };
    const daily = { inputTokens: 0, outputTokens: 0, calls: 0 };

    for (const entry of entries) {
      if (!entryMatchesRule(entry, rule)) continue;
      if (entry._tsMs < dayCutoff) continue;
      const inTok = Math.max(0, Number(entry.in || 0)) + Math.max(0, Number(entry.cache_read || 0));
      const outTok = Math.max(0, Number(entry.out || 0));
      daily.inputTokens += inTok;
      daily.outputTokens += outTok;
      daily.calls += 1;
      if (entry._tsMs >= hourCutoff) {
        hourly.inputTokens += inTok;
        hourly.outputTokens += outTok;
        hourly.calls += 1;
      }
    }

    const extraIn = Math.max(0, Number(inFlightTokens?.inputTokens || 0));
    const extraOut = Math.max(0, Number(inFlightTokens?.outputTokens || 0));
    const effectiveHourlyIn = hourly.inputTokens + extraIn;
    const effectiveHourlyOut = hourly.outputTokens + extraOut;
    const effectiveDailyIn = daily.inputTokens + extraIn;
    const effectiveDailyOut = daily.outputTokens + extraOut;

    const breaches = [];
    if (rule.enabled) {
      const checks = [
        { window: "hourly", metric: "input", used: effectiveHourlyIn, limit: rule.limits.hourlyInputTokens },
        { window: "hourly", metric: "output", used: effectiveHourlyOut, limit: rule.limits.hourlyOutputTokens },
        { window: "daily", metric: "input", used: effectiveDailyIn, limit: rule.limits.dailyInputTokens },
        { window: "daily", metric: "output", used: effectiveDailyOut, limit: rule.limits.dailyOutputTokens },
      ];
      for (const chk of checks) {
        if (typeof chk.limit === "number" && chk.limit > 0 && chk.used >= chk.limit) {
          breaches.push(chk);
        }
      }
    }

    const blocked = breaches.length > 0;
    return {
      matched: true,
      modelId: rule.modelId,
      rule,
      usage: {
        hourly: {
          inputTokens: effectiveHourlyIn,
          outputTokens: effectiveHourlyOut,
          calls: hourly.calls,
        },
        daily: {
          inputTokens: effectiveDailyIn,
          outputTokens: effectiveDailyOut,
          calls: daily.calls,
        },
      },
      remaining: {
        hourlyInputTokens:
          rule.limits.hourlyInputTokens !== null
            ? Math.max(0, rule.limits.hourlyInputTokens - effectiveHourlyIn)
            : null,
        hourlyOutputTokens:
          rule.limits.hourlyOutputTokens !== null
            ? Math.max(0, rule.limits.hourlyOutputTokens - effectiveHourlyOut)
            : null,
        dailyInputTokens:
          rule.limits.dailyInputTokens !== null
            ? Math.max(0, rule.limits.dailyInputTokens - effectiveDailyIn)
            : null,
        dailyOutputTokens:
          rule.limits.dailyOutputTokens !== null
            ? Math.max(0, rule.limits.dailyOutputTokens - effectiveDailyOut)
            : null,
      },
      blocked,
      breaches,
      reason: blocked ? buildBreachReason(rule, breaches) : null,
      checkedAt: nowMs,
    };
  }

  listQuotaStatuses() {
    return this.listRules().map((rule) => this.getQuotaStatus(rule.modelId));
  }

  checkBeforeTurn(modelId) {
    const status = this.getQuotaStatus(modelId);
    return {
      allowed: !status.blocked,
      status,
      reason: status.reason,
    };
  }

  checkMidTurn(modelId, usageParams) {
    const inFlight = extractInFlightUsageTokens(usageParams);
    const status = this.getQuotaStatus(modelId, inFlight);
    return {
      allowed: !status.blocked,
      status,
      reason: status.reason,
    };
  }
}
