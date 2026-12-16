import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDeliverable, checkDependencies, checkGuards } from "./bot-checks.mjs";
import { loadBots, resolveBotsDir } from "./bot-registry.mjs";
import { botTriggerDrift, botTriggerId, parseBotTriggerId, syncBotTriggers } from "./bot-sync.mjs";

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
const VERIFIED_STATUSES = new Set(["pass", "fail", "review"]);
const MODEL_LIST_TTL_MS = 5 * 60_000;
// listBots only: MCP status is slow (seconds). Guards before a run always query live.
const MCP_STATUS_TTL_MS = 30_000;
const SILENT_SKIPS = new Set(["market_closed"]);
const GUARDED_CLIENT_METHODS = new Set(["thread/resume", "thread/fork", "turn/start"]);
// Methods that execute on a thread but whose params cannot carry the bot sandbox: refused on bot threads.
const REFUSED_CLIENT_METHODS = new Set(["review/start", "thread/shellCommand"]);
// Methods that only require the thread not to be blocked.
const BLOCK_CHECKED_CLIENT_METHODS = new Set(["thread/compact/start", "turn/steer", "thread/goal/set"]);
// Client config keys (including dotted paths) that could widen a bot thread's sandbox or approvals.
const CLIENT_POLICY_CONFIG_KEY = /^(sandbox|approval_policy|approvals_reviewer|permissions|default_permissions)/;

export function isBotGuardedMethod(method) {
  return GUARDED_CLIENT_METHODS.has(method) || REFUSED_CLIENT_METHODS.has(method) || BLOCK_CHECKED_CLIENT_METHODS.has(method);
}

/**
 * Compare the sandbox the server reports against the one the bot needs. Probes showed the server echoes the
 * requested writable roots exactly and a bare resume falls back to dangerFullAccess, so roots compare as exact sets.
 * Returns null on a match, otherwise the mismatch reason.
 */
const normPath = (p) => {
  const s = String(p);
  return s.length > 1 ? s.replace(/\/+$/, "") || "/" : s;
};

/**
 * Compare the sandbox a bot thread must have with what the engine reported.
 * The daemon leaves the cwd out of writableRoots (workspace-write makes it writable anyway), so the cwd counts as
 * an implicit root on both sides, but only when the reported cwd is the bot cwd; a different cwd is cwd_mismatch.
 * Without a reported cwd the roots are compared strictly (fail closed).
 */
export function sandboxMismatch(expected, reported, { cwd = null, reportedCwd = null } = {}) {
  if (!reported || typeof reported !== "object" || typeof reported.type !== "string") return "sandbox_unreported";
  if (reported.type !== expected.type) return "sandbox_mismatch";
  const botCwd = typeof cwd === "string" && cwd ? normPath(cwd) : null;
  const gotCwd = typeof reportedCwd === "string" && reportedCwd ? normPath(reportedCwd) : null;
  if (botCwd && gotCwd && gotCwd !== botCwd) return "cwd_mismatch";
  if (expected.type === "workspaceWrite") {
    const want = new Set((expected.writableRoots ?? []).map(normPath));
    const got = new Set((Array.isArray(reported.writableRoots) ? reported.writableRoots : []).map(normPath));
    if (botCwd && gotCwd) {
      want.add(botCwd);
      got.add(botCwd);
    }
    if (got.size !== want.size || [...want].some((r) => !got.has(r))) return "writable_roots_mismatch";
  }
  // Strict both ways: a network bot whose thread came back offline is as wrong as an offline bot that got network.
  if ((reported.networkAccess === true) !== (expected.networkAccess === true)) return "network_access_mismatch";
  return null;
}

/** The `sandbox_workspace_write` config a bot needs, or null when there is nothing to restate. */
function workspaceWriteConfig(bot) {
  if (bot?.sandbox !== "workspace-write") return null;
  const roots = Array.isArray(bot.writableRoots) ? bot.writableRoots : [];
  if (!roots.length && bot.network !== true) return null;
  return { writable_roots: [...roots], ...(bot.network === true ? { network_access: true } : {}) };
}
const REASON_TEXT = {
  market_closed: "休市",
  calendar_missing: "休市日历缺少该年份数据，按规则不运行",
  missed_window: "错过运行窗口（网关停机或休眠后补跑已超时）",
  bot_unavailable: "bot 定义缺失或未通过校验",
  automation_unavailable: "bot 中已没有这个自动化",
  prepare_failed: "准备运行时出错",
  definition_drift: "trigger 记录与 bot 定义不一致，已拒绝运行；点「重新加载定义」恢复",
  sandbox_mismatch: "新线程回报的沙箱类型与 bot 定义不符，已封锁该线程",
  sandbox_unreported: "新线程没有回报沙箱，按不符处理，已封锁该线程",
  writable_roots_mismatch: "新线程回报的可写目录与 bot 定义不符，已封锁该线程",
  cwd_mismatch: "新线程回报的工作目录与 bot 定义不符，已封锁该线程",
  network_access_mismatch: "新线程回报开启了网络访问，与 bot 定义不符，已封锁该线程",
  thread_check_failed: "校验新线程时出错",
  thread_unreported: "引擎没有返回线程 id",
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
  if (reason === "definition_drift" && Array.isArray(detail?.fields) && detail.fields.length) {
    return `${REASON_TEXT.definition_drift}（不一致字段：${detail.fields.join("、")}）`;
  }
  return REASON_TEXT[reason] ?? String(reason);
}

function describeVerification(result) {
  if (result.status === "pass") {
    if (result.excerpt) return result.excerpt;
    return result.file ? `交付物：${result.file}` : "交付物检查通过";
  }
  if (result.status === "skipped") {
    return result.reasons.includes("manual_review") ? "这个自动化的交付物需要人工复核" : "未定义交付物契约";
  }
  const why = `原因：${result.reasons.join("、")}`;
  return result.excerpt ? `${why}\n回复：${result.excerpt}` : why;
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
    /** model/list result per engine instance (M-3); failures are never cached. */
    this.modelListCache = null;
    this.mcpStatusCache = null;
    this.mcpStatusInflight = null;
    /** Bumped on every invalidation so a query that started earlier cannot write its result back. */
    this.mcpStatusGen = 0;
    /** Threads whose first-turn rules are claimed by a turn in flight (M-2); in memory on purpose. */
    this.firstTurnClaims = new Set();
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
    this.invalidateMcpStatus();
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

  /** Drop the listBots MCP status cache; an in-flight query still resolves for its callers but is not cached. */
  invalidateMcpStatus() {
    this.mcpStatusGen += 1;
    this.mcpStatusCache = null;
    this.mcpStatusInflight = null;
  }

  /** Shared, briefly cached MCP status for listBots: concurrent callers share one query; failures are not cached. */
  async listMcpServersCached() {
    const engine = this.getEngine();
    const c = this.mcpStatusCache;
    if (c && c.engine === engine && this.now() - c.at < MCP_STATUS_TTL_MS) return c.servers;
    const f = this.mcpStatusInflight;
    if (f && f.engine === engine) return f.promise;
    const gen = this.mcpStatusGen;
    const promise = this.listMcpServers()
      .then((servers) => {
        if (gen === this.mcpStatusGen) this.mcpStatusCache = { engine, at: this.now(), servers };
        return servers;
      })
      .finally(() => {
        if (this.mcpStatusInflight?.promise === promise) this.mcpStatusInflight = null;
      });
    this.mcpStatusInflight = { engine, promise };
    return promise;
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

  async resolveEffort(effort, modelOverride = null) {
    if (effort !== "highest") return effort ?? null;
    try {
      const models = await this.listModelsCached();
      const wanted = modelOverride || (this.getModel?.() ?? null);
      const match = wanted
        ? models.find((m) => m?.id === wanted || m?.model === wanted)
        : models.find((m) => m?.isDefault === true);
      return match ? pickHighestEffort(match.supportedReasoningEfforts) : null;
    } catch {
      return null;
    }
  }

  async listModelsCached() {
    const engine = this.getEngine();
    const c = this.modelListCache;
    if (c && c.engine === engine && this.now() - c.at < MODEL_LIST_TTL_MS) return c.models;
    const res = await engine.request("model/list", {});
    const models = Array.isArray(res?.data) ? res.data : [];
    this.modelListCache = { engine, at: this.now(), models };
    return models;
  }

  async buildLaunch(bot) {
    const ww = workspaceWriteConfig(bot);
    const config = ww ? { sandbox_workspace_write: ww } : null;
    const effort = await this.resolveEffort(bot.effort);
    return {
      threadStart: { developerInstructions: bot.persona, ...(config ? { config } : {}) },
      // A reused thread resume restates the cwd too: workspace-write makes the cwd writable.
      threadResume: { cwd: bot.cwd, ...(config ? { config } : {}) },
      // Restated on the turn as a second line of defence (plan §5), on top of the thread/start sandbox.
      turnStart: { ...(effort ? { effort } : {}), sandboxPolicy: this.expectedSandbox(bot).policy, approvalPolicy: "on-request" },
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
    // The definition is the only source of truth: a row edited behind its back (store, old API) does not run.
    const drift = botTriggerDrift(trigger, target.bot, target.automation);
    if (drift.length) return { skip: true, reason: "definition_drift", detail: { ...ids, fields: drift } };
    const scheduledFor = Number.isFinite(eventPayload?.scheduledFor) ? eventPayload.scheduledFor : null;
    const guard = await this.evaluate(target.bot, target.automation, { nowMs: firedAt, scheduledFor });
    if (!guard.ok) return { skip: true, reason: guard.reason, detail: { ...ids, ...plainObject(guard.detail) } };
    const bot = target.bot;
    const launch = await this.buildLaunch(bot);
    const firstTurnPending = launch.inputPrefix.length > 0;
    return {
      ...launch,
      meta: ids,
      onThread: (ctx) => this.checkTriggerThread(bot, { ...ctx, firstTurnPending }),
    };
  }

  async dryRun(botId, automationKey, nowMs = this.now()) {
    const target = this.resolve({ botId, automationKey });
    if (!target.ok) return { ok: false, reason: target.reason };
    const { bot, automation } = target;
    // Same order as prepareFire: a drifted trigger row is reported before the guards.
    const row = this.store.getTrigger(botTriggerId(botId, automationKey));
    const drift = row ? botTriggerDrift(row, bot, automation) : [];
    const guard = drift.length
      ? { ok: false, reason: "definition_drift", detail: { fields: drift } }
      : await this.evaluate(bot, automation, { nowMs, scheduledFor: null });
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
    // Map first, so a refused thread stays guarded (blocked) instead of becoming an unguarded plain thread.
    this.rememberThread(threadId, bot.id, { firstTurnPending: launch.inputPrefix.length > 0 });
    const expected = this.expectedSandbox(bot).policy;
    const reported = res && typeof res === "object" ? (res.sandbox ?? null) : null;
    const reason = sandboxMismatch(expected, reported, { cwd: bot.cwd, reportedCwd: res?.cwd ?? null });
    if (reason) {
      this.flagSandboxMismatch({ threadId, botId: bot.id, method: "thread/start", reason, expected, reported });
      const err = new Error(`bot_sandbox_mismatch: ${reason}`);
      err.code = "bot_sandbox_mismatch";
      err.statusCode = 502;
      throw err;
    }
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

  /** Drop the mapping once the thread is deleted (M-4). Archive keeps it so an unarchived thread stays guarded. */
  forgetThread(threadId) {
    if (typeof threadId !== "string" || !threadId) return false;
    this.firstTurnClaims.delete(threadId);
    return this.store.deleteSetting(`${THREAD_KEY_PREFIX}${threadId}`);
  }

  onTriggerFired(payload) {
    const parsed = parseBotTriggerId(payload?.triggerId);
    if (!parsed || typeof payload?.threadId !== "string" || !payload.threadId) return;
    if (this.getThreadState(payload.threadId)) {
      this.updateThreadState(payload.threadId, { botId: parsed.botId, firstTurnPending: false });
    } else {
      this.rememberThread(payload.threadId, parsed.botId, { firstTurnPending: false });
    }
  }

  /**
   * TriggerEngine onThread check: map the thread before its first turn (a failed turn must not leave an unguarded
   * persona thread) and fail closed when the reported sandbox differs. The skip notification reports it.
   */
  async checkTriggerThread(bot, { threadId, method, result, firstTurnPending = false }) {
    if (typeof threadId !== "string" || !threadId) return { ok: false, reason: "thread_unreported" };
    if (this.getThreadState(threadId)) this.updateThreadState(threadId, { botId: bot.id });
    else this.rememberThread(threadId, bot.id, { firstTurnPending });
    const expected = this.expectedSandbox(bot).policy;
    const reported = result && typeof result === "object" ? (result.sandbox ?? null) : null;
    const reason = sandboxMismatch(expected, reported, { cwd: bot.cwd, reportedCwd: result?.cwd ?? null });
    if (!reason) {
      if (this.getThreadState(threadId)?.blocked) this.updateThreadState(threadId, { blocked: null });
      return { ok: true };
    }
    this.flagSandboxMismatch({ threadId, botId: bot.id, method, reason, expected, reported, notify: false });
    return { ok: false, reason, detail: { expected: expected.type, reported: reported?.type ?? null } };
  }

  /** The sandbox a bot thread must run in; a thread whose bot definition is gone drops to read-only. */
  expectedSandbox(bot) {
    if (bot?.sandbox === "workspace-write") {
      return {
        mode: "workspace-write",
        policy: {
          type: "workspaceWrite",
          writableRoots: [...bot.writableRoots],
          networkAccess: bot.network === true,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
      };
    }
    return { mode: "read-only", policy: { type: "readOnly", networkAccess: false } };
  }

  updateThreadState(threadId, patch) {
    const cur = this.getThreadState(threadId);
    if (!cur) return;
    this.store.setSetting(`${THREAD_KEY_PREFIX}${threadId}`, { ...cur, ...patch });
  }

  /**
   * Client-path guard for bot threads. Returns null for anything that is not a bot thread's resume/fork/turn,
   * otherwise the params to forward plus what verifyClientResult needs. Throws for a turn on a blocked thread.
   */
  async prepareClientRequest(method, params, { model = null } = {}) {
    if (!isBotGuardedMethod(method) || !params || typeof params !== "object") return null;
    const threadId = typeof params.threadId === "string" && params.threadId ? params.threadId : null;
    const state = this.getThreadState(threadId);
    if (!state) return null;
    if (REFUSED_CLIENT_METHODS.has(method)) {
      throw new Error(`bot_thread_method_blocked: ${method} is not available on bot threads (it cannot carry the bot sandbox)`);
    }
    if (BLOCK_CHECKED_CLIENT_METHODS.has(method)) {
      if (state.blocked) {
        throw new Error(`bot_thread_blocked: ${state.blocked.reason ?? "sandbox"}; resume the thread to re-verify its sandbox`);
      }
      return null;
    }
    const bot = this.bots.get(state.botId) ?? null;
    const expected = this.expectedSandbox(bot);
    const prep = {
      botId: state.botId,
      threadId,
      method,
      firstTurn: false,
      firstTurnPending: Boolean(state.firstTurnPending),
      expected: expected.policy,
      cwd: bot?.cwd ?? null,
      params: null,
    };
    if (method === "turn/start") {
      if (state.blocked) {
        throw new Error(`bot_thread_blocked: ${state.blocked.reason ?? "sandbox"}; resume the thread to re-verify its sandbox`);
      }
      const next = { ...params, sandboxPolicy: expected.policy, approvalPolicy: "on-request" };
      // A turn cwd is writable under workspace-write, so the client cannot move it.
      if (bot) next.cwd = bot.cwd;
      // Claim the first-turn rules before any await so concurrent turns (client + queue drain) carry them once.
      // verifyClientResult settles the claim; releaseFirstTurn hands it back when the turn never reached the engine.
      prep.firstTurn = Boolean(
        bot && state.firstTurnPending && bot.personaDelivery === "developer+firstTurn" && !this.firstTurnClaims.has(threadId),
      );
      if (prep.firstTurn) this.firstTurnClaims.add(threadId);
      if (bot && (next.effort === undefined || next.effort === null || next.effort === "")) {
        const effort = await this.resolveEffort(bot.effort, model);
        if (effort) next.effort = effort;
      }
      if (prep.firstTurn) {
        next.input = [{ type: "text", text: buildSessionRules(bot.persona) }, ...(Array.isArray(params.input) ? params.input : [])];
      }
      prep.params = next;
      return prep;
    }
    const next = { ...params, sandbox: expected.mode, approvalPolicy: "on-request" };
    if (bot) next.cwd = bot.cwd;
    const clientConfig = params.config && typeof params.config === "object" && !Array.isArray(params.config) ? params.config : {};
    const config = { ...clientConfig };
    for (const k of Object.keys(config)) if (CLIENT_POLICY_CONFIG_KEY.test(k)) delete config[k];
    const ww = expected.mode === "workspace-write" ? workspaceWriteConfig(bot) : null;
    if (ww) config.sandbox_workspace_write = ww;
    if (Object.keys(config).length) next.config = config;
    else delete next.config;
    if (bot) next.developerInstructions = bot.persona;
    prep.params = next;
    return prep;
  }

  /** Hand the first-turn rules back when the claimed turn never reached the engine. */
  releaseFirstTurn(prep) {
    if (prep?.firstTurn && prep.threadId) this.firstTurnClaims.delete(prep.threadId);
  }

  /** True for a bot thread whose last resume/fork failed the sandbox check. */
  isThreadBlocked(threadId) {
    return Boolean(this.getThreadState(threadId)?.blocked);
  }

  /** After the engine answered: mark the first turn delivered, map forks, and fail closed on a sandbox mismatch. */
  async verifyClientResult(method, prep, result) {
    if (!prep) return { ok: true };
    if (method === "turn/start") {
      if (prep.firstTurn) {
        this.updateThreadState(prep.threadId, { firstTurnPending: false });
        this.firstTurnClaims.delete(prep.threadId);
      }
      return { ok: true };
    }
    const forkedId = typeof result?.thread?.id === "string" && result.thread.id ? result.thread.id : null;
    const target = method === "thread/fork" ? forkedId : prep.threadId;
    if (method === "thread/fork" && target) this.rememberThread(target, prep.botId, { firstTurnPending: prep.firstTurnPending });
    const reported = result && typeof result === "object" ? (result.sandbox ?? null) : null;
    const reason = sandboxMismatch(prep.expected, reported, { cwd: prep.cwd, reportedCwd: result?.cwd ?? null });
    if (!reason) {
      if (target && this.getThreadState(target)?.blocked) this.updateThreadState(target, { blocked: null });
      return { ok: true };
    }
    const record = this.flagSandboxMismatch({ threadId: target, botId: prep.botId, method, reason, expected: prep.expected, reported });
    return { ok: false, ...record };
  }

  /** Block the thread and record the mismatch; alert the channels unless the caller reports it another way. */
  flagSandboxMismatch({ threadId, botId, method, reason, expected, reported, notify = true }) {
    const record = { threadId, botId, method, reason, expected, reported };
    if (threadId) this.updateThreadState(threadId, { blocked: { reason, at: this.now() } });
    this.emit("gateway/botSandboxMismatch", { threadId, runId: null, payload: record });
    if (notify) {
      const botName = this.bots.get(botId)?.name ?? botId;
      void this.safeNotify({
        event: "bot_sandbox_mismatch",
        title: `告警 · ${botName} · 沙箱不符`,
        message: `${method} 回报的沙箱为 ${reported?.type ?? "未回报"}，与 bot 定义（${expected?.type}）不符，已拒绝。重新 resume 并通过校验前，该线程不能开始新一轮。`,
        threadId,
        botId,
        reason,
      });
    }
    return record;
  }

  /** Calendar gaps that will make market-guarded automations skip: the current year, or next year once in December. */
  calendarWarnings(nowMs = this.now()) {
    const parts = new Intl.DateTimeFormat("en-US", {
      ...(this.localTimeZone ? { timeZone: this.localTimeZone } : {}),
      year: "numeric",
      month: "numeric",
    }).formatToParts(new Date(nowMs));
    const year = Number(parts.find((p) => p.type === "year")?.value);
    const month = Number(parts.find((p) => p.type === "month")?.value);
    const out = [];
    for (const c of Object.values(this.calendars)) {
      const years = c?.years && typeof c.years === "object" ? c.years : {};
      if (!years[String(year)]) {
        out.push(`${c.market} 休市日历缺少 ${year} 年数据，相关自动化会按 calendar_missing 全部跳过`);
      } else if (month === 12 && !years[String(year + 1)]) {
        out.push(
          `${c.market} 休市日历还没有 ${year + 1} 年数据：交易所发布次年休市安排后请照原文录入，否则 ${year + 1}-01-01 起相关自动化会按 calendar_missing 跳过`,
        );
      }
    }
    return out;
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
    // A quiet pass is the bot saying "nothing to report": recorded, never pushed.
    if (result.status === "pass" && result.quiet === true) return record;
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

  /**
   * Bot threads from the thread mapping, without engine calls. Newest first; rows without a numeric createdAt sort
   * last; ties break on threadId so the order is stable. Rows that are not a bot mapping are ignored.
   */
  listBotThreads(botId = null) {
    const out = [];
    for (const { key, value } of this.store.listSettingsByPrefix(THREAD_KEY_PREFIX)) {
      const threadId = key.slice(THREAD_KEY_PREFIX.length);
      if (!threadId || !value || typeof value !== "object" || typeof value.botId !== "string" || !value.botId) continue;
      if (botId != null && value.botId !== botId) continue;
      const createdAt = Number.isFinite(value.createdAt) ? value.createdAt : null;
      out.push({ threadId, botId: value.botId, createdAt, blocked: Boolean(value.blocked) });
    }
    const rank = (t) => (t.createdAt === null ? -Infinity : t.createdAt);
    out.sort((a, b) => (rank(b) === rank(a) ? a.threadId.localeCompare(b.threadId) : rank(b) - rank(a)));
    return out;
  }

  /**
   * Newest verification or skip per bot trigger, read from the gateway's own events (most recent 500 of each kind).
   * Map<triggerId, {status: pass|fail|review|skipped, reason, at, runId, threadId, quiet}>.
   */
  latestResults() {
    const events = [
      ...this.store.listEventsLatest({ source: "gateway", kind: "gateway/botVerified", limit: 500 }),
      ...this.store.listEventsLatest({ source: "gateway", kind: "gateway/botSkipped", limit: 500 }),
    ].sort((a, b) => b.seq - a.seq);
    const out = new Map();
    for (const ev of events) {
      const p = ev.payload;
      if (!p || typeof p !== "object" || !parseBotTriggerId(p.triggerId) || out.has(p.triggerId)) continue;
      let entry = null;
      if (ev.kind === "gateway/botSkipped") {
        entry = { status: "skipped", reason: typeof p.reason === "string" ? p.reason : null, runId: null, threadId: null, quiet: false };
      } else if (VERIFIED_STATUSES.has(p.status)) {
        const reason = Array.isArray(p.reasons) && typeof p.reasons[0] === "string" ? p.reasons[0] : null;
        entry = {
          status: p.status,
          reason,
          runId: typeof p.runId === "string" ? p.runId : null,
          threadId: typeof p.threadId === "string" ? p.threadId : null,
          quiet: p.quiet === true,
        };
      }
      if (entry) out.set(p.triggerId, { ...entry, at: ev.createdAt });
    }
    return out;
  }

  /** Trigger state and last result for one automation; shared by listBots and listBotIndex. */
  automationState(botId, automationKey, results) {
    const triggerId = botTriggerId(botId, automationKey);
    const t = this.store.getTrigger(triggerId);
    return {
      triggerId,
      enabled: Boolean(t?.enabled),
      nextRunAt: t?.nextRunAt ?? null,
      lastRunAt: t?.lastRunAt ?? null,
      lastResult: results.get(triggerId) ?? null,
    };
  }

  /** Cheap listing for navigation: no MCP or other engine calls (listBots can take seconds). */
  listBotIndex() {
    const results = this.latestResults();
    const threadCounts = {};
    for (const id of this.bots.keys()) threadCounts[id] = 0;
    for (const t of this.listBotThreads()) threadCounts[t.botId] = (threadCounts[t.botId] ?? 0) + 1;
    return {
      rootExists: this.rootExists,
      bots: [...this.bots.values()].map((bot) => ({
        id: bot.id,
        name: bot.name,
        automations: bot.automations.map((a) => ({ key: a.key, name: a.name, ...this.automationState(bot.id, a.key, results) })),
      })),
      errors: this.errors.map((e) => ({ id: e.id, errors: e.errors })),
      threadCounts,
    };
  }

  async listBots() {
    const results = this.latestResults();
    let mcpServers = [];
    if ([...this.bots.values()].some((b) => b.requires.mcp.length)) {
      try {
        mcpServers = await this.listMcpServersCached();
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
        automations: bot.automations.map((a) => ({
          key: a.key,
          name: a.name,
          cron: a.cron,
          timezone: a.timezone,
          guards: a.guards,
          deliverable: a.deliverable,
          ...this.automationState(bot.id, a.key, results),
        })),
      });
    }
    return {
      rootExists: this.rootExists,
      botsDir: this.botsDir,
      bots,
      errors: this.errors,
      calendars: Object.values(this.calendars).map((c) => ({ market: c.market, years: Object.keys(c.years).sort() })),
      warnings: this.calendarWarnings(),
    };
  }
}
