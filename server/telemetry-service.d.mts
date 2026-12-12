import type { GatewayStore } from "./store.d.mts";

export interface TelemetrySummary {
  generatedAt: number;
  runs: {
    total: number;
    completed: number;
    failed: number;
    interrupted: number;
    successRate: number | null;
  };
  tokens: {
    totalInputTokens: number;
    totalCachedInputTokens: number;
    totalOutputTokens: number;
    totalReasoningTokens: number;
    cacheHitRate: number | null;
  };
  episodes: {
    total: number;
    totalToolCalls: number;
    totalRetries: number;
    compactedEpisodes: number;
    retryRate: number | null;
    compactionRate: number | null;
    topFrictionTags: Array<{ tag: string; count: number }>;
  };
  approvals: {
    total: number;
    declinedCount: number;
    policyResolvedCount: number;
    declineRate: number | null;
    topApprovalMethods: Array<{ method: string; count: number }>;
  };
  evolution: {
    draft: number;
    verified: number;
    applied: number;
    rejected: number;
  };
}

export function computeTelemetrySummary(
  store: GatewayStore,
  opts?: { limit?: number },
): TelemetrySummary;
