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

export interface PrepareFireContext {
  trigger: Record<string, unknown> & { triggerId: string };
  eventPayload: unknown;
  firedAt: number;
}

export type PrepareFireResult =
  | { skip: true; reason: string; detail?: Record<string, unknown> }
  | {
      skip?: false;
      threadStart?: Record<string, unknown>;
      threadResume?: Record<string, unknown>;
      turnStart?: Record<string, unknown>;
      inputPrefix?: Array<Record<string, unknown>>;
      meta?: Record<string, unknown>;
      /** Called after thread/start or thread/resume, before the turn. `ok: false` (or a throw) skips the fire. */
      onThread?: (ctx: { threadId: string; method: "thread/start" | "thread/resume"; result: unknown }) =>
        | PrepareFireThreadCheck
        | Promise<PrepareFireThreadCheck>;
    };

export type PrepareFireThreadCheck = { ok: boolean; reason?: string; detail?: Record<string, unknown> };

export type PrepareFireHook = (
  ctx: PrepareFireContext,
) => PrepareFireResult | null | undefined | Promise<PrepareFireResult | null | undefined>;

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
    admitTurn?:
      | ((input: Record<string, unknown>) => Promise<{ run: { runId: string }; turnId?: string | null }>)
      | null;
    prepareFire?: PrepareFireHook | null;
  });
  start(): void;
  stop(): void;
  reconcileAll(): void;
  tick(nowMs?: number): Promise<Array<Record<string, unknown>>>;
  createTrigger(input: Record<string, unknown>): Record<string, unknown>;
  fireTrigger(triggerId: string, eventPayload?: unknown): Promise<Record<string, unknown>>;
}
