import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDeliverable, checkDependencies, checkGuards } from "./bot-checks.mjs";
import { loadBots, resolveBotsDir } from "./bot-registry.mjs";
import { botTriggerId, parseBotTriggerId, syncBotTriggers } from "./bot-sync.mjs";

/**
 * BotRuntime: the gateway-side glue for bots. It loads and syncs bot definitions, decides per fire whether a
 * bot automation may run (dependencies, trading day, lateness), builds what goes into thread/start and
 * turn/start (persona, writable roots, effort, first-turn rules), and verifies the deliverable afterwards.
 */

export const EFFORT_ORDER = Object.freeze(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
/** server/data/ next to this module; falls back to <cwd>/server/data where import.meta.url is not a file: URL (jsdom tests). */
export function defaultCalendarsDir() {
  try {
    const url = new URL("./data/", import.meta.url);
    if (url.protocol === "file:") return fileURLToPath(url);
  } catch {
    // fall through
  }
  return join(process.cwd(), "server", "data");
}
const THREAD_KEY_PREFIX = "bots.thread.";
const SILENT_SKIPS = new Set(["market_closed"]);
const REASON_TEXT = {
  market_closed: "休市",
  calendar_missing: "休市日历缺少该年份数据，按规则不运行",
  missed_window: "错过运行窗口（网关停机或休眠后补跑已超时）",
  bot_unavailable: "bot 定义缺失或未通过校验",
  automation_unavailable: "bot 中已没有这个自动化",
  prepare_failed: "准备运行时出错",
};

export function defaultBotSkillsRoot(env = process.env) {
  const codexHome = typeof env?.CODEX_HOME === "string" && env.CODEX_HOME.trim() ? env.CODEX_HOME.trim() : join(homedir(), ".codex");
  return join(codexHome, "skills");
}

export function loadMarketCalendars(dir) {
  const out = {};
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    try {
      const cal = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (cal && typeof cal.market === "string" && cal.years && typeof cal.years === "object") out[cal.market] = cal;
    } catch {
      // unreadable calendar: its market stays unknown, so trading-day guards fail closed
    }
  }
  return out;
}

function effortName(e) {
  if (typeof e === "string") return e;
  if (e && typeof e === "object") return e.reasoningEffort ?? e.effort ?? null;
  return null;
}

export function pickHighestEffort(supported) {
  let best = -1;
  for (const e of Array.isArray(supported) ? supported : []) {
    const i = EFFORT_ORDER.indexOf(effortName(e));
    if (i > best) best = i;
  }
  return best >= 0 ? EFFORT_ORDER[best] : null;
}

/** First-turn copy of the persona; some models ignore developer messages but follow the user turn (S1). */
export function buildSessionRules(persona) {
  return [
    "【会话规则】以下是本会话的角色设定与工作规则，整个会话都要遵守。",
    "",
    "<persona>",
    String(persona ?? "").trimEnd(),
    "</persona>",
  ].join("\n");
}

export function lastAgentMessageFromEvents(events) {
  let text = null;
  for (const ev of events ?? []) {
    if (ev?.kind !== "item/completed") continue;
    const item = ev.payload?.item;
    if (item?.type === "agentMessage" && typeof item.text === "string") text = item.text;
  }
  return text;
}

function describeSkip(reason, detail) {
  if (reason === "dependency_missing") {
    const missing = Array.isArray(detail?.missing) ? detail.missing : [];
    return missing.length ? `缺少依赖：${missing.join("、")}` : "缺少依赖";
  }
  if (reason === "prepare_failed" && detail?.message) return `准备运行时出错：${detail.message}`;
  return REASON_TEXT[reason] ?? String(reason);
}

function describeVerification(result) {
  if (result.status === "pass") return result.file ? `交付物：${result.file}` : "交付物检查通过";
  if (result.status === "skipped") {
    return result.reasons.includes("manual_review") ? "这个自动化的交付物需要人工复核" : "未定义交付物契约";
  }
  return `原因：${result.reasons.join("、")}`;
}

const plainObject = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

export class BotRuntime {
  constructor({
    store,
    getEngine,
    botsDir = resolveBotsDir(),
    calendarsDir = defaultCalendarsDir(),
    skillsRoot = defaultBotSkillsRoot(),
    homeDir = homedir(),
    localTimeZone = null,
    getModel = () => null,
    emit = () => {},
    notify = async () => [],
    now = () => Date.now(),
  }) {
    this.store = store;
    this.getEngine = getEngine;
    this.botsDir = botsDir;
    this.calendarsDir = calendarsDir;
    this.skillsRoot = skillsRoot;
    this.homeDir = homeDir;
    this.localTimeZone = localTimeZone;
    this.getModel = getModel;
    this.emit = emit;
    this.notify = notify;
    this.now = now;
    this.bots = new Map();
    this.errors = [];
    this.rootExists = false;
    this.calendars = {};
    this.lastSync = null;
  }

  reload(nowMs = this.now()) {
    const res = loadBots({
      botsDir: this.botsDir,
      homeDir: this.homeDir,
      nowMs,
      ...(this.localTimeZone ? { localTimeZone: this.localTimeZone } : {}),
    });
    this.bots = new Map(res.bots.map((b) => [b.id, b]));
    this.errors = res.errors;
    this.rootExists = res.rootExists;
    this.calendars = loadMarketCalendars(this.calendarsDir);
    this.lastSync = syncBotTriggers({ store: this.store, bots: res.bots, errors: res.errors, nowMs });
    return { rootExists: res.rootExists, bots: res.bots.map((b) => b.id), errors: res.errors, sync: this.lastSync };
  }

  resolve({ botId, automationKey }) {
    const bot = this.bots.get(botId);
    if (!bot) return { ok: false, reason: "bot_unavailable" };
    const automation = bot.automations.find((a) => a.key === automationKey);
    if (!automation) return { ok: false, reason: "automation_unavailable" };
    return { ok: true, bot, automation };
  }

  labels({ botId, automationKey }) {
    const bot = this.bots.get(botId);
    const automation = bot?.automations.find((a) => a.key === automationKey);
    return { botName: bot?.name ?? botId, automationName: automation?.name ?? automationKey };
  }

  async listMcpServers() {
    const out = [];
    let cursor = null;
    for (let page = 0; page < 20; page += 1) {
      const res = await this.getEngine().request("mcpServerStatus/list", cursor ? { cursor } : {});
      if (Array.isArray(res?.data)) out.push(...res.data);
      cursor = typeof res?.nextCursor === "string" && res.nextCursor ? res.nextCursor : null;
      if (!cursor) break;
    }
    return out;
  }

  async checkBotDependencies(bot, mcpServers = undefined) {
    let servers = mcpServers;
    if (servers === undefined) {
      servers = [];
      if (bot.requires.mcp.length) {
        try {
          servers = await this.listMcpServers();
        } catch {
          servers = [];
        }
      }
    }
    return checkDependencies({ requires: bot.requires, homeDir: this.homeDir, skillsRoot: this.skillsRoot, mcpServers: servers });
  }

  async evaluate(bot, automation, { nowMs, scheduledFor = null }) {
    const dependencies = await this.checkBotDependencies(bot);
    return checkGuards({ guards: automation.guards, nowMs, scheduledFor, calendars: this.calendars, dependencies });
  }

  async resolveEffort(effort) {
    if (effort !== "highest") return effort ?? null;
    try {
      const res = await this.getEngine().request("model/list", {});
      const models = Array.isArray(res?.data) ? res.data : [];
      const wanted = this.getModel?.() ?? null;
      const match = wanted
        ? models.find((m) => m?.id === wanted || m?.model === wanted)
        : models.find((m) => m?.isDefault === true);
      return match ? pickHighestEffort(match.supportedReasoningEfforts) : null;
    } catch {
      return null;
    }
  }

  async buildLaunch(bot) {
    const config =
      bot.sandbox === "workspace-write" && bot.writableRoots.length
        ? { sandbox_workspace_write: { writable_roots: [...bot.writableRoots] } }
        : null;
    const effort = await this.resolveEffort(bot.effort);
    return {
      threadStart: { developerInstructions: bot.persona, ...(config ? { config } : {}) },
      threadResume: config ? { config } : {},
      turnStart: effort ? { effort } : {},
      inputPrefix: bot.personaDelivery === "developer+firstTurn" ? [{ type: "text", text: buildSessionRules(bot.persona) }] : [],
    };
  }

  /** TriggerEngine hook: null for non-bot triggers, a skip, or the extras for this fire. */
  async prepareFire({ trigger, eventPayload, firedAt }) {
    const parsed = parseBotTriggerId(trigger?.triggerId);
    if (!parsed) return null;
    const ids = { botId: parsed.botId, automationKey: parsed.automationKey };
    const target = this.resolve(parsed);
    if (!target.ok) return { skip: true, reason: target.reason, detail: ids };
    const scheduledFor = Number.isFinite(eventPayload?.scheduledFor) ? eventPayload.scheduledFor : null;
    const guard = await this.evaluate(target.bot, target.automation, { nowMs: firedAt, scheduledFor });
    if (!guard.ok) return { skip: true, reason: guard.reason, detail: { ...ids, ...plainObject(guard.detail) } };
    const launch = await this.buildLaunch(target.bot);
    return { ...launch, meta: ids };
  }

  async dryRun(botId, automationKey, nowMs = this.now()) {
    const target = this.resolve({ botId, automationKey });
    if (!target.ok) return { ok: false, reason: target.reason };
    const { bot, automation } = target;
    const guard = await this.evaluate(bot, automation, { nowMs, scheduledFor: null });
    const launch = await this.buildLaunch(bot);
    return {
      ok: true,
      botId,
      automationKey,
      triggerId: botTriggerId(botId, automationKey),
      wouldSkip: !guard.ok,
      skipReason: guard.ok ? null : guard.reason,
      skipDetail: guard.ok ? null : plainObject(guard.detail),
      plan: {
        cwd: bot.cwd,
        sandbox: bot.sandbox,
        approvalPolicy: "on-request",
        config: launch.threadStart.config ?? null,
        effort: launch.turnStart.effort ?? null,
        personaDelivery: bot.personaDelivery,
        personaChars: bot.persona.length,
        inputPrefixChars: launch.inputPrefix.reduce((n, p) => n + String(p.text ?? "").length, 0),
        prompt: automation.prompt,
        deliverable: automation.deliverable,
        budget: bot.budget,
      },
    };
  }

  async startThread(botId) {
    const bot = this.bots.get(botId);
    if (!bot) return null;
    const launch = await this.buildLaunch(bot);
    const model = this.getModel?.() ?? null;
    const res = await this.getEngine().request("thread/start", {
      ...launch.threadStart,
      cwd: bot.cwd,
      ...(model ? { model } : {}),
      sandbox: bot.sandbox,
      approvalPolicy: "on-request",
    });
    const threadId = res?.thread?.id || res?.threadId || res?.id;
    if (!threadId) throw new Error("thread/start did not return a threadId");
    this.rememberThread(threadId, bot.id, { firstTurnPending: launch.inputPrefix.length > 0 });
    return { threadId, botId: bot.id, path: `/chat?thread=${encodeURIComponent(threadId)}` };
  }

  rememberThread(threadId, botId, extra = {}) {
    this.store.setSetting(`${THREAD_KEY_PREFIX}${threadId}`, {
      botId,
      firstTurnPending: false,
      createdAt: this.now(),
      ...extra,
    });
  }

  getThreadState(threadId) {
    if (typeof threadId !== "string" || !threadId) return null;
    const v = this.store.getSetting(`${THREAD_KEY_PREFIX}${threadId}`, null);
    return v && typeof v === "object" && typeof v.botId === "string" ? v : null;
  }

  getThreadBot(threadId) {
    return this.getThreadState(threadId)?.botId ?? null;
  }

  onTriggerFired(payload) {
    const parsed = parseBotTriggerId(payload?.triggerId);
    if (!parsed || typeof payload?.threadId !== "string" || !payload.threadId) return;
    this.rememberThread(payload.threadId, parsed.botId, { firstTurnPending: false });
  }

  async safeNotify(payload) {
    try {
      await this.notify(payload);
    } catch {
      // a broken channel must not break verification bookkeeping
    }
  }

  async onTriggerSkipped(payload) {
    const parsed = parseBotTriggerId(payload?.triggerId);
    if (!parsed) return null;
    const reason = typeof payload.reason === "string" ? payload.reason : "prepare_skipped";
    const detail = plainObject(payload.detail);
    const record = { triggerId: payload.triggerId, botId: parsed.botId, automationKey: parsed.automationKey, reason, detail };
    this.emit("gateway/botSkipped", { threadId: null, runId: null, payload: record });
    if (!SILENT_SKIPS.has(reason)) {
      const { botName, automationName } = this.labels(parsed);
      await this.safeNotify({
        event: "bot_skipped",
        title: `跳过 · ${botName} · ${automationName}`,
        message: describeSkip(reason, detail),
        triggerId: payload.triggerId,
        reason,
      });
    }
    return record;
  }

  async onRunCompleted(run) {
    const parsed = parseBotTriggerId(run?.triggerId);
    if (!parsed) return null;
    const target = this.resolve(parsed);
    let result;
    if (!target.ok) result = { status: "fail", reasons: [target.reason], file: null };
    else if (run.status !== "completed") result = { status: "fail", reasons: [`run_${run.status}`], file: null };
    else {
      const lastAgentMessage = lastAgentMessageFromEvents(this.store.listEventsByRun(run.runId));
      result = checkDeliverable({
        deliverable: target.automation.deliverable,
        startedAtMs: run.startedAt,
        lastAgentMessage,
        homeDir: this.homeDir,
      });
    }
    const record = {
      triggerId: run.triggerId,
      botId: parsed.botId,
      automationKey: parsed.automationKey,
      runId: run.runId,
      threadId: run.threadId,
      ...result,
    };
    this.emit("gateway/botVerified", { threadId: run.threadId, runId: run.runId, payload: record });
    const { botName, automationName } = this.labels(parsed);
    const label = result.status === "pass" ? "通过" : result.status === "fail" ? "未通过" : "待复核";
    await this.safeNotify({
      event: "bot_verified",
      title: `${label} · ${botName} · ${automationName}`,
      message: describeVerification(result),
      runId: run.runId,
      threadId: run.threadId,
      triggerId: run.triggerId,
      status: result.status,
    });
    return record;
  }

  async listBots() {
    let mcpServers = [];
    if ([...this.bots.values()].some((b) => b.requires.mcp.length)) {
      try {
        mcpServers = await this.listMcpServers();
      } catch {
        mcpServers = [];
      }
    }
    const bots = [];
    for (const bot of this.bots.values()) {
      bots.push({
        id: bot.id,
        name: bot.name,
        cwd: bot.cwd,
        sandbox: bot.sandbox,
        writableRoots: bot.writableRoots,
        effort: bot.effort,
        personaDelivery: bot.personaDelivery,
        personaChars: bot.persona.length,
        source: { personaSha256: bot.source.personaSha256 },
        requires: bot.requires,
        budget: bot.budget,
        dependencies: await this.checkBotDependencies(bot, mcpServers),
        automations: bot.automations.map((a) => {
          const triggerId = botTriggerId(bot.id, a.key);
          const t = this.store.getTrigger(triggerId);
          return {
            key: a.key,
            name: a.name,
            cron: a.cron,
            timezone: a.timezone,
            guards: a.guards,
            deliverable: a.deliverable,
            triggerId,
            enabled: Boolean(t?.enabled),
            nextRunAt: t?.nextRunAt ?? null,
            lastRunAt: t?.lastRunAt ?? null,
          };
        }),
      });
    }
    return {
      rootExists: this.rootExists,
      botsDir: this.botsDir,
      bots,
      errors: this.errors,
      calendars: Object.values(this.calendars).map((c) => ({ market: c.market, years: Object.keys(c.years).sort() })),
    };
  }
}
