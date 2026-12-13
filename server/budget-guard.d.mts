import type { AgentEnginePort, RunRecord } from "./types.d.mts";
import type { GatewayStore } from "./store.d.mts";

export class BudgetGuard {
  engine: AgentEnginePort;
  constructor(opts: {
    engine: AgentEnginePort;
    store: GatewayStore;
    onBreach?: (info: {
      runId: string;
      threadId: string;
      reason: string;
      detail: Record<string, unknown>;
    }) => void;
  });
  armRun(run: RunRecord): void;
  disarmRun(runId: string): void;
  stop(): void;
  recordThreadTokenUsage(threadId: string, usageParams: unknown): void;
  observeTurnStarted(run: RunRecord | null): void;
  observeTokenUsage(run: RunRecord | null, usageParams: unknown): void;
}
