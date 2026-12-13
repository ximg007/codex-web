import type { GatewayStore } from "./store.mjs";

export const MODEL_QUOTA_RULES_SETTING_KEY: "model_quota_rules";
export const EXPERIENTIAL_FREE_MODEL_ID: "experiential/gpt-6.3-astra:free";
export const EXPERIENTIAL_BARE_MODEL_ID: "gpt-6.3-astra:free";
export const EXPERIENTIAL_FREE_MODEL_CATALOG_ENTRY: Record<string, unknown>;

export interface ModelQuotaLimits {
  hourlyInputTokens: number | null;
  hourlyOutputTokens: number | null;
  dailyInputTokens: number | null;
  dailyOutputTokens: number | null;
}

export interface ModelQuotaRule {
  modelId: string;
  aliases: string[];
  provider: string | null;
  displayName: string;
  enabled: boolean;
  limits: ModelQuotaLimits;
  officialLimits: ModelQuotaLimits | null;
}

export interface ModelQuotaBreach {
  window: "hourly" | "daily";
  metric: "input" | "output";
  used: number;
  limit: number;
}

export interface ModelQuotaStatus {
  matched: boolean;
  modelId: string;
  rule: ModelQuotaRule | null;
  usage: {
    hourly: { inputTokens: number; outputTokens: number; calls: number };
    daily: { inputTokens: number; outputTokens: number; calls: number };
  } | null;
  remaining?: ModelQuotaLimits;
  blocked: boolean;
  breaches: ModelQuotaBreach[];
  reason: string | null;
  checkedAt?: number;
}

export interface ModelQuotaCheckResult {
  allowed: boolean;
  status: ModelQuotaStatus;
  reason: string | null;
}

export function extractInFlightUsageTokens(usageParams: unknown): {
  inputTokens: number;
  outputTokens: number;
};

export class ModelQuotaGuard {
  constructor(opts?: {
    store?: GatewayStore | null;
    usageLogPath?: string;
    nowFn?: () => number;
  });
  listRules(): ModelQuotaRule[];
  upsertRule(input: Record<string, unknown>): ModelQuotaStatus;
  findRule(modelId: string | null | undefined): ModelQuotaRule | null;
  getQuotaStatus(
    modelId: string | null | undefined,
    inFlightTokens?: { inputTokens?: number; outputTokens?: number } | null,
  ): ModelQuotaStatus;
  listQuotaStatuses(): ModelQuotaStatus[];
  checkBeforeTurn(modelId: string | null | undefined): ModelQuotaCheckResult;
  checkMidTurn(modelId: string | null | undefined, usageParams: unknown): ModelQuotaCheckResult;
}
