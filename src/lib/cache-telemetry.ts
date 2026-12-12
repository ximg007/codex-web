import type { TokenUsageBreakdown } from "@/lib/protocol/generated/v2/TokenUsageBreakdown";

export type CacheHitTier = "high" | "warm" | "cold";

export interface TurnCacheMetrics {
  hitRate: number;
  percentText: string;
  tier: CacheHitTier;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  tooltip: string;
}

function formatCompactTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return String(Math.round(count));
}

export function computeTurnCacheMetrics(
  usage: TokenUsageBreakdown | null | undefined,
): TurnCacheMetrics | null {
  if (!usage || typeof usage.inputTokens !== "number" || usage.inputTokens <= 0) {
    return null;
  }
  const inputTokens = Math.max(0, usage.inputTokens);
  const cachedInputTokens = Math.max(0, Math.min(inputTokens, usage.cachedInputTokens || 0));
  const outputTokens = Math.max(0, usage.outputTokens || 0);
  const reasoningOutputTokens = Math.max(0, usage.reasoningOutputTokens || 0);
  const hitRate = cachedInputTokens / inputTokens;
  const percentText = `${(hitRate * 100).toFixed(1)}%`;
  const tier: CacheHitTier = hitRate >= 0.8 ? "high" : hitRate >= 0.5 ? "warm" : "cold";
  const tierLabel =
    tier === "high" ? "前缀缓存健康" : tier === "warm" ? "部分命中缓存" : "缓存未命中/前缀已重置";
  const tooltip = `KV 缓存命中 ${percentText}（${tierLabel}）· 命中 ${formatCompactTokens(cachedInputTokens)} / 输入 ${formatCompactTokens(inputTokens)} · 输出 ${formatCompactTokens(outputTokens)}${reasoningOutputTokens > 0 ? `（推理 ${formatCompactTokens(reasoningOutputTokens)}）` : ""}`;

  return {
    hitRate,
    percentText,
    tier,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens,
    tooltip,
  };
}
