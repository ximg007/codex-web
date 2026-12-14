import type { AgentEnginePort } from "./types.d.mts";
import type { GatewayStore } from "./store.d.mts";
import type { BudgetGuard } from "./budget-guard.d.mts";

export const DEFAULT_TRIGGER_BUDGET: {
  maxWallClockMs: number;
  maxTotalTokens: number;
  maxTurns: number;
};

export function computeNextCronTime(expression: string, fromMs?: number): number | null;
export function verifyWebhookSignature(
  secret: string,
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
): boolean;

export class TriggerEngine {
  engine: AgentEnginePort;
  fsWatchers: Map<string, { close: () => void }>;
  constructor(opts: {
    engine: AgentEnginePort;
    store: GatewayStore;
    budgetGuard: BudgetGuard;
    onEvent?: (ev: {
      threadId: string | null;
      runId: string | null;
      kind: string;
      payload: unknown;
    }) => void;
    tickIntervalMs?: number;
    defaultModel?: string | null;
    resolveModel?: ((model: string) => string | null | undefined) | null;
  });
  start(): void;
  stop(): void;
  reconcileAll(): void;
  tick(nowMs?: number): Promise<Array<Record<string, unknown>>>;
  createTrigger(input: Record<string, unknown>): Record<string, unknown>;
  fireTrigger(triggerId: string, eventPayload?: unknown): Promise<Record<string, unknown>>;
}
