// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayStore } from "../../server/store.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import { computeNextCronTime } from "../../server/trigger-engine.mjs";
import { buildCapabilityManifest } from "../../server/contract-spec.mjs";
import type { AgentEnginePort, EngineStatusSnapshot } from "../../server/types.d.mts";

class MockP7Engine implements AgentEnginePort {
  requests: Array<{ method: string; params: unknown }> = [];
  responses: Array<{ requestId: string | number; result: unknown; error: unknown }> = [];
  private notifHandlers = new Set<(m: string, p: unknown) => void>();
  private reqHandlers = new Set<(id: string | number, m: string, p: unknown) => void>();
  private statusHandlers = new Set<(s: EngineStatusSnapshot) => void>();
  private capabilities = buildCapabilityManifest({
    appServerVersion: "0.177.3",
    cliVersion: "0.177.1",
    userAgent: "mock/0.177.3",
  });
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
    this.requests.push({ method, params });
    if (method === "thread/start") {
      return { thread: { id: `auto-thread-${this.threadSeq++}` } };
    }
    if (method === "turn/start") {
      return { turn: { id: `auto-turn-${this.turnSeq++}` } };
    }
    return { ok: true };
  }
  notify() {}
  respondToServerRequest(requestId: string | number, result?: unknown, error?: unknown) {
    this.responses.push({ requestId, result, error });
  }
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
  emitServerRequest(id: string | number, method: string, params: unknown) {
    for (const h of this.reqHandlers) h(id, method, params);
  }
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function startP7Harness() {
  const dir = mkdtempSync(join(tmpdir(), "codex-gw-p7-test-"));
  const store = new GatewayStore(join(dir, "gateway.db"));
  const engine = new MockP7Engine();
  const gateway = new CodexGateway({
    engine,
    store,
    enableDesktopNotifications: false,
    triggerTickIntervalMs: 60_000,
  });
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
    rmSync(dir, { recursive: true, force: true });
  });

  return { gateway, engine, store, port };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

describe("P7 Control Plane (PolicyEngine + BudgetGuard + TriggerEngine + Local MCP)", () => {
  it("enforces deterministic policy auto-deny on headless destructive commands & read-only writes, and auto-allow on user rules", async () => {
    const { gateway, engine, store } = await startP7Harness();

    // Add user rule: auto-allow `git status` anywhere
    store.upsertPolicyRule({
      ruleId: "allow-git-status",
      name: "Allow git status",
      scope: "all",
      method: "item/commandExecution/requestApproval",
      commandRegex: "^git\\s+status$",
      action: "allow",
      priority: 10,
    });

    const trigger = gateway.triggerEngine.createTrigger({
      name: "Nightly Audit",
      kind: "cron",
      spec: { cron: "0 9 * * *" },
      promptTemplate: "Audit repo",
      sandboxProfile: "read-only",
    });
    const fired = await gateway.triggerEngine.fireTrigger(String(trigger.triggerId));
    const threadId = String(fired.threadId);

    // 1. Destructive command in headless run -> auto-denied
    engine.emitServerRequest(101, "item/commandExecution/requestApproval", {
      threadId,
      command: "rm -rf /tmp/important",
    });
    // 2. File write under read-only trigger -> auto-denied
    engine.emitServerRequest(102, "item/fileChange/requestApproval", {
      threadId,
      changes: [{ path: "README.md" }],
    });
    // 3. Whitelisted user rule -> auto-accepted
    engine.emitServerRequest(103, "item/commandExecution/requestApproval", {
      threadId,
      command: "git status",
    });
    // 4. Normal unmatched command -> stays pending for human review
    engine.emitServerRequest(104, "item/commandExecution/requestApproval", {
      threadId,
      command: "npm test",
    });

    expect(engine.responses).toEqual([
      { requestId: 101, result: { decision: "decline" }, error: undefined },
      { requestId: 102, result: { decision: "decline" }, error: undefined },
      { requestId: 103, result: { decision: "accept" }, error: undefined },
    ]);
    const pending = store.listPendingApprovals({ threadId });
    expect(pending).toHaveLength(1);
    expect(pending[0].rawRequestId).toBe(104);
  });

  it("hard-interrupts runs exceeding token budget or wall-clock budget and marks status=budget_exceeded", async () => {
    const { gateway, engine, store } = await startP7Harness();

    // A. Token budget breach
    const t1 = gateway.triggerEngine.createTrigger({
      name: "Token Capped",
      kind: "cron",
      spec: { cron: "0 9 * * *" },
      promptTemplate: "Run bounded check",
      budget: { maxTotalTokens: 1000, maxWallClockMs: 60_000, maxTurns: 5 },
    });
    const f1 = await gateway.triggerEngine.fireTrigger(String(t1.triggerId));
    engine.emitNotification("thread/tokenUsage/updated", {
      threadId: f1.threadId,
      tokenUsage: { total: { totalTokens: 1500 } },
    });

    await waitFor(() =>
      engine.requests.some(
        (r) => r.method === "turn/interrupt" && (r.params as { threadId: string }).threadId === f1.threadId,
      ),
    );
    const run1 = store.getRun(String(f1.runId));
    expect(run1?.status).toBe("budget_exceeded");
    expect(run1?.exitReason).toBe("token_budget_exceeded");

    // B. Wall-clock budget breach (< 2s gate)
    const t2 = gateway.triggerEngine.createTrigger({
      name: "WallClock Capped",
      kind: "cron",
      spec: { cron: "0 9 * * *" },
      promptTemplate: "Slow task",
      budget: { maxTotalTokens: 999_999, maxWallClockMs: 70, maxTurns: 5 },
    });
    const f2 = await gateway.triggerEngine.fireTrigger(String(t2.triggerId));
    await waitFor(() =>
      engine.requests.some(
        (r) => r.method === "turn/interrupt" && (r.params as { threadId: string }).threadId === f2.threadId,
      ),
    );
    const run2 = store.getRun(String(f2.runId));
    expect(run2?.status).toBe("budget_exceeded");
    expect(run2?.exitReason).toBe("wall_clock_exceeded");
  });

  it("tracks per-run token deltas instead of lifetime thread cumulative totals and records nested turn/completed status", async () => {
    const { gateway, engine, store } = await startP7Harness();
    gateway.opsService.setDefaultBudget({
      enabled: true,
      maxTotalTokens: 150_000,
      maxTurns: 20,
      maxWallClockMs: 600_000,
    });

    const threadId = "thread-multi-turn-budget";
    // Simulate a thread with pre-existing cumulative history (e.g. after gateway restart or prior turns)
    await gateway.executeTrackedClientRequest("turn/start", {
      threadId,
      input: [{ type: "text", text: "继续任务", text_elements: [] }],
    });

    // Step 1 uses 58,214 tokens, bringing thread cumulative total to 217,940 (> 150,000)
    engine.emitNotification("thread/tokenUsage/updated", {
      threadId,
      turnId: "turn-4",
      tokenUsage: {
        total: { totalTokens: 217_940 },
        last: { totalTokens: 58_214 },
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(
      engine.requests.some(
        (r) => r.method === "turn/interrupt" && (r.params as { threadId: string }).threadId === threadId,
      ),
    ).toBe(false);

    // Step 2 uses another 50,000 tokens -> run delta = 108,214 (still <= 150,000)
    engine.emitNotification("thread/tokenUsage/updated", {
      threadId,
      turnId: "turn-4",
      tokenUsage: {
        total: { totalTokens: 267_940 },
        last: { totalTokens: 50_000 },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(
      engine.requests.some(
        (r) => r.method === "turn/interrupt" && (r.params as { threadId: string }).threadId === threadId,
      ),
    ).toBe(false);

    // Step 3 uses another 60,000 tokens -> run delta = 168,214 (> 150,000) -> NOW trips
    engine.emitNotification("thread/tokenUsage/updated", {
      threadId,
      turnId: "turn-4",
      tokenUsage: {
        total: { totalTokens: 327_940 },
        last: { totalTokens: 60_000 },
      },
    });
    await waitFor(() =>
      engine.requests.some(
        (r) => r.method === "turn/interrupt" && (r.params as { threadId: string }).threadId === threadId,
      ),
    );
    const runsAfterBreach = store.listRuns({ threadId, limit: 5 });
    expect(runsAfterBreach[0]?.status).toBe("budget_exceeded");

    // A subsequent manual interrupt reported via nested params.turn.status is recorded as interrupted
    const threadId2 = "thread-manual-interrupt";
    await gateway.executeTrackedClientRequest("turn/start", {
      threadId: threadId2,
      input: [{ type: "text", text: "Manual stop test", text_elements: [] }],
    });
    engine.emitNotification("turn/completed", {
      threadId: threadId2,
      turn: { id: "turn-m1", status: "interrupted" },
    });
    const manualRuns = store.listRuns({ threadId: threadId2, limit: 5 });
    expect(manualRuns[0]?.status).toBe("interrupted");
    expect(manualRuns[0]?.exitReason).toBe("interrupted");
  });

  it("executes due Cron triggers headlessly (0 browsers open) and verifies HMAC-SHA256 webhooks", async () => {
    const { gateway, engine, store, port } = await startP7Harness();

    // Verify cron next-time calculation
    const base = new Date(2026, 11, 12, 9, 2, 15).getTime();
    const next = computeNextCronTime("*/5 * * * *", base);
    expect(next).toBe(new Date(2026, 11, 12, 9, 5, 0).getTime());

    // Headless cron execution with 0 clients connected
    const dueTrigger = gateway.triggerEngine.createTrigger({
      name: "Morning Digest",
      kind: "cron",
      spec: { cron: "*/5 * * * *" },
      promptTemplate: "Digest at {{timestamp}}",
      nextRunAt: Date.now() - 1000,
    });
    const firedList = await gateway.triggerEngine.tick(Date.now());
    expect(firedList).toHaveLength(1);
    expect(firedList[0].fired).toBe(true);
    expect(engine.requests.some((r) => r.method === "thread/start")).toBe(true);
    expect(engine.requests.some((r) => r.method === "turn/start")).toBe(true);

    const events = store.listEventsAfter({ afterSeq: 0, threadId: String(firedList[0].threadId) });
    expect(events.some((e) => e.kind === "gateway/triggerFired")).toBe(true);
    expect(store.getTrigger(String(dueTrigger.triggerId))?.lastRunAt).not.toBeNull();

    // Signed webhook test
    const secret = "super-secret-hmac-key";
    const hook = gateway.triggerEngine.createTrigger({
      name: "CI Failure Hook",
      kind: "webhook",
      spec: { secret },
      promptTemplate: "Investigate {{event}}",
    });
    const rawBody = JSON.stringify({ repo: "codex-web", status: "failed" });

    // Invalid signature -> 401
    const badRes = await fetch(`http://127.0.0.1:${port}/api/gateway/webhooks/${hook.triggerId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Codex-Signature": "sha256=deadbeef" },
      body: rawBody,
    });
    expect(badRes.status).toBe(401);

    // Valid HMAC-SHA256 signature -> 202 and fires trigger
    const goodSig = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
    const goodRes = await fetch(`http://127.0.0.1:${port}/api/gateway/webhooks/${hook.triggerId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Codex-Signature": goodSig },
      body: rawBody,
    });
    expect(goodRes.status).toBe(202);
    const goodBody = await goodRes.json();
    expect(goodBody.fired).toBe(true);
  });

  it("serves standard MCP JSON-RPC at POST /mcp with all 5 upgrade-immune control tools", async () => {
    const { store, port } = await startP7Harness();
    const mcpCall = async (method: string, params?: unknown, id = 1) => {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      expect(res.status).toBe(200);
      return res.json();
    };

    const init = await mcpCall("initialize", { clientInfo: { name: "test", version: "1.0" } }, 1);
    expect(init.result.serverInfo.name).toBe("codex-web-control");

    const list = await mcpCall("tools/list", {}, 2);
    const names = list.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual([
      "gateway_status",
      "gateway_schedule_task",
      "gateway_search_episodes",
      "gateway_propose_skill",
      "gateway_notify",
    ]);

    // Seed an episode and verify FTS5 search via MCP
    store.recordEpisode({
      runId: "r-1",
      threadId: "t-1",
      cwd: "/Users/adisonlau/codex-web",
      intentSummary: "Fix WebSocket origin validation CSWSH bug",
      outcome: "success",
      frictionTags: ["websocket", "security"],
    });
    const search = await mcpCall(
      "tools/call",
      { name: "gateway_search_episodes", arguments: { query: "CSWSH" } },
      3,
    );
    expect(search.result.structuredContent.episodes).toHaveLength(1);
    expect(search.result.structuredContent.episodes[0].threadId).toBe("t-1");

    // Propose a skill -> strictly gated as 'draft' in evolution_candidates (never direct disk write)
    const proposal = await mcpCall(
      "tools/call",
      {
        name: "gateway_propose_skill",
        arguments: {
          kind: "skill",
          targetPath: "~/.local/share/codex/skills/ws-audit/SKILL.md",
          diffOrContent: "# WS Audit Skill\nCheck Origin header on upgrade.",
          sourceEpisodeIds: [search.result.structuredContent.episodes[0].episodeId],
        },
      },
      4,
    );
    expect(proposal.result.structuredContent.candidate.status).toBe("draft");
    expect(store.listEvolutionCandidates({ status: "draft" })).toHaveLength(1);

    // Schedule a task via MCP -> defaults to read-only sandbox
    const sched = await mcpCall(
      "tools/call",
      {
        name: "gateway_schedule_task",
        arguments: {
          action: "create",
          name: "Daily Repo Health",
          kind: "cron",
          spec: { cron: "0 9 * * *" },
          promptTemplate: "Run verify:contract and report status",
        },
      },
      5,
    );
    expect(sched.result.structuredContent.created.sandboxProfile).toBe("read-only");
  });
});
