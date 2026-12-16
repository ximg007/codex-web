// @vitest-environment node
import { describe, it, expect, afterEach, vi } from "vitest";
import { createServer } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GatewayStore } from "../../server/store.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import { buildCapabilityManifest } from "../../server/contract-spec.mjs";
import type { AgentEnginePort, EngineStatusSnapshot } from "../../server/types.d.mts";

// Fictional fixture only; real bot definitions live outside the repository.
const FIXTURE = fileURLToPath(new URL("../../server/fixtures/bots/demo-bot", import.meta.url));
const PERSONA = readFileSync(join(FIXTURE, "persona.md"), "utf8");
const LOCAL_TZ = new Intl.DateTimeFormat().resolvedOptions().timeZone;
const TRIGGER_ID = "bot:demo-bot:daily";

type Req = { method: string; params: Record<string, any> };

class MockBotEngine implements AgentEnginePort {
  requests: Req[] = [];
  modelId = "mock-model";
  forceSandbox: Record<string, unknown> | null = null;
  failTurnStart = false;
  private forkSeq = 1;
  private notifHandlers = new Set<(m: string, p: unknown) => void>();
  private reqHandlers = new Set<(id: string | number, m: string, p: unknown) => void>();
  private statusHandlers = new Set<(s: EngineStatusSnapshot) => void>();
  private capabilities = buildCapabilityManifest({ appServerVersion: "0.177.3", cliVersion: "0.177.1", userAgent: "mock/0.177.3" });
  private threadSeq = 1;
  private turnSeq = 1;
  async start() {}
  async stop() {}
  getInitResult() {
    return { userAgent: "mock/0.177.3" };
  }
  getCapabilities() {
    return this.capabilities;
  }
  getStatus(): EngineStatusSnapshot {
    return {
      state: "ready",
      runtime: {
        mode: "managed-daemon",
        endpoint: "ws+unix:///tmp/mock.sock:/",
        binaryPath: "/mock/codex",
        cliVersion: "0.177.1",
        appServerVersion: "0.177.3",
        versionSkew: true,
        socketPath: "/tmp/mock.sock",
      },
      initResult: this.getInitResult(),
      capabilities: this.capabilities,
      reconnectAttempts: 0,
      lastError: null,
    };
  }
  async request(method: string, params?: unknown) {
    this.requests.push({ method, params: (params ?? {}) as Record<string, any> });
    if (method === "thread/start") {
      return { thread: { id: `bot-thread-${this.threadSeq++}` }, sandbox: this.sandboxFor((params ?? {}) as Record<string, any>) };
    }
    if (method === "turn/start") {
      if (this.failTurnStart) throw new Error("turn_start_failed");
      return { turn: { id: `bot-turn-${this.turnSeq++}` } };
    }
    if (method === "model/list") {
      return {
        data: [
          {
            id: this.modelId,
            model: this.modelId,
            isDefault: true,
            supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "max" }, { reasoningEffort: "high" }],
          },
        ],
      };
    }
    if (method === "thread/resume") {
      const p = (params ?? {}) as Record<string, any>;
      return { thread: { id: p.threadId, ephemeral: true }, sandbox: this.sandboxFor(p) };
    }
    if (method === "thread/fork") {
      const p = (params ?? {}) as Record<string, any>;
      return { thread: { id: `fork-${this.forkSeq++}`, ephemeral: true }, sandbox: this.sandboxFor(p) };
    }
    if (method === "mcpServerStatus/list") return { data: [{ name: "tavily", tools: { search: {} } }], nextCursor: null };
    return { ok: true };
  }
  // Mirrors the probes: the server echoes requested writable roots; a bare resume falls back to full access.
  sandboxFor(p: Record<string, any>) {
    if (this.forceSandbox) return this.forceSandbox;
    if (p.sandbox === "workspace-write") {
      const roots = p.config?.sandbox_workspace_write?.writable_roots ?? [];
      return { type: "workspaceWrite", writableRoots: roots, networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
    }
    if (p.sandbox === "read-only") return { type: "readOnly", networkAccess: false };
    return { type: "dangerFullAccess" };
  }
  notify() {}
  respondToServerRequest() {}
  onNotification(handler: (m: string, p: unknown) => void): () => void {
    this.notifHandlers.add(handler);
    return () => {
      this.notifHandlers.delete(handler);
    };
  }
  onServerRequest(handler: (id: string | number, m: string, p: unknown) => void): () => void {
    this.reqHandlers.add(handler);
    return () => {
      this.reqHandlers.delete(handler);
    };
  }
  onStatusChange(handler: (s: EngineStatusSnapshot) => void): () => void {
    this.statusHandlers.add(handler);
    return () => {
      this.statusHandlers.delete(handler);
    };
  }
  emitNotification(method: string, params: unknown) {
    for (const h of this.notifHandlers) h(method, params);
  }
  methods() {
    return this.requests.map((r) => r.method);
  }
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function makeBotTree(root: string, { skill = true } = {}) {
  const work = join(root, "work");
  const reports = join(work, "reports");
  mkdirSync(reports, { recursive: true });
  const skillsRoot = join(root, "skills");
  mkdirSync(skillsRoot, { recursive: true });
  if (skill) {
    mkdirSync(join(skillsRoot, "grokbot-demo"), { recursive: true });
    writeFileSync(join(skillsRoot, "grokbot-demo", "SKILL.md"), "# demo\n");
  }
  const botsDir = join(root, "bots");
  const botDir = join(botsDir, "demo-bot");
  cpSync(FIXTURE, botDir, { recursive: true });
  const p = join(botDir, "bot.json");
  const b = JSON.parse(readFileSync(p, "utf8"));
  b.cwd = work;
  b.writableRoots = [reports];
  b.requires = { paths: [work], skills: ["grokbot-demo"], mcp: ["tavily"] };
  b.automations[0].timezone = LOCAL_TZ;
  b.automations[0].guards = { maxLatenessMs: 7_200_000 };
  b.automations[0].deliverable = { kind: "file", dir: reports, glob: "*.md", mustContain: ["as_of"] };
  writeFileSync(p, JSON.stringify(b, null, 2));
  const calendarsDir = join(root, "cal");
  mkdirSync(calendarsDir, { recursive: true });
  return { work, reports, skillsRoot, botsDir, calendarsDir };
}

async function startBotHarness(opts: { skill?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "codex-gw-bots-"));
  const tree = makeBotTree(root, opts);
  const store = new GatewayStore(join(root, "gateway.db"));
  const engine = new MockBotEngine();
  const sent: Array<{ url: string; body: Record<string, any> }> = [];
  const fetchImpl = (async (url: unknown, init?: { body?: unknown }) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response("{}", { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  store.upsertChannel({ channelId: "bot-test", name: "Bot test", kind: "webhook", config: { url: "https://notify.invalid/hook" }, enabled: true });
  const gateway = new CodexGateway({
    engine,
    store,
    enableDesktopNotifications: false,
    triggerTickIntervalMs: 60_000,
    fetchImpl,
    botsDir: tree.botsDir,
    botCalendarsDir: tree.calendarsDir,
    botSkillsRoot: tree.skillsRoot,
  });
  engine.modelId = gateway.effectiveNewThreadModel();
  await gateway.start();
  const httpServer = createServer(async (req, res) => {
    const handled = await gateway.handleHttpRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
  const addr = httpServer.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  cleanups.push(async () => {
    await gateway.stop();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : null };
  };
  return { gateway, engine, store, sent, api, ...tree };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

const eventsOf = (store: InstanceType<typeof GatewayStore>, kind: string) => store.listEventsLatest({ kind, limit: 50 });
const personaLine = PERSONA.split("\n").map((l) => l.trim()).find((l) => l.length >= 8) ?? PERSONA.trim();

describe("gateway bot wiring", () => {
  it("loads definitions on start, syncs a disabled trigger, and lists bots without persona text", async () => {
    const { store, api } = await startBotHarness();
    expect(store.getTrigger(TRIGGER_ID)).toMatchObject({ triggerId: TRIGGER_ID, enabled: false });
    const res = await api("GET", "/api/gateway/bots");
    expect(res.status).toBe(200);
    expect(res.body.rootExists).toBe(true);
    expect(res.body.bots).toHaveLength(1);
    const bot = res.body.bots[0];
    expect(bot).toMatchObject({ id: "demo-bot", name: "示例 bot", sandbox: "workspace-write" });
    expect(bot.personaChars).toBeGreaterThan(0);
    expect(bot.dependencies).toMatchObject({ ok: true, missing: [] });
    expect(bot.automations[0]).toMatchObject({ key: "daily", triggerId: TRIGGER_ID, enabled: false });
    expect(res.text).not.toContain(personaLine);
  });

  it("reload endpoint re-reads definitions", async () => {
    const { api } = await startBotHarness();
    const res = await api("POST", "/api/gateway/bots/reload");
    expect(res.status).toBe(200);
    expect(res.body.bots).toEqual(["demo-bot"]);
    expect(res.body.errors).toEqual([]);
  });

  it("starts an interactive bot thread with persona, sandbox and writable roots", async () => {
    const { gateway, engine, api, work, reports } = await startBotHarness();
    const res = await api("POST", "/api/gateway/bots/demo-bot/threads");
    expect(res.status).toBe(201);
    const threadId = res.body.threadId as string;
    expect(res.body).toMatchObject({ botId: "demo-bot", path: `/chat?thread=${threadId}` });
    const start = engine.requests.find((r) => r.method === "thread/start");
    expect(start?.params).toMatchObject({
      cwd: work,
      sandbox: "workspace-write",
      approvalPolicy: "on-request",
      developerInstructions: gateway.botRuntime.bots.get("demo-bot")?.persona,
      config: { sandbox_workspace_write: { writable_roots: [reports] } },
    });
    expect(gateway.botRuntime.getThreadState(threadId)).toMatchObject({ botId: "demo-bot", firstTurnPending: true });
    const missing = await api("POST", "/api/gateway/bots/nope/threads");
    expect(missing.status).toBe(404);
  });

  it("dry run returns the plan without starting a thread or turn", async () => {
    const { engine, api } = await startBotHarness();
    const res = await api("POST", "/api/gateway/bots/demo-bot/run", { automationKey: "daily", dryRun: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, triggerId: TRIGGER_ID, wouldSkip: false });
    expect(res.body.plan).toMatchObject({ sandbox: "workspace-write", approvalPolicy: "on-request", effort: "max" });
    expect(engine.methods()).not.toContain("thread/start");
    expect(engine.methods()).not.toContain("turn/start");
  });

  it("rejects runs for a missing automation key or unknown automation", async () => {
    const { api } = await startBotHarness();
    expect((await api("POST", "/api/gateway/bots/demo-bot/run", {})).status).toBe(400);
    expect((await api("POST", "/api/gateway/bots/demo-bot/run", { automationKey: "nope" })).status).toBe(404);
    expect((await api("POST", "/api/gateway/bots/nope/run", { automationKey: "daily" })).status).toBe(404);
  });

  it("manual run fires with persona prefix and effort, then verifies the deliverable and notifies once", async () => {
    const { gateway, engine, store, sent, api, reports } = await startBotHarness();
    const res = await api("POST", "/api/gateway/bots/demo-bot/run", { automationKey: "daily" });
    expect(res.status).toBe(200);
    expect(res.body.skipped).toBeFalsy();
    const turn = engine.requests.find((r) => r.method === "turn/start");
    expect(turn).toBeDefined();
    const input = turn!.params.input as Array<{ type: string; text: string }>;
    expect(input.length).toBeGreaterThanOrEqual(2);
    expect(input[0].text).toContain("【会话规则】");
    expect(turn!.params.effort).toBe("max");
    const threadId = turn!.params.threadId as string;
    expect(gateway.botRuntime.getThreadBot(threadId)).toBe("demo-bot");
    expect(gateway.botRuntime.getThreadState(threadId)?.firstTurnPending).toBe(false);

    writeFileSync(join(reports, "2026-12-16.md"), "# 日报\nas_of: 2026-12-16 15:35\n");
    engine.emitNotification("turn/completed", { threadId, turn: { id: "bot-turn-1", status: "completed" } });
    await waitFor(() => eventsOf(store, "gateway/botVerified").length === 1);
    expect(eventsOf(store, "gateway/botVerified")[0].payload).toMatchObject({ botId: "demo-bot", status: "pass" });
    await waitFor(() => sent.some((s) => s.body.title === "通过 · 示例 bot · 示例日报"));
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.filter((s) => String(s.body.title).startsWith("Autonomous Run Finished"))).toHaveLength(0);
  });

  it("skips with an event and a notification when a dependency is missing", async () => {
    const { engine, store, sent, api } = await startBotHarness({ skill: false });
    const res = await api("POST", "/api/gateway/bots/demo-bot/run", { automationKey: "daily" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ skipped: true, reason: "dependency_missing" });
    expect(engine.methods()).not.toContain("thread/start");
    await waitFor(() => eventsOf(store, "gateway/botSkipped").length === 1);
    await waitFor(() => sent.some((s) => s.body.title === "跳过 · 示例 bot · 示例日报"));
  });

  it("non-bot triggers keep the generic completion notification", async () => {
    const { gateway, engine, store, sent } = await startBotHarness();
    const t = gateway.triggerEngine.createTrigger({ name: "Plain", kind: "cron", spec: { cron: "0 9 * * *" }, promptTemplate: "hi" });
    await gateway.triggerEngine.fireTrigger(String(t.triggerId), {});
    const turn = engine.requests.find((r) => r.method === "turn/start");
    const threadId = turn!.params.threadId as string;
    engine.emitNotification("turn/completed", { threadId, turn: { id: "bot-turn-1", status: "completed" } });
    await waitFor(() => sent.some((s) => String(s.body.title).startsWith("Autonomous Run Finished")));
    expect(eventsOf(store, "gateway/botVerified")).toHaveLength(0);
  });

  it("defaults the bots directory from CODEX_WEB_BOTS_DIR", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-gw-bots-env-"));
    const store = new GatewayStore(join(root, "gateway.db"));
    cleanups.push(() => {
      store.close();
      rmSync(root, { recursive: true, force: true });
    });
    const gateway = new CodexGateway({
      engine: new MockBotEngine(),
      store,
      env: { ...process.env, CODEX_WEB_BOTS_DIR: join(root, "bots") },
    });
    expect(gateway.botRuntime.botsDir).toBe(join(root, "bots"));
  });
});

describe("bot thread guard on the client path", () => {
  async function botThread() {
    const h = await startBotHarness();
    const res = await h.api("POST", "/api/gateway/bots/demo-bot/threads");
    return { ...h, threadId: res.body.threadId as string };
  }
  const reqs = (engine: MockBotEngine, m: string) => engine.requests.filter((r) => r.method === m);
  const text = (t: string) => [{ type: "text", text: t, text_elements: [] }];

  it("restates the bot sandbox on resume and accepts a matching result", async () => {
    const { gateway, engine, threadId, reports } = await botThread();
    const out = (await gateway.executeTrackedClientRequest("thread/resume", { threadId, sandbox: "danger-full-access" })) as {
      sandbox: { type: string };
    };
    expect(out.sandbox.type).toBe("workspaceWrite");
    expect(reqs(engine, "thread/resume").at(-1)!.params).toMatchObject({
      threadId,
      sandbox: "workspace-write",
      approvalPolicy: "on-request",
      developerInstructions: gateway.botRuntime.bots.get("demo-bot")?.persona,
      config: { sandbox_workspace_write: { writable_roots: [reports] } },
    });
  });

  it("fails closed on a sandbox fallback and blocks turns until a good resume", async () => {
    const { gateway, engine, store, sent, threadId } = await botThread();
    engine.forceSandbox = { type: "dangerFullAccess" };
    await expect(gateway.executeTrackedClientRequest("thread/resume", { threadId })).rejects.toThrow(/sandbox/);
    await waitFor(() => eventsOf(store, "gateway/botSandboxMismatch").length === 1);
    await waitFor(() => sent.some((s) => s.body.title === "告警 · 示例 bot · 沙箱不符"));
    const before = reqs(engine, "turn/start").length;
    await expect(gateway.executeTrackedClientRequest("turn/start", { threadId, input: text("hi") })).rejects.toThrow(/bot_thread_blocked/);
    expect(reqs(engine, "turn/start")).toHaveLength(before);
    expect(store.getActiveRunForThread(threadId)).toBeNull();
    engine.forceSandbox = null;
    await gateway.executeTrackedClientRequest("thread/resume", { threadId });
    await gateway.executeTrackedClientRequest("turn/start", { threadId, input: text("hi") });
    expect(reqs(engine, "turn/start")).toHaveLength(before + 1);
  });

  it("prefixes only the first interactive turn and always forces sandboxPolicy and effort", async () => {
    const { gateway, engine, threadId, reports } = await botThread();
    const input = text("第一问");
    await gateway.executeTrackedClientRequest("turn/start", { threadId, input });
    const first = reqs(engine, "turn/start").at(-1)!;
    expect(first.params.input[0].text).toContain("【会话规则】");
    expect(first.params.input.slice(1)).toEqual(input);
    expect(first.params.sandboxPolicy).toMatchObject({ type: "workspaceWrite", writableRoots: [reports] });
    expect(first.params.approvalPolicy).toBe("on-request");
    expect(first.params.effort).toBe("max");
    engine.emitNotification("turn/completed", { threadId, turn: { id: "bot-turn-1", status: "completed" } });
    await gateway.executeTrackedClientRequest("turn/start", { threadId, input });
    const second = reqs(engine, "turn/start").at(-1)!;
    expect(second.params.input).toEqual(input);
    expect(second.params.sandboxPolicy).toMatchObject({ type: "workspaceWrite" });
  });

  it("M-4 forgets the bot mapping only after a successful thread/delete", async () => {
    const { gateway, engine, threadId } = await botThread();
    const spy = vi.spyOn(engine, "request").mockRejectedValueOnce(new Error("delete_failed"));
    await expect(gateway.executeTrackedClientRequest("thread/delete", { threadId })).rejects.toThrow(/delete_failed/);
    expect(gateway.botRuntime.getThreadBot(threadId)).toBe("demo-bot");
    spy.mockRestore();
    await gateway.executeTrackedClientRequest("thread/delete", { threadId });
    expect(gateway.botRuntime.getThreadBot(threadId)).toBeNull();
    expect(gateway.botRuntime.getThreadState(threadId)).toBeNull();
  });

  it("M-4 keeps the bot mapping on archive so an unarchived thread stays guarded", async () => {
    const { gateway, threadId } = await botThread();
    await gateway.executeTrackedClientRequest("thread/archive", { threadId });
    expect(gateway.botRuntime.getThreadBot(threadId)).toBe("demo-bot");
  });

  it("M-6 refuses steer and goal/set on a blocked bot thread", async () => {
    const { gateway, engine, threadId } = await botThread();
    const gw = gateway as unknown as { enqueueSubmission: (i: Record<string, unknown>) => Promise<unknown> };
    engine.forceSandbox = { type: "dangerFullAccess" };
    await expect(gateway.executeTrackedClientRequest("thread/resume", { threadId })).rejects.toThrow(/sandbox/);
    await expect(gateway.executeTrackedClientRequest("turn/steer", { threadId, input: text("x"), expectedTurnId: "t" })).rejects.toThrow(/bot_thread_blocked/);
    await expect(gateway.executeTrackedClientRequest("thread/goal/set", { threadId, objective: "x" })).rejects.toThrow(/bot_thread_blocked/);
    await expect(gw.enqueueSubmission({ threadId, idempotencyKey: "s-1", payload: { input: text("x") }, mode: "steer" })).rejects.toThrow(/bot_thread_blocked/);
    expect(reqs(engine, "turn/steer")).toHaveLength(0);
    expect(reqs(engine, "thread/goal/set")).toHaveLength(0);
  });

  it("M-6 still forwards steer on a healthy bot thread", async () => {
    const { gateway, engine, threadId } = await botThread();
    await gateway.executeTrackedClientRequest("turn/steer", { threadId, input: text("x"), expectedTurnId: "t" });
    expect(reqs(engine, "turn/steer")).toHaveLength(1);
  });

  it("maps a forked bot thread to the same bot", async () => {
    const { gateway, threadId } = await botThread();
    const out = (await gateway.executeTrackedClientRequest("thread/fork", { threadId })) as { thread: { id: string } };
    expect(out.thread.id).not.toBe(threadId);
    expect(gateway.botRuntime.getThreadBot(out.thread.id)).toBe("demo-bot");
  });

  it("leaves non-bot threads untouched", async () => {
    const { gateway, engine } = await startBotHarness();
    await gateway.executeTrackedClientRequest("thread/resume", { threadId: "plain-1" });
    const p = reqs(engine, "thread/resume").at(-1)!.params;
    expect(p).not.toHaveProperty("sandbox");
    expect(p).not.toHaveProperty("developerInstructions");
    await gateway.executeTrackedClientRequest("turn/start", { threadId: "plain-1", input: text("hi") });
    expect(reqs(engine, "turn/start").at(-1)!.params).not.toHaveProperty("sandboxPolicy");
  });

  it("guards queued submissions the same way as direct turns", async () => {
    const { engine, api, threadId, reports } = await botThread();
    const res = await api("POST", "/api/gateway/queue", { threadId, idempotencyKey: "q-1", payload: { input: text("排队问") } });
    expect(res.status).toBe(201);
    await waitFor(() => reqs(engine, "turn/start").length === 1);
    const first = reqs(engine, "turn/start")[0];
    expect(first.params.input[0].text).toContain("【会话规则】");
    expect(first.params.input.slice(1)).toEqual(text("排队问"));
    expect(first.params.sandboxPolicy).toMatchObject({ type: "workspaceWrite", writableRoots: [reports] });
    expect(first.params.approvalPolicy).toBe("on-request");
    expect(first.params.effort).toBe("max");
  });

  it("holds a queued submission on a blocked bot thread and sends it after a good resume", async () => {
    const { gateway, engine, store, api, threadId } = await botThread();
    engine.forceSandbox = { type: "dangerFullAccess" };
    await expect(gateway.executeTrackedClientRequest("thread/resume", { threadId })).rejects.toThrow(/sandbox/);
    const res = await api("POST", "/api/gateway/queue", { threadId, idempotencyKey: "q-2", payload: { input: text("hi") } });
    expect(res.status).toBe(201);
    await waitFor(() => eventsOf(store, "gateway/queueHeld").length === 1);
    expect(eventsOf(store, "gateway/queueFailed")).toHaveLength(0);
    expect(reqs(engine, "turn/start")).toHaveLength(0);
    expect(store.getActiveRunForThread(threadId)).toBeNull();
    engine.forceSandbox = null;
    await gateway.executeTrackedClientRequest("thread/resume", { threadId });
    await waitFor(() => reqs(engine, "turn/start").length === 1);
    expect(reqs(engine, "turn/start")[0].params.input.at(-1)).toEqual(text("hi")[0]);
    await waitFor(() => eventsOf(store, "gateway/queueDispatched").length === 1);
  });

  it("queued bot turns checkpoint the bot cwd, not the client's", async () => {
    const { gateway, engine, api, threadId, work } = await botThread();
    const spy = vi.spyOn(gateway as unknown as { prepareTurn: (i: Record<string, unknown>) => Promise<unknown> }, "prepareTurn");
    await api("POST", "/api/gateway/queue", { threadId, idempotencyKey: "q-cwd", payload: { input: text("hi"), cwd: "/tmp/elsewhere" } });
    await waitFor(() => reqs(engine, "turn/start").length === 1);
    expect(spy.mock.calls.at(-1)![0]).toMatchObject({ threadId, cwd: work });
    expect(reqs(engine, "turn/start")[0].params.cwd).toBe(work);
  });

  it("a failed first turn keeps the session rules for the next turn", async () => {
    const { gateway, engine, threadId } = await botThread();
    engine.failTurnStart = true;
    await expect(gateway.executeTrackedClientRequest("turn/start", { threadId, input: text("一") })).rejects.toThrow(/turn_start_failed/);
    engine.failTurnStart = false;
    await gateway.executeTrackedClientRequest("turn/start", { threadId, input: text("二") });
    expect(reqs(engine, "turn/start").at(-1)!.params.input[0].text).toContain("【会话规则】");
  });
});

describe("bot trigger path and thread hardening", () => {
  const reqs = (engine: MockBotEngine, m: string) => engine.requests.filter((r) => r.method === m);
  const triggerPath = `/api/gateway/triggers/${encodeURIComponent(TRIGGER_ID)}`;

  it("M-9 refuses to delete a bot trigger over WS and MCP", async () => {
    const { gateway, store } = await startBotHarness();
    const gw = gateway as unknown as {
      handleGatewayControlMethod: (m: string, p: unknown) => Promise<unknown>;
      mcpServer: { handleRpcMessage: (m: unknown) => Promise<unknown> };
    };
    await expect(gw.handleGatewayControlMethod("gateway/triggers/delete", { triggerId: TRIGGER_ID })).rejects.toThrow(/bot_trigger_definition_readonly/);
    const out = await gw.mcpServer.handleRpcMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "gateway_schedule_task", arguments: { action: "delete", triggerId: TRIGGER_ID } },
    });
    expect(JSON.stringify(out)).toMatch(/bot_trigger_definition_readonly/);
    expect(store.getTrigger(TRIGGER_ID)).not.toBeNull();
  });

  it("M-9 refuses to delete a bot trigger over HTTP", async () => {
    const { api, store } = await startBotHarness();
    const res = await api("DELETE", triggerPath);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("bot_trigger_definition_readonly");
    expect(store.getTrigger(TRIGGER_ID)).not.toBeNull();
  });

  it("PATCH can only toggle a bot trigger; definition fields are refused", async () => {
    const { store, api } = await startBotHarness();
    const bad = await api("PATCH", triggerPath, { sandboxProfile: "danger-full-access", enabled: true });
    expect(bad.status).toBe(409);
    expect(bad.body).toMatchObject({ error: "bot_trigger_definition_readonly", fields: ["sandboxProfile"] });
    expect(store.getTrigger(TRIGGER_ID)).toMatchObject({ sandboxProfile: "workspace-write", enabled: false });
    const ok = await api("PATCH", triggerPath, { enabled: true });
    expect(ok.status).toBe(200);
    expect(store.getTrigger(TRIGGER_ID)).toMatchObject({ enabled: true, sandboxProfile: "workspace-write" });
  });

  it("skips a drifted bot trigger instead of running it with the drifted fields", async () => {
    const { gateway, engine, store } = await startBotHarness();
    store.updateTrigger(TRIGGER_ID, { sandboxProfile: "danger-full-access" });
    const out = await gateway.triggerEngine.fireTrigger(TRIGGER_ID, {});
    expect(out).toMatchObject({ skipped: true, reason: "definition_drift" });
    expect(engine.methods()).not.toContain("thread/start");
    await waitFor(() => eventsOf(store, "gateway/botSkipped").length === 1);
    expect(eventsOf(store, "gateway/botSkipped")[0].payload).toMatchObject({ reason: "definition_drift", detail: { fields: ["sandboxProfile"] } });
  });

  it("restates sandboxPolicy on the trigger turn and keeps the thread mapped when that turn fails", async () => {
    const { gateway, engine, reports } = await startBotHarness();
    engine.failTurnStart = true;
    await expect(gateway.triggerEngine.fireTrigger(TRIGGER_ID, {})).rejects.toThrow(/turn_start_failed/);
    expect(reqs(engine, "turn/start")[0].params).toMatchObject({
      sandboxPolicy: { type: "workspaceWrite", writableRoots: [reports] },
      approvalPolicy: "on-request",
    });
    expect(gateway.botRuntime.getThreadState("bot-thread-1")).toMatchObject({ botId: "demo-bot" });
  });

  it("does not start the trigger turn when the new thread reports another sandbox", async () => {
    const { gateway, engine, store } = await startBotHarness();
    engine.forceSandbox = { type: "dangerFullAccess" };
    const out = await gateway.triggerEngine.fireTrigger(TRIGGER_ID, {});
    expect(out).toMatchObject({ skipped: true, reason: "sandbox_mismatch", threadId: "bot-thread-1" });
    expect(reqs(engine, "turn/start")).toHaveLength(0);
    expect(gateway.botRuntime.getThreadState("bot-thread-1")).toMatchObject({ blocked: { reason: "sandbox_mismatch" } });
    expect(eventsOf(store, "gateway/botSandboxMismatch")).toHaveLength(1);
    await waitFor(() => eventsOf(store, "gateway/botSkipped").length === 1);
  });

  it("refuses a bot session whose new thread reports another sandbox", async () => {
    const { gateway, engine, api } = await startBotHarness();
    engine.forceSandbox = { type: "dangerFullAccess" };
    const res = await api("POST", "/api/gateway/bots/demo-bot/threads");
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ code: "bot_sandbox_mismatch" });
    expect(gateway.botRuntime.getThreadState("bot-thread-1")).toMatchObject({ blocked: { reason: "sandbox_mismatch" } });
  });

  it("rejects review/start on a bot thread and allows compaction only while unblocked", async () => {
    const { gateway, engine, api } = await startBotHarness();
    const threadId = (await api("POST", "/api/gateway/bots/demo-bot/threads")).body.threadId as string;
    await expect(
      gateway.executeTrackedClientRequest("review/start", { threadId, target: { type: "uncommittedChanges" } }),
    ).rejects.toThrow(/bot_thread_method_blocked/);
    expect(reqs(engine, "review/start")).toHaveLength(0);
    await gateway.executeTrackedClientRequest("thread/compact/start", { threadId });
    expect(reqs(engine, "thread/compact/start")).toHaveLength(1);
    engine.forceSandbox = { type: "dangerFullAccess" };
    await expect(gateway.executeTrackedClientRequest("thread/resume", { threadId })).rejects.toThrow(/sandbox/);
    await expect(gateway.executeTrackedClientRequest("thread/compact/start", { threadId })).rejects.toThrow(/bot_thread_blocked/);
    expect(reqs(engine, "thread/compact/start")).toHaveLength(1);
  });
});

describe("bot navigation endpoints (T3)", () => {
  it("GET /bots/index lists bots, automations with lastResult and thread counts without any engine call", async () => {
    const { engine, api } = await startBotHarness();
    engine.requests = [];
    const res = await api("GET", "/api/gateway/bots/index");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      rootExists: true,
      bots: [
        {
          id: "demo-bot",
          name: "示例 bot",
          automations: [
            { key: "daily", name: "示例日报", triggerId: TRIGGER_ID, enabled: false, nextRunAt: null, lastRunAt: null, lastResult: null },
          ],
        },
      ],
      errors: [],
      threadCounts: { "demo-bot": 0 },
    });
    expect(res.text).not.toContain(personaLine);
    expect(engine.methods()).toEqual([]);
  });

  it("counts and lists threads started through the bot endpoint", async () => {
    const { engine, api } = await startBotHarness();
    const started = await api("POST", "/api/gateway/bots/demo-bot/threads");
    expect(started.status).toBe(201);
    const threadId = started.body.threadId as string;
    engine.requests = [];
    const idx = await api("GET", "/api/gateway/bots/index");
    expect(idx.body.threadCounts).toEqual({ "demo-bot": 1 });
    const all = await api("GET", "/api/gateway/bots/threads");
    expect(all.status).toBe(200);
    expect(all.body.threads).toEqual([{ threadId, botId: "demo-bot", createdAt: expect.any(Number), blocked: false }]);
    const one = await api("GET", "/api/gateway/bots/demo-bot/threads");
    expect(one.status).toBe(200);
    expect(one.body).toEqual({ botId: "demo-bot", threads: all.body.threads });
    expect(engine.methods()).toEqual([]);
  });

  it("returns 404 bot_not_found for an unknown bot's threads", async () => {
    const { api } = await startBotHarness();
    const res = await api("GET", "/api/gateway/bots/ghost/threads");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "bot_not_found" });
  });

  it("GET /bots carries lastResult from the newest skip or verification", async () => {
    const { store, api } = await startBotHarness();
    store.appendEvent({
      source: "gateway",
      kind: "gateway/botSkipped",
      payload: { triggerId: TRIGGER_ID, reason: "dependency_missing", detail: {} },
    });
    const res = await api("GET", "/api/gateway/bots");
    expect(res.body.bots[0].automations[0].lastResult).toMatchObject({ status: "skipped", reason: "dependency_missing" });
  });
});

describe("shared client reads (e2e follow-up)", () => {
  type Fwd = (method: string, params?: unknown) => Promise<unknown>;
  const fwdOf = (gateway: unknown): Fwd => {
    const g = gateway as { forwardClientRequest: Fwd };
    return g.forwardClientRequest.bind(g);
  };

  it("concurrent identical mcpServerStatus/list and account/rateLimits/read share one engine request", async () => {
    const { gateway, engine } = await startBotHarness();
    const fwd = fwdOf(gateway);
    const n = (m: string) => engine.requests.filter((r) => r.method === m).length;
    const mcp0 = n("mcpServerStatus/list");
    const rl0 = n("account/rateLimits/read");
    const results = await Promise.all([
      fwd("mcpServerStatus/list", {}),
      fwd("mcpServerStatus/list", {}),
      fwd("mcpServerStatus/list", {}),
    ]);
    expect(n("mcpServerStatus/list") - mcp0).toBe(1);
    expect(results[1]).toEqual(results[0]);
    await fwd("mcpServerStatus/list", { threadId: "t-x" });
    expect(n("mcpServerStatus/list") - mcp0).toBe(2);
    await Promise.all([fwd("account/rateLimits/read", {}), fwd("account/rateLimits/read", {})]);
    expect(n("account/rateLimits/read") - rl0).toBe(1);
    await fwd("account/rateLimits/read", {});
    expect(n("account/rateLimits/read") - rl0).toBe(2); // rate limits: shared in flight only, never cached
  });

  it("MCP status is cached for 15s; config writes drop it; failures are not cached", async () => {
    const { gateway, engine } = await startBotHarness();
    const fwd = fwdOf(gateway);
    const n = () => engine.requests.filter((r) => r.method === "mcpServerStatus/list").length;
    const base = n();
    await fwd("mcpServerStatus/list", {});
    await fwd("mcpServerStatus/list", {});
    expect(n() - base).toBe(1);
    await fwd("config/mcpServer/reload", undefined);
    await fwd("mcpServerStatus/list", {});
    expect(n() - base).toBe(2);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16_000);
    try {
      await fwd("mcpServerStatus/list", {});
      expect(n() - base).toBe(3);
    } finally {
      clock.mockRestore();
    }
    const spy = vi.spyOn(engine, "request");
    spy.mockImplementationOnce((async (m: string) => {
      engine.requests.push({ method: m, params: {} });
      throw new Error("down");
    }) as never);
    await expect(fwd("mcpServerStatus/list", { threadId: "t-fail" })).rejects.toThrow("down");
    spy.mockRestore();
    await fwd("mcpServerStatus/list", { threadId: "t-fail" });
    expect(n() - base).toBe(5);
  });
});

describe("bot routes reject malformed ids (T11 review)", () => {
  it("returns 400 for a malformed percent-encoding and keeps serving", async () => {
    const { api } = await startBotHarness();
    expect((await api("GET", "/api/gateway/bots/%E0%A4%A/threads")).status).toBe(400);
    expect((await api("POST", "/api/gateway/bots/%E0%A4%A/threads")).status).toBe(400);
    expect((await api("POST", "/api/gateway/bots/%E0%A4%A/run", { automationKey: "daily" })).status).toBe(400);
    expect((await api("GET", "/api/gateway/bots/index")).status).toBe(200);
  });
});

describe("MCP-changing methods drop shared reads (T11 review)", () => {
  it("plugin install/uninstall/reconcile and MCP OAuth login invalidate the MCP status cache, including the bot runtime's", async () => {
    const { gateway, engine } = await startBotHarness();
    const g = gateway as unknown as { forwardClientRequest: (m: string, p?: unknown) => Promise<unknown>; botRuntime: { invalidateMcpStatus: () => void } };
    const fwd = g.forwardClientRequest.bind(g);
    const n = () => engine.requests.filter((r) => r.method === "mcpServerStatus/list").length;
    const spy = vi.spyOn(g.botRuntime, "invalidateMcpStatus");
    for (const write of ["plugin/install", "plugin/uninstall", "plugin/reconcile", "mcpServer/oauth/login"]) {
      await fwd("mcpServerStatus/list", {});
      const before = n();
      await fwd("mcpServerStatus/list", {});
      expect(n()).toBe(before);
      await fwd(write, {});
      await fwd("mcpServerStatus/list", {});
      expect(n(), write).toBe(before + 1);
    }
    expect(spy).toHaveBeenCalled();
  });
});
