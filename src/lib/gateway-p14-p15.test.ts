// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Readable } from "node:stream";
import { GatewayStore } from "../../server/store.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import { CheckpointService } from "../../server/checkpoint-service.mjs";

class MockEngine {
  notificationHandlers = new Set<(method: string, params: unknown) => void>();
  serverRequestHandlers = new Set<(id: string | number, method: string, params: unknown) => void>();
  statusHandlers = new Set<(status: unknown) => void>();
  requests: Array<{ method: string; params: unknown }> = [];
  responses = new Map<string, (params: unknown) => unknown>();

  async start() {}
  async stop() {}
  getStatus() {
    return {
      state: "ready",
      runtime: {
        mode: "managed-daemon",
        appServerVersion: "0.177.3",
        cliVersion: "0.177.3",
        versionSkew: false,
      },
      capabilities: {
        engine: "codex-v2",
        clientMethods: ["turn/start", "thread/list", "thread/read"],
        serverNotifications: ["turn/completed"],
        serverRequests: ["item/commandExecution/requestApproval"],
        features: { turnSteer: true },
        degradations: [],
      },
      reconnectAttempts: 0,
      lastError: null,
    };
  }
  getCapabilities() {
    return this.getStatus().capabilities;
  }
  onNotification(fn: (method: string, params: unknown) => void) {
    this.notificationHandlers.add(fn);
    return () => this.notificationHandlers.delete(fn);
  }
  onServerRequest(fn: (id: string | number, method: string, params: unknown) => void) {
    this.serverRequestHandlers.add(fn);
    return () => this.serverRequestHandlers.delete(fn);
  }
  onStatusChange(fn: (status: unknown) => void) {
    this.statusHandlers.add(fn);
    return () => this.statusHandlers.delete(fn);
  }
  emitNotification(method: string, params: unknown) {
    for (const fn of this.notificationHandlers) fn(method, params);
  }
  async request(method: string, params: unknown) {
    this.requests.push({ method, params });
    const handler = this.responses.get(method);
    if (handler) return handler(params);
    if (method === "turn/start") return { turn: { id: "turn-1" } };
    if (method === "thread/start") return { thread: { id: "thread-new", cwd: (params as { cwd?: string })?.cwd ?? "/tmp" } };
    return {};
  }
  respondToServerRequest() {}
  sendNotification() {}
}

async function invokeGatewayHttp(
  gateway: CodexGateway,
  method: string,
  url: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const chunks = body !== undefined ? [Buffer.from(JSON.stringify(body), "utf8")] : [];
  const req = Readable.from(chunks) as Readable & {
    method: string;
    url: string;
    headers: Record<string, string>;
  };
  req.method = method;
  req.url = url;
  req.headers = { host: "127.0.0.1:5180", "content-type": "application/json" };

  let statusCode = 200;
  let raw = "";
  const res = {
    writeHead(code: number) {
      statusCode = code;
    },
    end(chunk?: string) {
      if (chunk) raw += chunk;
    },
  };

  await gateway.handleHttpRequest(req as never, res as never);
  return { status: statusCode, json: raw ? JSON.parse(raw) : null };
}

describe("P14 & P15 Gateway Store v5, CWD Persistence, OpsService & Automation APIs", () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("persists thread_context CWDs across store restarts, supports tail event queries, and filters runs", () => {
    const dir = makeTempDir("cw-store-v5-");
    const dbPath = join(dir, "gateway.db");
    const store = new GatewayStore(dbPath);

    store.upsertThreadCwd("t-1", "/Users/adisonlau/codex-web");
    store.setSetting("default_budget", { maxTotalTokens: 120000, maxTurns: 12, maxWallClockMs: 300000 });

    store.appendEvent({ threadId: "t-1", source: "gateway", kind: "gateway/one", payload: { n: 1 } });
    store.appendEvent({ threadId: "t-2", source: "trigger", kind: "trigger/fired", payload: { n: 2 } });
    store.appendEvent({ threadId: "t-1", source: "gateway", kind: "gateway/two", payload: { n: 3 } });

    store.createRun({ threadId: "t-1", triggerId: "trig-a", status: "completed" });
    store.createRun({ threadId: "t-2", triggerId: "trig-b", status: "failed" });

    const latestAll = store.listEventsLatest({ limit: 2 });
    expect(latestAll.map((e: { kind: string }) => e.kind)).toEqual(["gateway/two", "trigger/fired"]);

    const latestFiltered = store.listEventsLatest({ source: "trigger", limit: 10 });
    expect(latestFiltered).toHaveLength(1);
    expect(latestFiltered[0].kind).toBe("trigger/fired");

    const runsForA = store.listRuns({ triggerId: "trig-a", limit: 10 });
    expect(runsForA).toHaveLength(1);
    expect(runsForA[0].threadId).toBe("t-1");

    store.close();

    // Re-open to prove SQLite persistence across restarts
    const reopened = new GatewayStore(dbPath);
    expect(reopened.getThreadCwd("t-1")).toBe("/Users/adisonlau/codex-web");
    expect(reopened.loadThreadCwds().get("t-1")).toBe("/Users/adisonlau/codex-web");
    expect(reopened.getSetting("default_budget")).toEqual({
      maxTotalTokens: 120000,
      maxTurns: 12,
      maxWallClockMs: 300000,
    });
    reopened.close();
  });

  it("hydrates threadCwds from thread/list and captures real Git checkpoint + non-null episode cwd on turn/start", async () => {
    const dir = makeTempDir("cw-cwd-ckpt-");
    const repoDir = join(dir, "repo");
    const dbPath = join(dir, "gateway.db");
    execFileSync("git", ["init", repoDir]);
    execFileSync("git", ["-C", repoDir, "config", "user.email", "test@example.com"]);
    execFileSync("git", ["-C", repoDir, "config", "user.name", "Test"]);
    writeFileSync(join(repoDir, "README.md"), "hello\n");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-m", "init"]);

    const store = new GatewayStore(dbPath);
    const engine = new MockEngine();
    engine.responses.set("thread/list", () => ({
      data: [{ id: "thread-git-1", cwd: repoDir }],
    }));
    const gateway = new CodexGateway({ engine: engine as never, store });
    await gateway.start();

    // Simulate frontend loading threads list (hydrates threadCwds + persists to SQLite)
    await gateway.executeTrackedClientRequest("thread/list", {});
    expect(store.getThreadCwd("thread-git-1")).toBe(repoDir);

    // Start a turn WITHOUT explicit cwd in params — must resolve from hydrated threadCwds!
    await gateway.executeTrackedClientRequest("turn/start", {
      threadId: "thread-git-1",
      input: [{ type: "text", text: "inspect repo" }],
    });

    const checkpoints = store.listCheckpoints({ threadId: "thread-git-1" });
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0].turnId).toBe("turn-1");

    // Finish turn -> EpisodeExtractor must receive fallbackCwd so episode.cwd is NOT null!
    engine.emitNotification("turn/completed", {
      threadId: "thread-git-1",
      turn: { id: "turn-1", status: "completed" },
    });

    const episodes = store.searchEpisodes({ query: "", limit: 10 });
    expect(episodes).toHaveLength(1);
    expect(episodes[0].cwd).toBe(repoDir);

    await gateway.stop();
  });

  it("memoizes non-git cwd lookups in CheckpointService to avoid repeated subprocess overhead", async () => {
    const dir = makeTempDir("cw-nongit-");
    const store = new GatewayStore(join(dir, "gateway.db"));
    const svc = new CheckpointService({ store });
    const first = await svc.resolveGitRepo(dir);
    const second = await svc.resolveGitRepo(dir);
    expect(first).toBeNull();
    expect(second).toBeNull();
    expect(svc.isCachedNonGit(dir)).toBe(true);
    store.close();
  });

  it("serves P14/P15 HTTP routes: policy dry-run, persisted budget, runs list, latest events, and channel test", async () => {
    const dir = makeTempDir("cw-ops-api-");
    const store = new GatewayStore(join(dir, "gateway.db"));
    const engine = new MockEngine();
    const fetchCalls: Array<{ url: string; body: string }> = [];
    const gateway = new CodexGateway({
      engine: engine as never,
      store,
      fetchImpl: (async (url: string, init?: { body?: string }) => {
        fetchCalls.push({ url, body: String(init?.body ?? "") });
        return { ok: true, status: 200 };
      }) as never,
    });
    await gateway.start();

    // 1. Policy rule + dry-run (both user rule match and builtin headless destructive deny)
    await invokeGatewayHttp(gateway, "POST", "/api/gateway/policy", {
      name: "Allow vitest",
      scope: "all",
      method: "item/commandExecution/requestApproval",
      commandRegex: "^npm\\s+test",
      action: "allow",
      priority: 10,
    });

    const dryAllow = await invokeGatewayHttp(gateway, "POST", "/api/gateway/policy/dry-run", {
      method: "item/commandExecution/requestApproval",
      command: "npm test",
      isHeadless: false,
    });
    expect(dryAllow.status).toBe(200);
    expect((dryAllow.json as { decision: { action: string } }).decision.action).toBe("allow");

    const dryHeadlessDeny = await invokeGatewayHttp(gateway, "POST", "/api/gateway/policy/dry-run", {
      method: "item/commandExecution/requestApproval",
      command: "rm -rf /tmp/demo",
      isHeadless: true,
    });
    expect(dryHeadlessDeny.status).toBe(200);
    expect((dryHeadlessDeny.json as { decision: { action: string; ruleId: string } }).decision.action).toBe("deny");
    expect((dryHeadlessDeny.json as { decision: { ruleId: string } }).decision.ruleId).toBe(
      "builtin:deny-destructive-shell-headless",
    );

    // 2. Budget GET / PUT + validation
    const badBudget = await invokeGatewayHttp(gateway, "PUT", "/api/gateway/budget", {
      maxTotalTokens: -5,
    });
    expect(badBudget.status).toBe(400);

    const putBudget = await invokeGatewayHttp(gateway, "PUT", "/api/gateway/budget", {
      enabled: true,
      maxTotalTokens: 500000,
      maxTurns: 25,
      maxWallClockMs: 600000,
    });
    expect(putBudget.status).toBe(200);
    const getBudget = await invokeGatewayHttp(gateway, "GET", "/api/gateway/budget");
    expect((getBudget.json as { budget: { maxTotalTokens: number; enabled: boolean } }).budget.maxTotalTokens).toBe(
      500000,
    );
    expect((getBudget.json as { budget: { enabled: boolean } }).budget.enabled).toBe(true);

    // 3. Runs & latest events
    store.createRun({ threadId: "t-run", triggerId: "trig-1", status: "completed" });
    const runsResp = await invokeGatewayHttp(gateway, "GET", "/api/gateway/runs?triggerId=trig-1");
    expect(runsResp.status).toBe(200);
    expect((runsResp.json as { runs: Array<{ triggerId: string }> }).runs).toHaveLength(1);

    const latestEvResp = await invokeGatewayHttp(gateway, "GET", "/api/gateway/events?latest=1&limit=5");
    expect(latestEvResp.status).toBe(200);
    expect(Array.isArray((latestEvResp.json as { events: unknown[] }).events)).toBe(true);

    // 4. Channel test endpoint
    const chCreate = await invokeGatewayHttp(gateway, "POST", "/api/gateway/channels", {
      name: "Ops Hook",
      kind: "webhook",
      config: { url: "https://example.test/hook", secret: "s3cr3t" },
      enabled: true,
    });
    const channelId = (chCreate.json as { channel: { channelId: string } }).channel.channelId;
    const chTest = await invokeGatewayHttp(
      gateway,
      "POST",
      `/api/gateway/channels/${encodeURIComponent(channelId)}/test`,
      {},
    );
    expect(chTest.status).toBe(200);
    expect((chTest.json as { result: { delivered: boolean } }).result.delivered).toBe(true);
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe("https://example.test/hook");

    await gateway.stop();
  });
});
