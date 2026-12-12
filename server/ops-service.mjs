const DEFAULT_BUDGET_KEY = "default_budget";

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

export const EMPTY_DEFAULT_BUDGET = Object.freeze({
  enabled: false,
  maxTotalTokens: null,
  maxTurns: null,
  maxWallClockMs: null,
});

/**
 * Decoupled Ops & Guardrail domain service for P14/P15:
 * - Stateless PolicyEngine dry-run evaluator (zero DB mutation)
 * - Persisted default BudgetGuard circuit-breaker config
 * - Filtered Run history query helper
 * - Safe ChannelHub connectivity probe
 */
export class OpsService {
  constructor({ store, policyEngine, channelHub }) {
    this.store = store;
    this.policyEngine = policyEngine;
    this.channelHub = channelHub;
  }

  dryRunPolicy(input = {}) {
    const method =
      typeof input.method === "string" && input.method.trim()
        ? input.method.trim()
        : "item/commandExecution/requestApproval";
    const command = typeof input.command === "string" ? input.command : "";
    const cwd = typeof input.cwd === "string" ? input.cwd.trim() : "";
    const isHeadless = Boolean(input.isHeadless);
    const sandboxProfile =
      typeof input.sandboxProfile === "string" && input.sandboxProfile.trim()
        ? input.sandboxProfile.trim()
        : "read-only";

    const decision = this.policyEngine.evaluate({
      method,
      params: { command, cwd },
      run: isHeadless ? { triggerId: "dry-run" } : null,
      trigger: isHeadless ? { cwd, sandboxProfile } : null,
    });

    return {
      input: { method, command, cwd, isHeadless, sandboxProfile },
      decision,
    };
  }

  getDefaultBudget() {
    const saved = this.store.getSetting(DEFAULT_BUDGET_KEY, null);
    if (!saved || typeof saved !== "object") {
      return { ...EMPTY_DEFAULT_BUDGET };
    }
    return {
      enabled: Boolean(saved.enabled),
      maxTotalTokens:
        typeof saved.maxTotalTokens === "number" && saved.maxTotalTokens > 0
          ? Math.floor(saved.maxTotalTokens)
          : null,
      maxTurns:
        typeof saved.maxTurns === "number" && saved.maxTurns > 0
          ? Math.floor(saved.maxTurns)
          : null,
      maxWallClockMs:
        typeof saved.maxWallClockMs === "number" && saved.maxWallClockMs > 0
          ? Math.floor(saved.maxWallClockMs)
          : null,
    };
  }

  setDefaultBudget(input = {}) {
    if (!input || typeof input !== "object") {
      throw createHttpError("Budget payload must be an object", 400);
    }
    const current = this.getDefaultBudget();
    const next = {
      enabled: "enabled" in input ? Boolean(input.enabled) : current.enabled,
      maxTotalTokens:
        "maxTotalTokens" in input
          ? normalizePositiveLimit(input.maxTotalTokens, "maxTotalTokens")
          : current.maxTotalTokens,
      maxTurns:
        "maxTurns" in input
          ? normalizePositiveLimit(input.maxTurns, "maxTurns")
          : current.maxTurns,
      maxWallClockMs:
        "maxWallClockMs" in input
          ? normalizePositiveLimit(input.maxWallClockMs, "maxWallClockMs")
          : current.maxWallClockMs,
    };
    this.store.setSetting(DEFAULT_BUDGET_KEY, next);
    return next;
  }

  getActiveBudgetForRun() {
    const budget = this.getDefaultBudget();
    if (!budget.enabled) return null;
    if (!budget.maxTotalTokens && !budget.maxTurns && !budget.maxWallClockMs) {
      return null;
    }
    return {
      ...(budget.maxTotalTokens ? { maxTotalTokens: budget.maxTotalTokens } : {}),
      ...(budget.maxTurns ? { maxTurns: budget.maxTurns } : {}),
      ...(budget.maxWallClockMs ? { maxWallClockMs: budget.maxWallClockMs } : {}),
    };
  }

  listRuns(filters = {}) {
    return this.store.listRuns(filters);
  }

  async testChannel(channelId) {
    const channel = this.store.getChannel(channelId);
    if (!channel) {
      throw createHttpError(`Channel not found: ${channelId}`, 404);
    }
    const result = await this.channelHub.dispatchToChannel(channel, {
      event: "channel_test",
      title: "Codex Web 渠道连通性测试",
      message: `渠道「${channel.name}」连通性探针成功（${new Date().toISOString()}）`,
      channelId: channel.channelId,
      timestamp: Date.now(),
    });
    return { channel, result };
  }
}
