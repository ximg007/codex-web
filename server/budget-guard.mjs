function pickFiniteNumber(candidates) {
  for (const val of candidates) {
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
      return val;
    }
  }
  return null;
}

function extractUsageTokens(usageParams) {
  if (!usageParams || typeof usageParams !== "object") {
    return { totalTokens: null, lastTokens: null };
  }
  const totalTokens = pickFiniteNumber([
    usageParams.tokenUsage?.total?.totalTokens,
    usageParams.total?.totalTokens,
    usageParams.totalTokens,
  ]);
  const lastTokens = pickFiniteNumber([
    usageParams.tokenUsage?.last?.totalTokens,
    usageParams.last?.totalTokens,
  ]);
  return { totalTokens, lastTokens };
}

/**
 * BudgetGuard: Hard gateway-enforced circuit breaker for token, turn-count,
 * and wall-clock limits. Never relies on LLM self-restraint.
 */
export class BudgetGuard {
  constructor({ engine, store, onBreach = null }) {
    this.engine = engine;
    this.store = store;
    this.onBreach = onBreach;
    /** @type {Map<string, { runId: string, threadId: string, budget: any, turnCount: number, timer: any, tripped: boolean, baselineTotalTokens: number | null, runTokens: number, hasObservedUsage: boolean }>} */
    this.tracked = new Map();
    /** @type {Map<string, number>} */
    this.threadCumulativeTokens = new Map();
  }

  recordThreadTokenUsage(threadId, usageParams) {
    if (!threadId || typeof threadId !== "string") return;
    const { totalTokens } = extractUsageTokens(usageParams);
    if (totalTokens !== null) {
      this.threadCumulativeTokens.set(threadId, totalTokens);
    }
  }

  armRun(run) {
    if (!run || !run.budget || typeof run.budget !== "object") return;
    this.disarmRun(run.runId);

    const knownBaseline =
      run.threadId && this.threadCumulativeTokens.has(run.threadId)
        ? this.threadCumulativeTokens.get(run.threadId)
        : null;

    const entry = {
      runId: run.runId,
      threadId: run.threadId,
      budget: run.budget,
      turnCount: 1,
      timer: null,
      tripped: false,
      baselineTotalTokens: knownBaseline,
      runTokens: 0,
      hasObservedUsage: false,
    };

    const maxWallClockMs = Number(run.budget.maxWallClockMs);
    if (Number.isFinite(maxWallClockMs) && maxWallClockMs > 0) {
      entry.timer = setTimeout(() => {
        void this.trip(entry, "wall_clock_exceeded", {
          maxWallClockMs,
        });
      }, maxWallClockMs);
      entry.timer.unref?.();
    }

    this.tracked.set(run.runId, entry);
  }

  disarmRun(runId) {
    const entry = this.tracked.get(runId);
    if (!entry) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.tracked.delete(runId);
  }

  stop() {
    for (const runId of Array.from(this.tracked.keys())) {
      this.disarmRun(runId);
    }
  }

  observeTurnStarted(run) {
    if (!run) return;
    const entry = this.tracked.get(run.runId);
    if (!entry || entry.tripped) return;
    const maxTurns = Number(entry.budget.maxTurns);
    if (Number.isFinite(maxTurns) && maxTurns > 0 && entry.turnCount > maxTurns) {
      void this.trip(entry, "turn_budget_exceeded", {
        turnCount: entry.turnCount,
        maxTurns,
      });
    }
    entry.turnCount += 1;
  }

  observeTokenUsage(run, usageParams) {
    if (!run) return;
    const entry = this.tracked.get(run.runId);
    const { totalTokens, lastTokens } = extractUsageTokens(usageParams);
    if (run.threadId && totalTokens !== null) {
      this.threadCumulativeTokens.set(run.threadId, totalTokens);
    }
    if (!entry || entry.tripped) return;

    if (totalTokens !== null) {
      if (!entry.hasObservedUsage) {
        if (entry.baselineTotalTokens === null) {
          entry.baselineTotalTokens =
            lastTokens !== null && totalTokens >= lastTokens
              ? totalTokens - lastTokens
              : 0;
        } else if (totalTokens < entry.baselineTotalTokens) {
          entry.baselineTotalTokens =
            lastTokens !== null && totalTokens >= lastTokens
              ? totalTokens - lastTokens
              : 0;
        } else if (lastTokens !== null && totalTokens - entry.baselineTotalTokens > lastTokens) {
          entry.baselineTotalTokens = totalTokens - lastTokens;
        }
        entry.hasObservedUsage = true;
      } else if (totalTokens < entry.baselineTotalTokens) {
        entry.baselineTotalTokens =
          lastTokens !== null && totalTokens >= lastTokens
            ? totalTokens - lastTokens
            : 0;
      }
      entry.runTokens = Math.max(0, totalTokens - entry.baselineTotalTokens);
    } else if (lastTokens !== null) {
      entry.runTokens += lastTokens;
      entry.hasObservedUsage = true;
    } else {
      return;
    }

    const maxTotalTokens = Number(entry.budget.maxTotalTokens);
    if (!Number.isFinite(maxTotalTokens) || maxTotalTokens <= 0) return;
    if (entry.runTokens > maxTotalTokens) {
      void this.trip(entry, "token_budget_exceeded", {
        totalTokens: entry.runTokens,
        ...(totalTokens !== null ? { threadTotalTokens: totalTokens } : {}),
        maxTotalTokens,
      });
    }
  }

  async trip(entry, reason, detail) {
    if (entry.tripped) return;
    entry.tripped = true;
    this.disarmRun(entry.runId);

    const latestRun = this.store.getRun(entry.runId);
    if (latestRun && latestRun.status !== "completed" && latestRun.status !== "budget_exceeded") {
      this.store.updateRun(entry.runId, {
        status: "budget_exceeded",
        endedAt: Date.now(),
        exitReason: reason,
      });
    }

    try {
      const turnId = latestRun?.turnId;
      await this.engine.request("turn/interrupt", {
        threadId: entry.threadId,
        ...(turnId ? { turnId } : {}),
      });
    } catch {
      // Best-effort interrupt if turn already exited
    }

    if (typeof this.onBreach === "function") {
      this.onBreach({
        runId: entry.runId,
        threadId: entry.threadId,
        reason,
        detail,
      });
    }
  }
}
