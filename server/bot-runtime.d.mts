import type { GatewayStore } from "./store.d.mts";
import type { LoadedBot } from "./bot-registry.mjs";
import type { DeliverableResult, MarketCalendar } from "./bot-checks.mjs";
import type { BotSyncResult } from "./bot-sync.mjs";
import type { PrepareFireContext, PrepareFireResult } from "./trigger-engine.mjs";

export declare const EFFORT_ORDER: readonly string[];
export function defaultCalendarsDir(): string;
export function defaultBotSkillsRoot(env?: Record<string, string | undefined>): string;
export function loadMarketCalendars(dir: string): Record<string, MarketCalendar>;
export function pickHighestEffort(supported: unknown): string | null;
export function sandboxMismatch(
  expected: Record<string, unknown>,
  reported: unknown,
  opts?: { cwd?: string | null; reportedCwd?: string | null },
): string | null;
export function isBotGuardedMethod(method: string): boolean;
export function buildSessionRules(persona: string): string;
export function lastAgentMessageFromEvents(
  events: ReadonlyArray<{ kind: string; payload?: unknown }> | null | undefined,
): string | null;

export interface BotEnginePort {
  request(method: string, params?: unknown): Promise<unknown>;
}

export interface BotThreadState {
  botId: string;
  firstTurnPending: boolean;
  createdAt: number;
  blocked?: { reason: string; at: number } | null;
}

export interface BotClientPrep {
  botId: string;
  threadId: string;
  method: string;
  firstTurn: boolean;
  firstTurnPending: boolean;
  expected: Record<string, unknown>;
  cwd: string | null;
  params: Record<string, any>;
}

export type BotLoadError = { id: string; dir: string; errors: string[] };

export interface BotThreadEntry {
  threadId: string;
  botId: string;
  createdAt: number | null;
  blocked: boolean;
}

export interface BotLastResult {
  status: "pass" | "fail" | "review" | "skipped";
  reason: string | null;
  at: number;
  runId: string | null;
  threadId: string | null;
  quiet: boolean;
}

export interface BotAutomationState {
  triggerId: string;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastResult: BotLastResult | null;
}

export interface BotIndex {
  rootExists: boolean;
  bots: Array<{ id: string; name: string; automations: Array<{ key: string; name: string } & BotAutomationState> }>;
  errors: Array<{ id: string; errors: string[] }>;
  threadCounts: Record<string, number>;
}

export interface BotRunLike {
  runId: string;
  threadId: string;
  triggerId?: string | null;
  status: string;
  startedAt: number;
}

export class BotRuntime {
  constructor(opts: {
    store: GatewayStore;
    getEngine: () => BotEnginePort;
    botsDir?: string;
    calendarsDir?: string;
    skillsRoot?: string;
    homeDir?: string;
    localTimeZone?: string | null;
    getModel?: () => string | null | undefined;
    emit?: (kind: string, ev: { threadId: string | null; runId: string | null; payload: Record<string, unknown> }) => void;
    notify?: (payload: Record<string, unknown>) => Promise<unknown>;
    now?: () => number;
  });
  bots: Map<string, LoadedBot>;
  errors: BotLoadError[];
  rootExists: boolean;
  botsDir: string;
  reload(nowMs?: number): { rootExists: boolean; bots: string[]; errors: BotLoadError[]; sync: BotSyncResult };
  invalidateMcpStatus(): void;
  listBots(): Promise<{
    rootExists: boolean;
    botsDir: string;
    bots: Array<Record<string, unknown> & { automations: Array<Record<string, unknown> & BotAutomationState> }>;
    errors: BotLoadError[];
    calendars: Array<{ market: string; years: string[] }>;
    warnings: string[];
  }>;
  listBotThreads(botId?: string | null): BotThreadEntry[];
  latestResults(): Map<string, BotLastResult>;
  automationState(botId: string, automationKey: string, results: Map<string, BotLastResult>): BotAutomationState;
  listBotIndex(): BotIndex;
  calendarWarnings(nowMs?: number): string[];
  checkTriggerThread(
    bot: LoadedBot,
    ctx: { threadId: string; method: string; result: unknown; firstTurnPending?: boolean },
  ): Promise<{ ok: boolean; reason?: string; detail?: Record<string, unknown> }>;
  flagSandboxMismatch(input: {
    threadId: string | null;
    botId: string;
    method: string;
    reason: string;
    expected: Record<string, unknown>;
    reported: unknown;
    notify?: boolean;
  }): Record<string, unknown>;
  prepareFire(ctx: PrepareFireContext): Promise<PrepareFireResult | null>;
  dryRun(botId: string, automationKey: string, nowMs?: number): Promise<Record<string, unknown>>;
  startThread(botId: string): Promise<{ threadId: string; botId: string; path: string } | null>;
  rememberThread(threadId: string, botId: string, extra?: Partial<BotThreadState>): void;
  getThreadState(threadId: string): BotThreadState | null;
  getThreadBot(threadId: string): string | null;
  onTriggerFired(payload: unknown): void;
  resolveEffort(effort: string | null | undefined, modelOverride?: string | null): Promise<string | null>;
  expectedSandbox(bot: LoadedBot | null | undefined): { mode: "read-only" | "workspace-write"; policy: Record<string, unknown> };
  updateThreadState(threadId: string, patch: Partial<BotThreadState>): void;
  prepareClientRequest(
    method: string,
    params: unknown,
    opts?: { model?: string | null },
  ): Promise<BotClientPrep | null>;
  verifyClientResult(method: string, prep: BotClientPrep | null, result: unknown): Promise<{ ok: true } | ({ ok: false; reason: string } & Record<string, unknown>)>;
  releaseFirstTurn(prep: BotClientPrep | null): void;
  forgetThread(threadId: string | null | undefined): boolean;
  isThreadBlocked(threadId: string | null | undefined): boolean;
  listModelsCached(): Promise<unknown[]>;
  onTriggerSkipped(payload: unknown): Promise<Record<string, unknown> | null>;
  onRunCompleted(run: BotRunLike): Promise<(DeliverableResult & Record<string, unknown>) | null>;
}
