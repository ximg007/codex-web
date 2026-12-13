import { isPolicyResolution } from "./control-contracts.mjs";

function readUsageBucket(usage) {
  if (!usage || typeof usage !== "object") return null;
  const candidate =
    usage.total && typeof usage.total === "object"
      ? usage.total
      : usage.tokenUsage?.total && typeof usage.tokenUsage.total === "object"
        ? usage.tokenUsage.total
        : usage.last && typeof usage.last === "object"
          ? usage.last
          : usage;
  const inputTokens = Number(candidate.inputTokens ?? candidate.input_tokens ?? 0) || 0;
  const cachedInputTokens =
    Number(candidate.cachedInputTokens ?? candidate.cached_input_tokens ?? 0) || 0;
  const outputTokens = Number(candidate.outputTokens ?? candidate.output_tokens ?? 0) || 0;
  const reasoningOutputTokens =
    Number(candidate.reasoningOutputTokens ?? candidate.reasoning_output_tokens ?? 0) || 0;
  return { inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens };
}

function isDeclinedApproval(approval) {
  const res = approval?.resolution;
  if (!res || typeof res !== "object") return false;
  const decision = res.result?.decision ?? res.decision ?? null;
  return decision === "decline" || decision === "cancel" || decision === "deny";
}

export function computeTelemetrySummary(store, { limit = 500 } = {}) {
  const runs = typeof store.listRecentRuns === "function" ? store.listRecentRuns({ limit }) : [];
  const episodes = store.searchEpisodes({ limit });
  const approvals = store.listRecentApprovals({ limit });
  const candidates = store.listEvolutionCandidates({});

  let completedRuns = 0;
  let failedRuns = 0;
  let interruptedRuns = 0;
  let totalInputTokens = 0;
  let totalCachedInputTokens = 0;
  let totalOutputTokens = 0;
  let totalReasoningTokens = 0;

  for (const run of runs) {
    if (run.status === "completed") completedRuns += 1;
    else if (run.status === "failed" || run.status === "budget_exceeded") failedRuns += 1;
    else if (run.status === "interrupted") interruptedRuns += 1;

    const bucket = readUsageBucket(run.usage);
    if (bucket) {
      totalInputTokens += bucket.inputTokens;
      totalCachedInputTokens += bucket.cachedInputTokens;
      totalOutputTokens += bucket.outputTokens;
      totalReasoningTokens += bucket.reasoningOutputTokens;
    }
  }

  const terminalRuns = completedRuns + failedRuns + interruptedRuns;
  const successRate = terminalRuns > 0 ? completedRuns / terminalRuns : null;
  const cacheHitRate = totalInputTokens > 0 ? totalCachedInputTokens / totalInputTokens : null;

  let totalToolCalls = 0;
  let totalRetries = 0;
  let compactedEpisodes = 0;
  const frictionCounts = new Map();

  for (const ep of episodes) {
    totalToolCalls += Number(ep.toolCount ?? 0) || 0;
    totalRetries += Number(ep.retryCount ?? 0) || 0;
    if (ep.compacted) compactedEpisodes += 1;
    for (const tag of ep.frictionTags ?? []) {
      frictionCounts.set(tag, (frictionCounts.get(tag) ?? 0) + 1);
    }
  }

  const retryRate = totalToolCalls > 0 ? totalRetries / totalToolCalls : null;
  const compactionRate = episodes.length > 0 ? compactedEpisodes / episodes.length : null;
  const topFrictionTags = Array.from(frictionCounts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  let declinedCount = 0;
  let policyResolvedCount = 0;
  const methodCounts = new Map();
  for (const ap of approvals) {
    if (isDeclinedApproval(ap)) declinedCount += 1;
    if (isPolicyResolution(ap.resolvedBy)) policyResolvedCount += 1;
    if (ap.method) {
      methodCounts.set(ap.method, (methodCounts.get(ap.method) ?? 0) + 1);
    }
  }

  const declineRate = approvals.length > 0 ? declinedCount / approvals.length : null;
  const topApprovalMethods = Array.from(methodCounts.entries())
    .map(([method, count]) => ({ method, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const candidateCounts = { draft: 0, verified: 0, applied: 0, rejected: 0 };
  for (const cand of candidates) {
    if (cand.status in candidateCounts) {
      candidateCounts[cand.status] += 1;
    }
  }

  return {
    generatedAt: Date.now(),
    runs: {
      total: runs.length,
      completed: completedRuns,
      failed: failedRuns,
      interrupted: interruptedRuns,
      successRate,
    },
    tokens: {
      totalInputTokens,
      totalCachedInputTokens,
      totalOutputTokens,
      totalReasoningTokens,
      cacheHitRate,
    },
    episodes: {
      total: episodes.length,
      totalToolCalls,
      totalRetries,
      compactedEpisodes,
      retryRate,
      compactionRate,
      topFrictionTags,
    },
    approvals: {
      total: approvals.length,
      declinedCount,
      policyResolvedCount,
      declineRate,
      topApprovalMethods,
    },
    evolution: candidateCounts,
  };
}
