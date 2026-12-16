import type { LoadedAutomation, LoadedBot } from "./bot-registry.mjs";

export interface BotSyncResult {
  created: string[];
  updated: string[];
  unchanged: string[];
  disabled: string[];
  held: string[];
}

/** Structural subset of GatewayStore used by the sync; rows are the store's loose trigger records. */
export interface BotTriggerStore {
  getTrigger(triggerId: string): Record<string, unknown> | null;
  listTriggers(opts?: { enabledOnly?: boolean }): Record<string, unknown>[];
  createTrigger(input: never): unknown;
  updateTrigger(triggerId: string, patch: never): unknown;
}

export function botTriggerId(botId: string, automationKey: string): string;
export function parseBotTriggerId(triggerId: unknown): { botId: string; automationKey: string } | null;
export function desiredTriggerFields(bot: LoadedBot, automation: LoadedAutomation): Record<string, unknown>;
export function botTriggerDrift(trigger: Record<string, unknown> | null | undefined, bot: LoadedBot, automation: LoadedAutomation): string[];
export function syncBotTriggers(input: {
  store: BotTriggerStore;
  bots?: LoadedBot[];
  errors?: { id: string }[];
  nowMs?: number;
}): BotSyncResult;
