function extractTotalTokens(usageParams) {
  if (!usageParams || typeof usageParams !== "object") return null;
  const candidates = [
    usageParams.tokenUsage?.total?.totalTokens,
    usageParams.tokenUsage?.last?.totalTokens,
    usageParams.total?.totalTokens,
    usageParams.last?.totalTokens,
    usageParams.totalTokens,
  ];
  for (const val of candidates) {
    if (typeof val === "number" && Number.isFinite(val)) {
      return val;
    }
  }
  return null;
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
    /** @type {Map<string, { runId: string, threadId: string, budget: any, turnCount: number, timer: any, tripped: boolean }>} */
    this.tracked = new Map();
  }

  armRun(run) {
    if (!run || !run.budget || typeof run.budget !== "object") return;
    this.disarmRun(run.runId);

    const entry = {
      runId: run.runId,
      threadId: run.threadId,
      budget: run.budget,
      turnCount: 1,
      timer: null,
      tripped: false,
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
    if (!entry || entry.tripped) return;
    const maxTotalTokens = Number(entry.budget.maxTotalTokens);
    if (!Number.isFinite(maxTotalTokens) || maxTotalTokens <= 0) return;
    const totalTokens = extractTotalTokens(usageParams);
    if (totalTokens !== null && totalTokens > maxTotalTokens) {
      void this.trip(entry, "token_budget_exceeded", {
        totalTokens,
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
