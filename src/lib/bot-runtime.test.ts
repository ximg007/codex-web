// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from "vitest";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GatewayStore } from "../../server/store.mjs";
import {
  BotRuntime,
  buildSessionRules,
  pickHighestEffort,
  lastAgentMessageFromEvents,
  loadMarketCalendars,
  sandboxMismatch,
} from "../../server/bot-runtime.mjs";

// Fictional fixture and fictional calendar only.
const FIXTURE = fileURLToPath(new URL("../../server/fixtures/bots/demo-bot", import.meta.url));
const PERSONA = readFileSync(join(FIXTURE, "persona.md"), "utf8");
const TZ = "Asia/Shanghai";
const ID = "bot:demo-bot:daily";
const WED = Date.parse("2026-12-16T07:35:00Z"); // Wed 15:35 CST
const SAT = Date.parse("2026-12-19T07:35:00Z");
const HOLIDAY = Date.parse("2026-12-30T07:35:00Z"); // Wed, closed in the fictional calendar
const NEXT_YEAR = Date.parse("2027-01-06T07:35:00Z"); // Wed, year not in calendar

type Req = { method: string; params: Record<string, unknown> };
class FakeEngine {
  requests: Req[] = [];
  mcp: unknown[] = [{ name: "tavily", tools: { search: {} } }];
  failModelList = false;
  startSandbox: unknown = undefined;
  startCwd: unknown = undefined;
  async request(method: string, params?: unknown) {
    this.requests.push({ method, params: (params ?? {}) as Record<string, unknown> });
    if (method === "model/list") {
      if (this.failModelList) throw new Error("down");
      return {
        data: [
          {
            id: "m-a",
            model: "m-a",
            isDefault: true,
            supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "max" }, { reasoningEffort: "high" }],
          },
          { id: "m-b", model: "m-b", isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "ultra" }] },
        ],
      };
    }
    if (method === "mcpServerStatus/list") return { data: this.mcp, nextCursor: null };
    if (method === "thread/start") {
      const p = (params ?? {}) as Record<string, any>;
      const roots = p.config?.sandbox_workspace_write?.writable_roots ?? [];
      const echo =
        p.sandbox === "workspace-write"
          ? { type: "workspaceWrite", writableRoots: roots, networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
          : { type: "readOnly", networkAccess: false };
      return {
        thread: { id: "t-1" },
        ...(this.startCwd === undefined ? {} : { cwd: this.startCwd }),
        sandbox: this.startSandbox === undefined ? echo : this.startSandbox,
      };
    }
    return {};
  }
  methods() {
    return this.requests.map((r) => r.method);
  }
}

let root: string;
let work: string;
let reports: string;
let botDir: string;
let store: InstanceType<typeof GatewayStore>;
let engine: FakeEngine;
let model: string | null;
type EmitFn = (kind: string, ev: { threadId: string | null; runId: string | null; payload: Record<string, unknown> }) => void;
type NotifyFn = (p: Record<string, unknown>) => Promise<unknown>;
type RunStatus = NonNullable<Parameters<GatewayStore["createRun"]>[0]["status"]>;
let emit: Mock<EmitFn>;
let notify: Mock<NotifyFn>;

function patchBot(fn: (b: Record<string, any>) => void) {
  const p = join(botDir, "bot.json");
  const b = JSON.parse(readFileSync(p, "utf8"));
  fn(b);
  writeFileSync(p, JSON.stringify(b, null, 2));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bot-runtime-"));
  work = join(root, "work");
  reports = join(work, "reports");
  mkdirSync(reports, { recursive: true });
  mkdirSync(join(root, "skills", "grokbot-demo"), { recursive: true });
  writeFileSync(join(root, "skills", "grokbot-demo", "SKILL.md"), "# demo\n");
  mkdirSync(join(root, "cal"));
  writeFileSync(
    join(root, "cal", "cn-a-market-closures.json"),
    JSON.stringify({
      market: "cn-a",
      timeZone: TZ,
      years: {
        "2026": {
          closures: ["2026-12-30"],
          source: { title: "测试用虚构日历", url: "https://example.invalid/cal", recordedAt: "2026-12-16" },
        },
      },
    }),
  );
  botDir = join(root, "bots", "demo-bot");
  cpSync(FIXTURE, botDir, { recursive: true });
  patchBot((b) => {
    b.cwd = work;
    b.writableRoots = [reports];
    b.requires = { paths: [work], skills: ["grokbot-demo"], mcp: ["tavily"] };
    b.automations[0].deliverable = { kind: "file", dir: reports, glob: "*.md", mustContain: ["as_of"] };
  });
  store = new GatewayStore(join(root, "gateway.db"));
  engine = new FakeEngine();
  model = null;
  emit = vi.fn<EmitFn>();
  notify = vi.fn<NotifyFn>(async () => []);
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

function make(over: Partial<ConstructorParameters<typeof BotRuntime>[0]> = {}) {
  const rt = new BotRuntime({
    store,
    getEngine: () => engine,
    botsDir: join(root, "bots"),
    calendarsDir: join(root, "cal"),
    skillsRoot: join(root, "skills"),
    homeDir: root,
    localTimeZone: TZ,
    getModel: () => model,
    emit,
    notify,
    now: () => WED,
    ...over,
  });
  rt.reload();
  return rt;
}

const fire = (rt: BotRuntime, at: number, scheduledFor: number | null = at, triggerId = ID) =>
  rt.prepareFire({
    trigger: { ...(store.getTrigger(triggerId) ?? {}), triggerId },
    eventPayload: scheduledFor === null ? {} : { scheduledFor },
    firedAt: at,
  });
const reasonOf = (r: unknown) => (r as { reason?: string } | null)?.reason;
const ROOTS = () => ({ sandbox_workspace_write: { writable_roots: [reports] } });
const WWP = () => ({ type: "workspaceWrite", writableRoots: [reports], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false });

describe("reload / listBots", () => {
  it("syncs a disabled trigger and lists the bot with dependency status, without the persona text", async () => {
    const rt = make();
    expect(store.getTrigger(ID)).toMatchObject({ enabled: false, cwd: work, sandboxProfile: "workspace-write" });
    const list = await rt.listBots();
    expect(list.rootExists).toBe(true);
    expect(list.errors).toEqual([]);
    expect(list.calendars).toEqual([{ market: "cn-a", years: ["2026"] }]);
    expect(list.bots).toHaveLength(1);
    expect(list.bots[0]).toMatchObject({
      id: "demo-bot",
      name: "示例 bot",
      personaChars: PERSONA.length,
      dependencies: { ok: true, missing: [] },
      automations: [{ key: "daily", name: "示例日报", triggerId: ID, enabled: false, nextRunAt: null, lastRunAt: null }],
    });
    expect(list.bots[0]).not.toHaveProperty("persona");
  });

  it("isolates a broken bot into errors", () => {
    mkdirSync(join(root, "bots", "broken"));
    writeFileSync(join(root, "bots", "broken", "bot.json"), "{");
    const res = make().reload();
    expect(res.bots).toEqual(["demo-bot"]);
    expect(res.errors.map((e) => e.id)).toEqual(["broken"]);
  });
});

describe("prepareFire", () => {
  it("returns null for non-bot triggers without touching the engine", async () => {
    const rt = make();
    expect(await rt.prepareFire({ trigger: { triggerId: "3f1c-uuid" }, eventPayload: {}, firedAt: WED })).toBeNull();
    expect(engine.requests).toEqual([]);
  });

  it("injects persona, writable roots, highest effort and the first-turn rules on a trading day", async () => {
    const res = await fire(make(), WED);
    expect(res).toEqual({
      threadStart: { developerInstructions: PERSONA, config: ROOTS() },
      threadResume: { cwd: work, config: ROOTS() },
      turnStart: { effort: "max", sandboxPolicy: WWP(), approvalPolicy: "on-request" },
      inputPrefix: [{ type: "text", text: buildSessionRules(PERSONA) }],
      meta: { botId: "demo-bot", automationKey: "daily" },
      onThread: expect.any(Function),
    });
    expect(buildSessionRules(PERSONA)).toContain("会话规则");
    expect(buildSessionRules(PERSONA)).toContain(PERSONA.trimEnd());
  });

  it("resolves highest effort against the model the gateway will use", async () => {
    model = "m-b";
    expect(await fire(make(), WED)).toMatchObject({ turnStart: { effort: "ultra" } });
  });

  it("passes an explicit effort through and omits the prefix for developer-only delivery", async () => {
    patchBot((b) => {
      b.effort = "high";
      b.personaDelivery = "developer";
    });
    const res = await fire(make(), WED);
    expect(res).toMatchObject({ turnStart: { effort: "high" }, inputPrefix: [] });
    expect(engine.methods()).not.toContain("model/list");
  });

  it("omits effort when the model list is unavailable", async () => {
    engine.failModelList = true;
    expect(await fire(make(), WED)).toMatchObject({ turnStart: {} });
  });

  it("sends no writable-roots config for a read-only bot", async () => {
    patchBot((b) => {
      b.sandbox = "read-only";
      delete b.writableRoots;
    });
    expect(await fire(make(), WED)).toMatchObject({ threadStart: { developerInstructions: PERSONA }, threadResume: {} });
    const res = (await fire(make(), WED)) as { threadStart: Record<string, unknown> };
    expect(res.threadStart).not.toHaveProperty("config");
  });

  it.each([
    ["weekend", SAT, "market_closed"],
    ["holiday", HOLIDAY, "market_closed"],
    ["year missing from calendar", NEXT_YEAR, "calendar_missing"],
  ])("skips on %s", async (_label, at, reason) => {
    const res = await fire(make(), at);
    expect(res).toMatchObject({ skip: true, reason, detail: { botId: "demo-bot", automationKey: "daily" } });
  });

  it("skips a scheduled run that wakes up past maxLatenessMs, but not a manual run", async () => {
    const rt = make();
    expect(reasonOf(await fire(rt, WED, WED - 3 * 3_600_000))).toBe("missed_window");
    expect(reasonOf(await fire(rt, WED, null))).toBeUndefined();
  });

  it("skips when a required skill or MCP server is missing", async () => {
    rmSync(join(root, "skills"), { recursive: true, force: true });
    expect(reasonOf(await fire(make(), WED))).toBe("dependency_missing");
    mkdirSync(join(root, "skills", "grokbot-demo"), { recursive: true });
    writeFileSync(join(root, "skills", "grokbot-demo", "SKILL.md"), "# demo\n");
    engine.mcp = [];
    const res = await fire(make(), WED);
    expect(res).toMatchObject({ skip: true, reason: "dependency_missing" });
  });

  it("fails closed for unknown bots, removed automations and bots that stopped validating", async () => {
    const rt = make();
    expect(reasonOf(await fire(rt, WED, WED, "bot:ghost:daily"))).toBe("bot_unavailable");
    expect(reasonOf(await fire(rt, WED, WED, "bot:demo-bot:weekly"))).toBe("automation_unavailable");
    appendFileSync(join(botDir, "persona.md"), "\n未登记的改动\n");
    expect(rt.reload().sync.held).toEqual([ID]);
    expect(reasonOf(await fire(rt, WED))).toBe("bot_unavailable");
  });
});

describe("dryRun", () => {
  it("reports the launch plan without starting a thread", async () => {
    const res = await make().dryRun("demo-bot", "daily");
    expect(res).toMatchObject({
      ok: true,
      triggerId: ID,
      wouldSkip: false,
      skipReason: null,
      plan: { cwd: work, sandbox: "workspace-write", approvalPolicy: "on-request", config: ROOTS(), effort: "max" },
    });
    expect(String((res.plan as { prompt: string }).prompt)).toContain("as_of");
    expect(engine.methods()).not.toContain("thread/start");
    expect(engine.methods()).not.toContain("turn/start");
  });

  it("shows the skip reason and rejects unknown targets", async () => {
    const rt = make();
    expect(await rt.dryRun("demo-bot", "daily", SAT)).toMatchObject({ ok: true, wouldSkip: true, skipReason: "market_closed" });
    expect(await rt.dryRun("demo-bot", "nope")).toMatchObject({ ok: false, reason: "automation_unavailable" });
  });
});

describe("startThread / thread mapping", () => {
  it("starts an interactive bot thread with persona and sandbox, and remembers it", async () => {
    const rt = make();
    expect(await rt.startThread("demo-bot")).toEqual({ threadId: "t-1", botId: "demo-bot", path: "/chat?thread=t-1" });
    const start = engine.requests.find((r) => r.method === "thread/start");
    expect(start?.params).toEqual({
      developerInstructions: PERSONA,
      config: ROOTS(),
      cwd: work,
      sandbox: "workspace-write",
      approvalPolicy: "on-request",
    });
    expect(rt.getThreadBot("t-1")).toBe("demo-bot");
    expect(rt.getThreadState("t-1")).toMatchObject({ botId: "demo-bot", firstTurnPending: true });
    expect(await rt.startThread("ghost")).toBeNull();
  });

  it("passes the gateway model when one is configured", async () => {
    model = "m-b";
    await make().startThread("demo-bot");
    expect(engine.requests.find((r) => r.method === "thread/start")?.params.model).toBe("m-b");
  });

  it("maps threads started by bot triggers, with the first turn already delivered", () => {
    const rt = make();
    rt.onTriggerFired({ triggerId: ID, threadId: "t-9", meta: { botId: "demo-bot", automationKey: "daily" } });
    rt.onTriggerFired({ triggerId: "3f1c-uuid", threadId: "t-8" });
    expect(rt.getThreadState("t-9")).toMatchObject({ botId: "demo-bot", firstTurnPending: false });
    expect(rt.getThreadBot("t-8")).toBeNull();
  });
});

describe("onTriggerSkipped", () => {
  it("records market_closed silently", async () => {
    await make().onTriggerSkipped({ triggerId: ID, triggerName: "x", reason: "market_closed", detail: {} });
    expect(emit).toHaveBeenCalledWith("gateway/botSkipped", {
      threadId: null,
      runId: null,
      payload: { triggerId: ID, botId: "demo-bot", automationKey: "daily", reason: "market_closed", detail: {} },
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("notifies for other skip reasons and ignores non-bot triggers", async () => {
    const rt = make();
    await rt.onTriggerSkipped({ triggerId: ID, reason: "dependency_missing", detail: { missing: ["skill:x"] } });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: "跳过 · 示例 bot · 示例日报", message: expect.stringContaining("skill:x") }),
    );
    expect(await rt.onTriggerSkipped({ triggerId: "3f1c-uuid", reason: "x" })).toBeNull();
    expect(emit).toHaveBeenCalledTimes(1);
  });
});

describe("onRunCompleted", () => {
  function run(status: RunStatus = "completed", text: string | null = "完成，as_of 已写明") {
    const created = store.createRun({ threadId: "t-1", triggerId: ID, status, startedAt: Date.now() - 1000 });
    const runId = String((created as { runId: string }).runId);
    if (text !== null) {
      store.appendEvent({
        threadId: "t-1",
        runId,
        source: "upstream",
        kind: "item/completed",
        payload: { threadId: "t-1", item: { type: "agentMessage", id: "i1", text } },
      });
    }
    return store.getRun(runId)!;
  }

  it("passes when a new report with the required text exists, and notifies 通过", async () => {
    const rt = make();
    const r = run();
    writeFileSync(join(reports, "r.md"), "as_of: 2026-12-16\n");
    const rec = await rt.onRunCompleted(r);
    expect(rec).toMatchObject({ status: "pass", file: join(reports, "r.md"), botId: "demo-bot", runId: r.runId });
    expect(emit).toHaveBeenCalledWith("gateway/botVerified", expect.objectContaining({ runId: r.runId, threadId: "t-1" }));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: "通过 · 示例 bot · 示例日报" }));
  });

  it("fails when no report was written", async () => {
    const rec = await make().onRunCompleted(run());
    expect(rec).toMatchObject({ status: "fail", reasons: ["no_new_file"] });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: "未通过 · 示例 bot · 示例日报", message: expect.stringContaining("no_new_file") }),
    );
  });

  it("fails a run that did not complete", async () => {
    expect(await make().onRunCompleted(run("failed"))).toMatchObject({ status: "fail", reasons: ["run_failed"] });
  });

  it("checks the last agent message for a message contract", async () => {
    patchBot((b) => (b.automations[0].deliverable = { kind: "message", mustContain: ["as_of"] }));
    expect(await make().onRunCompleted(run())).toMatchObject({ status: "pass" });
  });

  it("ignores non-bot runs and survives a failing notifier", async () => {
    const rt = make();
    const plain = store.createRun({ threadId: "t-2", triggerId: "3f1c-uuid", status: "completed" });
    expect(await rt.onRunCompleted(store.getRun(String((plain as { runId: string }).runId))!)).toBeNull();
    notify.mockRejectedValue(new Error("down"));
    await expect(rt.onRunCompleted(run())).resolves.toMatchObject({ status: "fail" });
  });
});

describe("helpers", () => {
  it("pickHighestEffort orders efforts and accepts strings or objects", () => {
    expect(pickHighestEffort([{ reasoningEffort: "low" }, { reasoningEffort: "xhigh" }, { reasoningEffort: "high" }])).toBe("xhigh");
    expect(pickHighestEffort(["medium", "ultra", "max"])).toBe("ultra");
    expect(pickHighestEffort([{ reasoningEffort: "weird" }])).toBeNull();
    expect(pickHighestEffort(null)).toBeNull();
  });

  it("lastAgentMessageFromEvents returns the latest agent message", () => {
    const ev = (text: string, type = "agentMessage") => ({ kind: "item/completed", payload: { item: { type, text } } });
    expect(lastAgentMessageFromEvents([ev("a"), ev("x", "reasoning"), ev("b")])).toBe("b");
    expect(lastAgentMessageFromEvents([])).toBeNull();
  });

  it("loadMarketCalendars tolerates a missing directory", () => {
    expect(loadMarketCalendars(join(root, "none"))).toEqual({});
  });
});

describe("client request guard (bot threads)", () => {
  const WW = (roots: string[]) => ({ type: "workspaceWrite", writableRoots: roots, networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false });
  const mapped = () => {
    const rt = make();
    rt.rememberThread("t-1", "demo-bot", { firstTurnPending: true });
    return rt;
  };

  it("ignores non-bot threads and unrelated methods", async () => {
    const rt = mapped();
    expect(await rt.prepareClientRequest("thread/resume", { threadId: "other" })).toBeNull();
    expect(await rt.prepareClientRequest("thread/read", { threadId: "t-1" })).toBeNull();
    expect(await rt.prepareClientRequest("turn/start", null)).toBeNull();
  });

  it("restates sandbox, approval, writable roots and persona on resume, overriding the client", async () => {
    const rt = mapped();
    const prep = await rt.prepareClientRequest("thread/resume", {
      threadId: "t-1",
      sandbox: "danger-full-access",
      approvalPolicy: "never",
      excludeTurns: true,
      config: { sandbox_mode: "danger-full-access", model_verbosity: "low" },
    });
    expect(prep).toMatchObject({ botId: "demo-bot", threadId: "t-1", firstTurn: false });
    expect(prep!.params).toEqual({
      threadId: "t-1",
      sandbox: "workspace-write",
      approvalPolicy: "on-request",
      excludeTurns: true,
      cwd: work,
      developerInstructions: PERSONA,
      config: { model_verbosity: "low", ...ROOTS() },
    });
  });

  it("applies the same restatement to fork", async () => {
    const prep = await mapped().prepareClientRequest("thread/fork", { threadId: "t-1", sandbox: "danger-full-access" });
    expect(prep!.params).toMatchObject({ sandbox: "workspace-write", approvalPolicy: "on-request", config: ROOTS(), developerInstructions: PERSONA });
  });

  it("turn/start forces the sandbox policy, picks the highest effort for the thread model, and prefixes the first turn once", async () => {
    const rt = mapped();
    const input = [{ type: "text", text: "你好" }];
    const prep = await rt.prepareClientRequest(
      "turn/start",
      { threadId: "t-1", input, sandboxPolicy: { type: "dangerFullAccess" }, approvalPolicy: "never" },
      { model: "m-b" },
    );
    expect(prep!.firstTurn).toBe(true);
    expect(prep!.params.sandboxPolicy).toEqual(WW([reports]));
    expect(prep!.params.approvalPolicy).toBe("on-request");
    expect(prep!.params.effort).toBe("ultra");
    expect(prep!.params.input).toEqual([{ type: "text", text: buildSessionRules(PERSONA) }, ...input]);
    // The prefix counts as delivered only once the request succeeded.
    expect(rt.getThreadState("t-1")?.firstTurnPending).toBe(true);
    expect(await rt.verifyClientResult("turn/start", prep, { turn: { id: "x" } })).toEqual({ ok: true });
    expect(rt.getThreadState("t-1")?.firstTurnPending).toBe(false);
    const second = await rt.prepareClientRequest("turn/start", { threadId: "t-1", input, effort: "low" }, { model: "m-b" });
    expect(second!.firstTurn).toBe(false);
    expect(second!.params.input).toEqual(input);
    expect(second!.params.effort).toBe("low");
  });

  it("uses the gateway default model for effort when the thread model is unknown", async () => {
    const prep = await mapped().prepareClientRequest("turn/start", { threadId: "t-1", input: [] });
    expect(prep!.params.effort).toBe("max");
  });

  it("passes a matching sandbox and fails closed on a fallback until a good resume", async () => {
    const rt = mapped();
    const prep = await rt.prepareClientRequest("thread/resume", { threadId: "t-1" });
    expect(await rt.verifyClientResult("thread/resume", prep, { sandbox: WW([reports]) })).toEqual({ ok: true });
    const bad = await rt.verifyClientResult("thread/resume", prep, { sandbox: { type: "dangerFullAccess" } });
    expect(bad).toMatchObject({ ok: false, reason: "sandbox_mismatch", threadId: "t-1", botId: "demo-bot" });
    expect(emit).toHaveBeenCalledWith(
      "gateway/botSandboxMismatch",
      expect.objectContaining({ threadId: "t-1", payload: expect.objectContaining({ reason: "sandbox_mismatch" }) }),
    );
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: "告警 · 示例 bot · 沙箱不符" }));
    await expect(rt.prepareClientRequest("turn/start", { threadId: "t-1", input: [] })).rejects.toThrow(/bot_thread_blocked/);
    expect(await rt.verifyClientResult("thread/resume", prep, { sandbox: WW([reports]) })).toEqual({ ok: true });
    expect(await rt.prepareClientRequest("turn/start", { threadId: "t-1", input: [] })).not.toBeNull();
  });

  it("treats extra or missing writable roots and an unreported sandbox as mismatches", async () => {
    const rt = mapped();
    const prep = await rt.prepareClientRequest("thread/resume", { threadId: "t-1" });
    expect(reasonOf(await rt.verifyClientResult("thread/resume", prep, { sandbox: WW([reports, work]) }))).toBe("writable_roots_mismatch");
    expect(reasonOf(await rt.verifyClientResult("thread/resume", prep, { sandbox: WW([]) }))).toBe("writable_roots_mismatch");
    expect(reasonOf(await rt.verifyClientResult("thread/resume", prep, { thread: {} }))).toBe("sandbox_unreported");
  });

  it("maps a fork to the same bot and verifies the forked thread", async () => {
    const rt = mapped();
    const prep = await rt.prepareClientRequest("thread/fork", { threadId: "t-1" });
    expect(await rt.verifyClientResult("thread/fork", prep, { thread: { id: "t-2" }, sandbox: WW([reports]) })).toEqual({ ok: true });
    expect(rt.getThreadState("t-2")).toMatchObject({ botId: "demo-bot", firstTurnPending: true });
    const bad = await rt.verifyClientResult("thread/fork", prep, { thread: { id: "t-3" }, sandbox: { type: "dangerFullAccess" } });
    expect(bad).toMatchObject({ ok: false, threadId: "t-3" });
    expect(rt.getThreadState("t-3")?.blocked).toMatchObject({ reason: "sandbox_mismatch" });
    expect(rt.getThreadState("t-1")?.blocked ?? null).toBeNull();
  });

  it("falls back to read-only when the bot definition is gone", async () => {
    const rt = mapped();
    rt.rememberThread("t-5", "ghost-bot", { firstTurnPending: true });
    const prep = await rt.prepareClientRequest("thread/resume", { threadId: "t-5", sandbox: "danger-full-access" });
    expect(prep!.params).toEqual({ threadId: "t-5", sandbox: "read-only", approvalPolicy: "on-request" });
    const turn = await rt.prepareClientRequest("turn/start", { threadId: "t-5", input: [] });
    expect(turn!.params.sandboxPolicy).toEqual({ type: "readOnly", networkAccess: false });
    expect(turn!.firstTurn).toBe(false);
    expect(turn!.params).not.toHaveProperty("effort");
    expect(await rt.verifyClientResult("thread/resume", prep, { sandbox: { type: "readOnly", networkAccess: false } })).toEqual({ ok: true });
  });

  it("read-only bots get no writable-roots config", async () => {
    patchBot((b) => {
      b.sandbox = "read-only";
      b.writableRoots = [];
    });
    const prep = await mapped().prepareClientRequest("thread/resume", { threadId: "t-1", config: { sandbox_workspace_write: { writable_roots: ["/"] } } });
    expect(prep!.params).toEqual({ threadId: "t-1", sandbox: "read-only", approvalPolicy: "on-request", cwd: work, developerInstructions: PERSONA });
  });
});

type OnThread = (ctx: { threadId: string; method: string; result: unknown }) => Promise<{ ok: boolean; reason?: string }>;
const onThreadOf = (r: unknown) => (r as { onThread: OnThread }).onThread;

describe("trigger path hardening", () => {
  it("skips a bot trigger whose stored row drifted from the definition, before touching the engine", async () => {
    const rt = make();
    store.updateTrigger(ID, { sandboxProfile: "danger-full-access", promptTemplate: "改过的提示词" });
    const res = await fire(rt, WED);
    expect(res).toMatchObject({ skip: true, reason: "definition_drift", detail: { botId: "demo-bot", automationKey: "daily" } });
    expect([...(res as { detail: { fields: string[] } }).detail.fields].sort()).toEqual(["promptTemplate", "sandboxProfile"]);
    expect(engine.requests).toEqual([]);
  });

  it("maps the started thread before its first turn and accepts the bot sandbox", async () => {
    const rt = make();
    const out = await onThreadOf(await fire(rt, WED))({ threadId: "t-7", method: "thread/start", result: { thread: { id: "t-7" }, sandbox: WWP() } });
    expect(out).toEqual({ ok: true });
    expect(rt.getThreadState("t-7")).toMatchObject({ botId: "demo-bot", firstTurnPending: true });
    expect(rt.getThreadState("t-7")?.blocked ?? null).toBeNull();
  });

  it("fails closed and blocks the thread when the started thread reports another sandbox", async () => {
    const rt = make();
    const out = await onThreadOf(await fire(rt, WED))({ threadId: "t-7", method: "thread/start", result: { sandbox: { type: "dangerFullAccess" } } });
    expect(out).toMatchObject({ ok: false, reason: "sandbox_mismatch" });
    expect(rt.getThreadState("t-7")).toMatchObject({ botId: "demo-bot", blocked: { reason: "sandbox_mismatch" } });
    expect(emit).toHaveBeenCalledWith("gateway/botSandboxMismatch", expect.objectContaining({ threadId: "t-7" }));
    expect(notify).not.toHaveBeenCalled();
  });

  it("treats reported network access as a mismatch", async () => {
    const out = await onThreadOf(await fire(make(), WED))({ threadId: "t-7", method: "thread/start", result: { sandbox: { ...WWP(), networkAccess: true } } });
    expect(out).toMatchObject({ ok: false, reason: "network_access_mismatch" });
  });

  it("startThread keeps the mapping, blocks the thread and rejects a mismatched sandbox", async () => {
    engine.startSandbox = { type: "dangerFullAccess" };
    const rt = make();
    await expect(rt.startThread("demo-bot")).rejects.toMatchObject({ code: "bot_sandbox_mismatch", statusCode: 502 });
    expect(rt.getThreadState("t-1")).toMatchObject({ botId: "demo-bot", blocked: { reason: "sandbox_mismatch" } });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("rejects review/start on bot threads and checks the block before compaction", async () => {
    const rt = make();
    rt.rememberThread("t-1", "demo-bot");
    await expect(rt.prepareClientRequest("review/start", { threadId: "t-1", target: { type: "uncommittedChanges" } })).rejects.toThrow(/bot_thread_method_blocked/);
    await expect(rt.prepareClientRequest("thread/shellCommand", { threadId: "t-1", command: "ls" })).rejects.toThrow(/bot_thread_method_blocked/);
    expect(await rt.prepareClientRequest("review/start", { threadId: "other", target: { type: "uncommittedChanges" } })).toBeNull();
    expect(await rt.prepareClientRequest("thread/compact/start", { threadId: "t-1" })).toBeNull();
    rt.updateThreadState("t-1", { blocked: { reason: "sandbox_mismatch", at: WED } });
    await expect(rt.prepareClientRequest("thread/compact/start", { threadId: "t-1" })).rejects.toThrow(/bot_thread_blocked/);
  });

  it("strips every client sandbox* config key on resume", async () => {
    const rt = make();
    rt.rememberThread("t-1", "demo-bot");
    const prep = await rt.prepareClientRequest("thread/resume", {
      threadId: "t-1",
      config: { "sandbox_workspace_write.network_access": true, sandbox_permissions: ["disk-full-write-access"], model_verbosity: "low" },
    });
    expect(prep!.params.config).toEqual({ model_verbosity: "low", ...ROOTS() });
  });

  it("warns in December when next year's market calendar is missing", async () => {
    const list = await make().listBots();
    expect(list.warnings).toEqual([expect.stringMatching(/cn-a.*2027/)]);
  });
});

describe("dryRun drift", () => {
  it("reports the same definition_drift skip a real fire would hit", async () => {
    const rt = make();
    store.updateTrigger(ID, { promptTemplate: "改过的提示词" });
    const res = await rt.dryRun("demo-bot", "daily", WED);
    expect(res).toMatchObject({ ok: true, wouldSkip: true, skipReason: "definition_drift", skipDetail: { fields: ["promptTemplate"] } });
    expect(engine.methods()).not.toContain("thread/start");
  });
});

describe("network access (bot.json network)", () => {
  const WWN = () => ({ ...WWP(), networkAccess: true });
  const netOn = () => patchBot((b) => (b.network = true));

  it("keeps network off by default: no network_access config and networkAccess=false on the turn", async () => {
    const res = (await fire(make(), WED)) as { threadStart: Record<string, any>; turnStart: Record<string, any> };
    expect(res.threadStart.config).toEqual(ROOTS());
    expect(res.turnStart.sandboxPolicy).toEqual(WWP());
  });

  it("declares network access on thread/start config, resume and the turn sandbox policy", async () => {
    netOn();
    const res = (await fire(make(), WED)) as { threadStart: Record<string, any>; threadResume: Record<string, any>; turnStart: Record<string, any> };
    expect(res.threadStart.config).toEqual({ sandbox_workspace_write: { writable_roots: [reports], network_access: true } });
    expect(res.threadResume.config).toEqual({ sandbox_workspace_write: { writable_roots: [reports], network_access: true } });
    expect(res.turnStart.sandboxPolicy).toEqual(WWN());
  });

  it("restates network access when a client resumes or starts a turn on a network bot thread", async () => {
    netOn();
    const rt = make();
    rt.rememberThread("t-1", "demo-bot", { firstTurnPending: false });
    const resume = await rt.prepareClientRequest("thread/resume", { threadId: "t-1" });
    expect(resume!.params.config).toEqual({ sandbox_workspace_write: { writable_roots: [reports], network_access: true } });
    const turn = await rt.prepareClientRequest("turn/start", { threadId: "t-1", input: [] });
    expect(turn!.params.sandboxPolicy).toEqual(WWN());
  });

  it("compares network access strictly in both directions", async () => {
    netOn();
    const ok = await onThreadOf(await fire(make(), WED))({ threadId: "t-7", method: "thread/start", result: { sandbox: WWN() } });
    expect(ok).toEqual({ ok: true });
    const off = await onThreadOf(await fire(make(), WED))({ threadId: "t-8", method: "thread/start", result: { sandbox: WWP() } });
    expect(off).toMatchObject({ ok: false, reason: "network_access_mismatch" });
  });

  it("dry run shows the network flag", async () => {
    netOn();
    const res = (await make().dryRun("demo-bot", "daily", WED)) as Record<string, any>;
    expect(JSON.stringify(res)).toContain("\"network_access\":true");
  });
});

describe("quiet message contract (quietWhen)", () => {
  const Q = { kind: "message", mustContain: ["研究辅助，不构成投资建议"], quietWhen: "NO_SIGNAL" };
  function runWith(text: string) {
    const created = store.createRun({ threadId: "t-1", triggerId: ID, status: "completed", startedAt: Date.now() - 1000 });
    const runId = String((created as { runId: string }).runId);
    store.appendEvent({
      threadId: "t-1",
      runId,
      source: "upstream",
      kind: "item/completed",
      payload: { threadId: "t-1", item: { type: "agentMessage", id: "i1", text } },
    });
    return store.getRun(runId)!;
  }

  it("records a quiet pass as an event without notifying", async () => {
    patchBot((b) => (b.automations[0].deliverable = Q));
    const rec = await make().onRunCompleted(runWith("NO_SIGNAL"));
    expect(rec).toMatchObject({ status: "pass", quiet: true });
    expect(emit).toHaveBeenCalledWith("gateway/botVerified", expect.objectContaining({ payload: expect.objectContaining({ quiet: true }) }));
    expect(notify).not.toHaveBeenCalled();
  });

  it("notifies a signal with the reply excerpt as the body", async () => {
    patchBot((b) => (b.automations[0].deliverable = Q));
    await make().onRunCompleted(runWith("新奥股份 600803 跌破止损 17.9。研究辅助，不构成投资建议"));
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: "通过 · 示例 bot · 示例日报", message: expect.stringContaining("新奥股份 600803 跌破止损") }),
    );
  });

  it("notifies 未通过 when the reply is neither quiet nor a complete signal", async () => {
    patchBot((b) => (b.automations[0].deliverable = Q));
    await make().onRunCompleted(runWith("今天看了一下，没什么"));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: "未通过 · 示例 bot · 示例日报" }));
  });
});

describe("cwd-aware sandbox check (daemon omits cwd from writableRoots)", () => {
  const WW = (roots: string[]) => ({ type: "workspaceWrite", writableRoots: roots, networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false });
  const withCwdRoot = () => patchBot((b) => (b.writableRoots = [work, reports]));
  const mapped = () => {
    const rt = make();
    rt.rememberThread("t-1", "demo-bot", { firstTurnPending: true });
    return rt;
  };

  it("treats the reported cwd as writable only when it is the bot cwd", () => {
    const expected = WW(["/p", "/r"]);
    expect(sandboxMismatch(expected, WW(["/r"]), { cwd: "/p", reportedCwd: "/p" })).toBeNull();
    expect(sandboxMismatch(expected, WW(["/p", "/r"]), { cwd: "/p", reportedCwd: "/p/" })).toBeNull();
    expect(sandboxMismatch(WW(["/r"]), WW(["/p", "/r"]), { cwd: "/p", reportedCwd: "/p" })).toBeNull();
    expect(sandboxMismatch(expected, WW(["/r"]), { cwd: "/p", reportedCwd: "/" })).toBe("cwd_mismatch");
    expect(sandboxMismatch(expected, WW(["/r"]))).toBe("writable_roots_mismatch");
    expect(sandboxMismatch(expected, WW(["/r"]), { cwd: "/p" })).toBe("writable_roots_mismatch");
    expect(sandboxMismatch(expected, WW(["/r", "/x"]), { cwd: "/p", reportedCwd: "/p" })).toBe("writable_roots_mismatch");
    const ro = { type: "readOnly", networkAccess: false };
    expect(sandboxMismatch(ro, ro, { cwd: "/p", reportedCwd: "/q" })).toBe("cwd_mismatch");
    expect(sandboxMismatch(ro, ro, { cwd: "/p", reportedCwd: "/p" })).toBeNull();
  });

  it("accepts a resume whose daemon reports the bot cwd and drops it from writableRoots", async () => {
    withCwdRoot();
    const rt = mapped();
    const prep = await rt.prepareClientRequest("thread/resume", { threadId: "t-1" });
    expect(await rt.verifyClientResult("thread/resume", prep, { cwd: work, sandbox: WW([reports]) })).toEqual({ ok: true });
    expect(reasonOf(await rt.verifyClientResult("thread/resume", prep, { cwd: root, sandbox: WW([reports]) }))).toBe("cwd_mismatch");
    expect(rt.getThreadState("t-1")?.blocked).toMatchObject({ reason: "cwd_mismatch" });
  });

  it("pins the bot cwd on client resume and fork", async () => {
    const rt = mapped();
    for (const m of ["thread/resume", "thread/fork"]) {
      const prep = await rt.prepareClientRequest(m, { threadId: "t-1", cwd: "/" });
      expect(prep!.params.cwd).toBe(work);
    }
    const turn = await rt.prepareClientRequest("turn/start", { threadId: "t-1", input: [], cwd: "/" });
    expect(turn!.params.cwd).toBe(work);
  });

  it("trigger path accepts the started thread and restates cwd for a reused thread resume", async () => {
    withCwdRoot();
    const rt = make();
    const prepared = await fire(rt, WED);
    expect((prepared as { threadResume: Record<string, unknown> }).threadResume.cwd).toBe(work);
    const out = await onThreadOf(prepared)({ threadId: "t-7", method: "thread/start", result: { thread: { id: "t-7" }, cwd: work, sandbox: WW([reports]) } });
    expect(out).toEqual({ ok: true });
  });

  it("startThread accepts a daemon that drops the cwd from writableRoots", async () => {
    withCwdRoot();
    engine.startSandbox = WW([reports]);
    engine.startCwd = work;
    expect(await make().startThread("demo-bot")).toMatchObject({ threadId: "t-1", botId: "demo-bot" });
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("T13 review fixes (runtime)", () => {
  const modelLists = (e: FakeEngine) => e.requests.filter((r) => r.method === "model/list").length;
  const hasRules = (p: unknown) => JSON.stringify((p as { params?: unknown } | null)?.params ?? {}).includes("【会话规则】");

  it("M-1 reports whether a bot thread is blocked", async () => {
    const rt = make();
    rt.rememberThread("t-1", "demo-bot", { firstTurnPending: true });
    expect(rt.isThreadBlocked("t-1")).toBe(false);
    expect(rt.isThreadBlocked("plain")).toBe(false);
    const prep = await rt.prepareClientRequest("thread/resume", { threadId: "t-1" });
    await rt.verifyClientResult("thread/resume", prep, { sandbox: { type: "dangerFullAccess" } });
    expect(rt.isThreadBlocked("t-1")).toBe(true);
  });

  it("M-2 claims the first-turn rules before any await so concurrent turns carry them once", async () => {
    const rt = make();
    rt.rememberThread("t-1", "demo-bot", { firstTurnPending: true });
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const orig = engine.request.bind(engine);
    engine.request = async (method: string, params?: unknown) => {
      if (method === "model/list") await gate;
      return orig(method, params);
    };
    const a = rt.prepareClientRequest("turn/start", { threadId: "t-1", input: [] });
    const b = rt.prepareClientRequest("turn/start", { threadId: "t-1", input: [] });
    release();
    const preps = await Promise.all([a, b]);
    expect(preps.filter((p) => p?.firstTurn)).toHaveLength(1);
    expect(preps.filter(hasRules)).toHaveLength(1);
  });

  it("M-2 hands the rules back when the claimed turn was not delivered", async () => {
    const rt = make();
    rt.rememberThread("t-1", "demo-bot", { firstTurnPending: true });
    const first = await rt.prepareClientRequest("turn/start", { threadId: "t-1", input: [] });
    expect(first!.firstTurn).toBe(true);
    const meanwhile = await rt.prepareClientRequest("turn/start", { threadId: "t-1", input: [] });
    expect(meanwhile!.firstTurn).toBe(false);
    rt.releaseFirstTurn(first);
    const retry = await rt.prepareClientRequest("turn/start", { threadId: "t-1", input: [] });
    expect(retry!.firstTurn).toBe(true);
    await rt.verifyClientResult("turn/start", retry, { turn: { id: "x" } });
    expect(rt.getThreadState("t-1")?.firstTurnPending).toBe(false);
    rt.releaseFirstTurn(retry);
    expect((await rt.prepareClientRequest("turn/start", { threadId: "t-1", input: [] }))!.firstTurn).toBe(false);
  });

  it("M-3 caches model/list for five minutes", async () => {
    let t = WED;
    const rt = make({ now: () => t });
    const before = modelLists(engine);
    expect(await rt.resolveEffort("highest")).toBe("max");
    expect(await rt.resolveEffort("highest", "m-b")).toBe("ultra");
    expect(modelLists(engine) - before).toBe(1);
    t += 5 * 60_000 + 1;
    await rt.resolveEffort("highest");
    expect(modelLists(engine) - before).toBe(2);
  });

  it("M-3 refetches when the engine is replaced", async () => {
    let current = engine;
    const rt = make({ getEngine: () => current });
    await rt.resolveEffort("highest");
    const other = new FakeEngine();
    current = other;
    await rt.resolveEffort("highest");
    expect(modelLists(other)).toBe(1);
  });

  it("M-3 never caches a failed model/list", async () => {
    const rt = make();
    const before = modelLists(engine);
    engine.failModelList = true;
    expect(await rt.resolveEffort("highest")).toBeNull();
    engine.failModelList = false;
    expect(await rt.resolveEffort("highest")).toBe("max");
    expect(modelLists(engine) - before).toBe(2);
  });
});

describe("bot index / thread list / latest results (T2)", () => {
  type EventSource = Parameters<GatewayStore["appendEvent"]>[0]["source"];
  const verified = (triggerId: string, payload: Record<string, unknown>, createdAt: number, source: EventSource = "gateway") =>
    store.appendEvent({
      source,
      kind: "gateway/botVerified",
      threadId: (payload.threadId as string) ?? null,
      runId: (payload.runId as string) ?? null,
      payload: { triggerId, ...payload },
      createdAt,
    });
  const skipped = (triggerId: string, reason: string, createdAt: number) =>
    store.appendEvent({ source: "gateway", kind: "gateway/botSkipped", payload: { triggerId, reason, detail: {} }, createdAt });

  it("lists bot threads from the mapping, filtered by bot, newest first, ignoring invalid rows", () => {
    const rt = make();
    rt.rememberThread("t-old", "demo-bot", { createdAt: WED - 1000 });
    rt.rememberThread("t-new", "demo-bot", { createdAt: WED });
    rt.rememberThread("t-other", "other-bot", { createdAt: WED });
    store.setSetting("bots.thread.t-nodate", { botId: "demo-bot", firstTurnPending: false, createdAt: "bad" });
    rt.updateThreadState("t-old", { blocked: { reason: "sandbox_mismatch", at: WED } });
    store.setSetting("bots.thread.t-bad", { nope: 1 });
    store.setSetting("bots.thread.t-str", "x");
    store.setSetting("bots.threadless", { botId: "demo-bot" });
    expect(rt.listBotThreads("demo-bot")).toEqual([
      { threadId: "t-new", botId: "demo-bot", createdAt: WED, blocked: false },
      { threadId: "t-old", botId: "demo-bot", createdAt: WED - 1000, blocked: true },
      { threadId: "t-nodate", botId: "demo-bot", createdAt: null, blocked: false },
    ]);
    expect(rt.listBotThreads().map((t) => t.threadId)).toEqual(["t-new", "t-other", "t-old", "t-nodate"]);
    expect(rt.listBotThreads("ghost")).toEqual([]);
  });

  it("takes the newest gateway verified/skipped event per automation", () => {
    const rt = make();
    verified(ID, { status: "pass", reasons: [], runId: "r1", threadId: "t1" }, WED - 2000);
    skipped(ID, "dependency_missing", WED - 1000);
    verified("bot:other:x", { status: "fail", reasons: ["no_file", "late"], runId: "r2", threadId: "t2" }, WED - 500);
    verified("bot:quiet:y", { status: "pass", reasons: [], quiet: true, runId: "r3", threadId: "t3" }, WED - 400);
    // not from the gateway, unknown status, or no trigger id: ignored
    verified(ID, { status: "pass", reasons: [], runId: "r9", threadId: "t9" }, WED, "upstream");
    verified(ID, { status: "weird", reasons: [] }, WED);
    store.appendEvent({ source: "gateway", kind: "gateway/botVerified", payload: { status: "pass" }, createdAt: WED });
    const res = rt.latestResults();
    expect(res.get(ID)).toEqual({ status: "skipped", reason: "dependency_missing", at: WED - 1000, runId: null, threadId: null, quiet: false });
    expect(res.get("bot:other:x")).toEqual({ status: "fail", reason: "no_file", at: WED - 500, runId: "r2", threadId: "t2", quiet: false });
    expect(res.get("bot:quiet:y")).toEqual({ status: "pass", reason: null, at: WED - 400, runId: "r3", threadId: "t3", quiet: true });
    expect(res.size).toBe(3);
  });

  it("builds a fast index without engine calls", () => {
    const rt = make();
    engine.requests = [];
    expect(rt.listBotIndex()).toEqual({
      rootExists: true,
      bots: [
        {
          id: "demo-bot",
          name: "示例 bot",
          automations: [
            { key: "daily", name: "示例日报", triggerId: ID, enabled: false, nextRunAt: null, lastRunAt: null, lastResult: null },
          ],
        },
      ],
      errors: [],
      threadCounts: { "demo-bot": 0 },
    });
    rt.rememberThread("t-a", "demo-bot");
    rt.rememberThread("t-b", "ghost");
    verified(ID, { status: "review", reasons: ["manual"], runId: "r1", threadId: "t-a" }, WED);
    const idx = rt.listBotIndex();
    expect(idx.threadCounts).toEqual({ "demo-bot": 1, ghost: 1 });
    expect(idx.bots[0].automations[0].lastResult).toMatchObject({ status: "review", reason: "manual", runId: "r1" });
    expect(engine.requests).toEqual([]);
  });

  it("lists broken bots in the index errors by id", () => {
    mkdirSync(join(root, "bots", "broken"));
    writeFileSync(join(root, "bots", "broken", "bot.json"), "{");
    const idx = make().listBotIndex();
    expect(idx.errors.map((e) => e.id)).toEqual(["broken"]);
    expect(idx.bots.map((b) => b.id)).toEqual(["demo-bot"]);
  });

  it("adds lastResult to listBots automations", async () => {
    const rt = make();
    skipped(ID, "late", WED);
    const list = await rt.listBots();
    expect(list.bots[0].automations[0].lastResult).toEqual({ status: "skipped", reason: "late", at: WED, runId: null, threadId: null, quiet: false });
  });
});

describe("dependency status cache for listBots (e2e follow-up)", () => {
  const mcpCalls = () => engine.methods().filter((m) => m === "mcpServerStatus/list").length;

  it("concurrent listBots share one in-flight MCP query, and the result is cached for 30s", async () => {
    let clock = WED;
    const rt = make({ now: () => clock });
    rt.reload();
    const before = mcpCalls();
    await Promise.all([rt.listBots(), rt.listBots(), rt.listBots()]);
    expect(mcpCalls() - before).toBe(1);
    clock += 29_000;
    await rt.listBots();
    expect(mcpCalls() - before).toBe(1);
    clock += 2_000;
    await rt.listBots();
    expect(mcpCalls() - before).toBe(2);
  });

  it("pre-run guards never use the cache, and reload drops it", async () => {
    const rt = make({ now: () => WED });
    rt.reload();
    await rt.listBots();
    const n = mcpCalls();
    await rt.dryRun("demo-bot", "daily", WED);
    expect(mcpCalls()).toBe(n + 1);
    rt.reload();
    await rt.listBots();
    expect(mcpCalls()).toBe(n + 2);
  });

  it("a failed MCP query is not cached", async () => {
    const rt = make({ now: () => WED });
    rt.reload();
    const orig = engine.request.bind(engine);
    let fail = true;
    engine.request = async (method: string, params?: unknown) => {
      if (method === "mcpServerStatus/list" && fail) {
        engine.requests.push({ method, params: {} });
        throw new Error("down");
      }
      return orig(method, params);
    };
    const before = mcpCalls();
    await rt.listBots();
    fail = false;
    await rt.listBots();
    expect(mcpCalls() - before).toBe(2);
  });
});

describe("MCP status cache invalidation (T11 review)", () => {
  const mcpCalls = () => engine.methods().filter((m) => m === "mcpServerStatus/list").length;

  it("an invalidation while a query is in flight keeps its stale result out of the cache", async () => {
    const rt = make({ now: () => WED });
    rt.reload();
    const orig = engine.request.bind(engine);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let hold = true;
    engine.request = async (method: string, params?: unknown) => {
      if (method === "mcpServerStatus/list" && hold) {
        hold = false;
        engine.requests.push({ method, params: {} });
        await gate;
        return { data: [], nextCursor: null };
      }
      return orig(method, params);
    };
    const before = mcpCalls();
    const pending = rt.listBots();
    await new Promise((r) => setTimeout(r, 0));
    rt.invalidateMcpStatus();
    release();
    await pending;
    await rt.listBots();
    expect(mcpCalls() - before).toBe(2);
  });
});
