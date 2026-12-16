import { computeNextCronTime } from "./trigger-engine.mjs";

/**
 * Mirrors loaded bots into cron triggers with ids `bot:<botId>:<key>`.
 * - Idempotent: an unchanged definition causes no write (updatedAt untouched).
 * - The user's enabled flag, lastRunAt and nextRunAt survive definition updates; nextRunAt is only
 *   recomputed when the cron itself changes on an enabled trigger.
 * - Automations that disappeared are disabled, never deleted (run history stays linked).
 * - Triggers of a bot that failed validation are held as-is; firing them is blocked later by prepareFire.
 * - Non-bot triggers are never touched.
 */

const PREFIX = "bot:";
const COMPARED = ["name", "spec", "threadStrategy", "targetThreadId", "cwd", "promptTemplate", "sandboxProfile", "budget"];

export function botTriggerId(botId, automationKey) {
  return `${PREFIX}${botId}:${automationKey}`;
}

export function parseBotTriggerId(triggerId) {
  if (typeof triggerId !== "string" || !triggerId.startsWith(PREFIX)) return null;
  const parts = triggerId.slice(PREFIX.length).split(":");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return { botId: parts[0], automationKey: parts[1] };
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function desiredTriggerFields(bot, automation) {
  return {
    name: `${bot.name} · ${automation.name}`,
    kind: "cron",
    spec: { cron: automation.cron, timezone: automation.timezone, botId: bot.id, automationKey: automation.key },
    threadStrategy: "new_thread",
    targetThreadId: null,
    cwd: bot.cwd,
    promptTemplate: automation.prompt,
    sandboxProfile: bot.sandbox,
    budget: { ...bot.budget },
  };
}

function diffFields(current, desired) {
  const patch = {};
  for (const k of COMPARED) {
    if (stableStringify(current[k]) !== stableStringify(desired[k])) patch[k] = desired[k];
  }
  return patch;
}

function nextRun(cron, nowMs) {
  try {
    return computeNextCronTime(cron, nowMs);
  } catch {
    return null;
  }
}

export function syncBotTriggers({ store, bots = [], errors = [], nowMs = Date.now() }) {
  const result = { created: [], updated: [], unchanged: [], disabled: [], held: [] };
  const desiredIds = new Set();
  const brokenBots = new Set((errors ?? []).map((e) => e?.id).filter(Boolean));

  for (const bot of bots) {
    for (const automation of bot.automations ?? []) {
      const triggerId = botTriggerId(bot.id, automation.key);
      desiredIds.add(triggerId);
      const desired = desiredTriggerFields(bot, automation);
      const current = store.getTrigger(triggerId);
      if (!current) {
        store.createTrigger({
          triggerId,
          ...desired,
          enabled: automation.enabled === true,
          nextRunAt: automation.enabled === true ? nextRun(automation.cron, nowMs) : null,
        });
        result.created.push(triggerId);
        continue;
      }
      const patch = diffFields(current, desired);
      if (Object.keys(patch).length === 0) {
        result.unchanged.push(triggerId);
        continue;
      }
      if (current.spec?.cron !== automation.cron) {
        patch.nextRunAt = current.enabled ? nextRun(automation.cron, nowMs) : null;
      }
      store.updateTrigger(triggerId, patch);
      result.updated.push(triggerId);
    }
  }

  for (const t of store.listTriggers({ enabledOnly: false })) {
    const parsed = parseBotTriggerId(t.triggerId);
    if (!parsed || desiredIds.has(t.triggerId)) continue;
    if (brokenBots.has(parsed.botId)) {
      result.held.push(t.triggerId);
    } else if (t.enabled || t.nextRunAt !== null) {
      store.updateTrigger(t.triggerId, { enabled: false, nextRunAt: null });
      result.disabled.push(t.triggerId);
    } else {
      result.unchanged.push(t.triggerId);
    }
  }
  return result;
}

/** Definition fields of a stored bot trigger that no longer match the loaded definition (empty when in sync). */
export function botTriggerDrift(trigger, bot, automation) {
  return Object.keys(diffFields(trigger ?? {}, desiredTriggerFields(bot, automation)));
}
