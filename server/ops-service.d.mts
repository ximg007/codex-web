import type { GatewayStore } from "./store.d.mts";
import type { PolicyEngine } from "./policy-engine.d.mts";
import type { ChannelHub } from "./channel-hub.d.mts";

export interface DefaultBudgetConfig {
  enabled: boolean;
  maxTotalTokens: number | null;
  maxTurns: number | null;
  maxWallClockMs: number | null;
}

export class OpsService {
  constructor(opts: { store: GatewayStore; policyEngine: PolicyEngine; channelHub: ChannelHub });
  dryRunPolicy(input?: {
    method?: string;
    command?: string;
    cwd?: string;
    isHeadless?: boolean;
    sandboxProfile?: string;
  }): {
    input: { method: string; command: string; cwd: string; isHeadless: boolean; sandboxProfile: string };
    decision: { action: string; ruleId: string; ruleName: string; reason: string };
  };
  getDefaultBudget(): DefaultBudgetConfig;
  setDefaultBudget(input?: Partial<DefaultBudgetConfig>): DefaultBudgetConfig;
  getActiveBudgetForRun(): Record<string, number> | null;
  listRuns(filters?: {
    triggerId?: string | null;
    threadId?: string | null;
    status?: string | null;
    limit?: number;
  }): Array<Record<string, unknown>>;
  testChannel(channelId: string): Promise<{
    channel: Record<string, unknown>;
    result: Record<string, unknown>;
  }>;
}
