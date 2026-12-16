import type { BotDeliverable, BotGuards, BotRequirements } from "./bot-checks.mjs";

export declare const BOT_SCHEMA_VERSION: 1;
export declare const BOT_SANDBOXES: readonly ["read-only", "workspace-write"];
export declare const PERSONA_DELIVERIES: readonly ["developer", "developer+firstTurn"];
export declare const BOT_EFFORTS: readonly ["highest", "low", "medium", "high", "xhigh", "max", "ultra"];
export declare const DEFAULT_PERSONA_DELIVERY: "developer+firstTurn";
export declare const DEFAULT_EFFORT: "highest";

export type BotSandbox = (typeof BOT_SANDBOXES)[number];
export type PersonaDelivery = (typeof PERSONA_DELIVERIES)[number];
export type BotEffort = (typeof BOT_EFFORTS)[number];

export interface BotBudget {
  maxWallClockMs: number;
  maxTotalTokens: number;
  maxTurns: number;
}

export interface LoadedAutomation {
  key: string;
  name: string;
  cron: string;
  timezone: string;
  promptFile: string;
  prompt: string;
  enabled: boolean;
  guards: BotGuards | null;
  deliverable: BotDeliverable | null;
}

export interface LoadedBot {
  id: string;
  name: string;
  dir: string;
  source: { personaSha256: string; grokbotId?: string; [k: string]: unknown };
  cwd: string;
  sandbox: BotSandbox;
  writableRoots: string[];
  /** Sandbox network access; only valid with workspace-write. Defaults to false. */
  network: boolean;
  personaDelivery: PersonaDelivery;
  effort: BotEffort;
  requires: Required<BotRequirements>;
  budget: BotBudget;
  persona: string;
  automations: LoadedAutomation[];
}

export interface ValidateOptions {
  localTimeZone?: string;
  homeDir?: string;
  nowMs?: number;
}

export type ValidateResult = { ok: true; bot: LoadedBot } | { ok: false; dir: string; errors: string[] };

export function validateBotDir(dir: string, opts?: ValidateOptions): ValidateResult;

export function loadBots(opts?: ValidateOptions & { botsDir?: string }): {
  rootExists: boolean;
  bots: LoadedBot[];
  errors: { id: string; dir: string; errors: string[] }[];
};

export function applyAdaptations(
  text: string,
  adaptations: unknown,
): { text: string; errors: string[] };

export function findCredentialSuspects(text: unknown): boolean;

export function resolveBotsDir(env?: Record<string, string | undefined>): string;
