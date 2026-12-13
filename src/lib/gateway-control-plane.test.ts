// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { GatewayStore } from "../../server/store.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import { buildCapabilityManifest } from "../../server/contract-spec.mjs";
import type { AgentEnginePort, EngineStatusSnapshot } from "../../server/types.d.mts";

class MockEnginePort implements AgentEnginePort {
  requests: Array<{ method: string; params: unknown }> = [];
  responses: Array<{ requestId: string | number; result: unknown; error: unknown }> = [];
  private notifHandlers = new Set<(m: string, p: unknown) => void>();
  private reqHandlers = new Set<(id: string | number, m: string, p: unknown) => void>();
  private statusHandlers = new Set<(s: EngineStatusSnapshot) => void>();
  private capabilities: ReturnType<typeof buildCapabilityManifest>;

  constructor({ turnSteer = true, paginatedTurns = false } = {}) {
    const clientMethods = turnSteer ? ["turn/start", "turn/steer"] : ["turn/start"];
    if (paginatedTurns) {
      clientMethods.push("thread/turns/list", "thread/items/list");
    }
    this.capabilities = buildCapabilityManifest({
      appServerVersion: "0.177.3",
      cliVersion: "0.177.1",
      userAgent: "mock-codex/0.177.3",
      summary: {
        clientMethods,
        serverNotifications: ["turn/started", "turn/completed"],
        serverRequests: ["item/commandExecution/requestApproval"],
      },
    });
  }

  async start() {}
  async stop() {}
  getInitResult() {
    return { userAgent: "mock-codex/0.177.3", codexHome: "/tmp/codex" };
  }
  getCapabilities() {
    return this.capabilities;
  }
  getStatus() {
    return {
      state: "ready" as const,
      runtime: {
        mode: "managed-daemon" as const,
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
    if (method === "turn/start") {
      return { turn: { id: `turn-${this.requests.length}` } };
    }
    if (method === "turn/steer") {
      return { ok: true };
    }
    if (method === "thread/resume" || method === "thread/fork") {
      const threadId = (params as { threadId?: string } | undefined)?.threadId ?? "t-1";
      return {
        thread: { id: threadId, turns: [] },
        turnsBackwardsCursor: "cur-latest",
      };
    }
    if (method === "thread/read") {
      const threadId = (params as { threadId?: string } | undefined)?.threadId ?? "t-1";
      return {
        thread: { id: threadId, turns: [] },
      };
    }
    if (method === "thread/turns/list") {
      const cursor = (params as { cursor?: string | null } | undefined)?.cursor ?? null;
      if (cursor === "cur-older") {
        return {
          data: [{ id: "turn-1", items: [{ id: "item-1", type: "userMessage" }] }],
          nextCursor: null,
        };
      }
      return {
        data: [
          { id: "turn-3", items: [{ id: "item-3", type: "agentMessage" }] },
          { id: "turn-2", items: [{ id: "item-2", type: "userMessage" }] },
        ],
        nextCursor: "cur-older",
      };
    }
    return { echoed: method, params };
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

async function startHarness({ turnSteer = true, paginatedTurns = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "codex-gw-ctrl-test-"));
  const store = new GatewayStore(join(dir, "gateway.db"));
  const engine = new MockEnginePort({ turnSteer, paginatedTurns });
  const gateway = new CodexGateway({ engine, store });
  await gateway.start();

  const httpServer = createServer(async (req, res) => {
    const handled = await gateway.handleHttpRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  const wsServer = new WebSocketServer({ noServer: true });
  const gwServer = new WebSocketServer({ noServer: true });
  httpServer.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url || "/", "http://127.0.0.1").pathname;
    if (path === "/ws") {
      wsServer.handleUpgrade(req, socket, head, (ws) => gateway.attachWsClient(ws));
    } else if (path === "/gw") {
      gwServer.handleUpgrade(req, socket, head, (ws) => gateway.attachGwClient(ws, req.url || "/gw"));
    } else {
      socket.destroy();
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

function connectWs(url: string) {
  return new Promise<{ ws: WebSocket; messages: any[] }>((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: any[] = [];
    ws.on("message", (d) => messages.push(JSON.parse(d.toString())));
    ws.once("open", () => resolve({ ws, messages }));
    ws.once("error", reject);
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

describe("CodexGateway Control Plane (P6 Chaos & Multi-Tab Invariants)", () => {
  it("multiplexes /ws initialize, fans out events, and enforces single-winner approval mutex across tabs", async () => {
    const { engine, port } = await startHarness();
    const tabA = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const tabB = await connectWs(`ws://127.0.0.1:${port}/ws`);
    cleanups.push(() => {
      tabA.ws.close();
      tabB.ws.close();
    });

    // Both tabs send initialize -> served from cached upstream init, 0 duplicate upstream calls
    tabA.ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
    tabB.ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
    await waitFor(() => tabA.messages.length >= 1 && tabB.messages.length >= 1);
    expect(tabA.messages[0].result.userAgent).toBe("mock-codex/0.177.3");
    expect(tabB.messages[0].result.userAgent).toBe("mock-codex/0.177.3");
    expect(engine.requests).toHaveLength(0);

    // Upstream sends an approval request -> both tabs receive it
    engine.emitServerRequest(77, "item/commandExecution/requestApproval", {
      threadId: "t1",
      command: "git status",
    });
    await waitFor(
      () =>
        tabA.messages.some((m) => m.id === 77) && tabB.messages.some((m) => m.id === 77),
    );

    // Both tabs race to respond -> only ONE response goes upstream, and both get serverRequest/resolved
    tabA.ws.send(JSON.stringify({ jsonrpc: "2.0", id: 77, result: { decision: "accept" } }));
    tabB.ws.send(JSON.stringify({ jsonrpc: "2.0", id: 77, result: { decision: "decline" } }));
    await waitFor(
      () =>
        tabB.messages.some((m) => m.method === "serverRequest/resolved" && m.params?.requestId === 77),
    );
    expect(engine.responses).toHaveLength(1);
    expect(engine.responses[0].requestId).toBe(77);
    expect(engine.responses[0].result).toEqual({ decision: "accept" });
  });

  it("persists lifecycle events with 0 browsers connected, replays 0-loss via /gw?afterSeq=, and skips persisting ephemeral text deltas", async () => {
    const { engine, store, port } = await startHarness();
    const tab = await connectWs(`ws://127.0.0.1:${port}/ws`);

    engine.emitNotification("turn/started", { threadId: "t1", turn: { id: "u1" } });
    engine.emitNotification("item/agentMessage/delta", { threadId: "t1", delta: "hello " });
    await waitFor(() => tab.messages.length >= 2);
    expect(tab.messages[1].method).toBe("item/agentMessage/delta");
    expect(tab.messages[1].params?.delta).toBe("hello ");

    // Chaos: close ALL browser tabs mid-turn!
    tab.ws.close();
    await waitFor(() => true);

    // Events continue arriving while 0 clients are connected
    engine.emitNotification("item/agentMessage/delta", { threadId: "t1", delta: "world" });
    engine.emitNotification("item/reasoning/summaryTextDelta", { threadId: "t1", delta: "thinking" });
    engine.emitNotification("item/completed", {
      threadId: "t1",
      item: { id: "m1", type: "agentMessage", text: "hello world" },
    });
    engine.emitNotification("turn/completed", { threadId: "t1", turn: { id: "u1" }, status: "completed" });

    // Reconnect on /gw with afterSeq=1 -> must receive item/completed, turn/completed, and episodeRecorded (no ephemeral deltas in SQLite)
    const reconnected = await connectWs(`ws://127.0.0.1:${port}/gw?afterSeq=1&threadId=t1`);
    cleanups.push(() => reconnected.ws.close());
    await waitFor(() => reconnected.messages.filter((m) => m.type === "event").length >= 3);

    const hello = reconnected.messages.find((m) => m.type === "hello");
    expect(hello.replayedCount).toBe(3);
    const replayedKinds = reconnected.messages
      .filter((m) => m.type === "event" && m.replayed)
      .map((m) => m.event.kind);
    expect(replayedKinds).toEqual([
      "item/completed",
      "turn/completed",
      "gateway/episodeRecorded",
    ]);
    const persistedKinds = store.listEventsAfter({ afterSeq: 0, threadId: "t1" }).map((e) => e.kind);
    expect(persistedKinds).not.toContain("item/agentMessage/delta");
    expect(persistedKinds).not.toContain("item/reasoning/summaryTextDelta");
  });

  it("drains durable queued_submissions on turn/completed with 0 clients connected and degrades steer when unavailable", async () => {
    const { gateway, engine, store } = await startHarness({ turnSteer: false });

    // Simulate an active turn
    engine.emitNotification("turn/started", { threadId: "t-bg", turn: { id: "u1" } });

    // Request steer while upstream lacks turn/steer -> gracefully degrades to durable queue
    const res = await gateway.enqueueSubmission({
      threadId: "t-bg",
      idempotencyKey: "bg-1",
      mode: "steer",
      payload: { input: [{ type: "text", text: "follow-up task" }] },
    });
    expect(res.degraded).toBe(true);
    expect(res.dispatchedImmediately).toBe(false);
    expect(store.listQueuedSubmissions({ threadId: "t-bg" })).toHaveLength(1);

    // With 0 browser tabs connected, turn completes -> Gateway auto-drains queue!
    engine.emitNotification("turn/completed", { threadId: "t-bg", turn: { id: "u1" }, status: "completed" });
    await waitFor(() => engine.requests.some((r) => r.method === "turn/start"));

    expect(engine.requests[0].method).toBe("turn/start");
    expect((engine.requests[0].params as { threadId: string }).threadId).toBe("t-bg");
    expect(store.listQueuedSubmissions({ threadId: "t-bg" })).toHaveLength(0);
  });

  it("upgrades legacy full-history thread/resume, thread/fork, and thread/read calls to paginated RPCs", async () => {
    const { port, engine } = await startHarness({ paginatedTurns: true });
    const client = await connectWs(`ws://127.0.0.1:${port}/ws`);
    cleanups.push(() => client.ws.close());

    const sendRpc = (id: number, method: string, params: unknown) => {
      client.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      return waitFor(() => client.messages.some((message) => message.id === id)).then(() =>
        client.messages.find((message) => message.id === id),
      );
    };

    const legacyResume = await sendRpc(1, "thread/resume", { threadId: "t-legacy" });
    expect(legacyResume.result.thread.turns.map((turn: { id: string }) => turn.id)).toEqual([
      "turn-1",
      "turn-2",
      "turn-3",
    ]);
    expect(engine.requests[0]).toEqual({
      method: "thread/resume",
      params: { threadId: "t-legacy", excludeTurns: true },
    });
    expect(engine.requests[1].method).toBe("thread/turns/list");
    expect(engine.requests[2].method).toBe("thread/turns/list");

    engine.requests.length = 0;
    const legacyFork = await sendRpc(2, "thread/fork", { threadId: "t-legacy" });
    expect(legacyFork.result.thread.turns.map((turn: { id: string }) => turn.id)).toEqual([
      "turn-1",
      "turn-2",
      "turn-3",
    ]);
    expect(engine.requests[0]).toEqual({
      method: "thread/fork",
      params: { threadId: "t-legacy", excludeTurns: true },
    });

    engine.requests.length = 0;
    const legacyRead = await sendRpc(3, "thread/read", { threadId: "t-legacy", includeTurns: true });
    expect(legacyRead.result.thread.turns.map((turn: { id: string }) => turn.id)).toEqual([
      "turn-1",
      "turn-2",
      "turn-3",
    ]);
    expect(engine.requests[0]).toEqual({
      method: "thread/read",
      params: { threadId: "t-legacy", includeTurns: false },
    });

    engine.requests.length = 0;
    await sendRpc(4, "thread/resume", { threadId: "t-modern", excludeTurns: true });
    await sendRpc(5, "thread/read", { threadId: "t-modern", includeTurns: false });
    expect(engine.requests).toEqual([
      { method: "thread/resume", params: { threadId: "t-modern", excludeTurns: true } },
      { method: "thread/read", params: { threadId: "t-modern", includeTurns: false } },
    ]);
  });

  it("tracks runs initiated via /gw turn/start identically to /ws", async () => {
    const { port, store } = await startHarness();
    const gwWs = new WebSocket(`ws://127.0.0.1:${port}/gw`);
    await new Promise<void>((resolve, reject) => {
      gwWs.once("open", () => resolve());
      gwWs.once("error", reject);
    });

    const rpcResult = await new Promise<{ id: number; result?: unknown }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("gw turn/start timeout")), 3000);
      gwWs.on("message", (raw) => {
        const parsed = JSON.parse(raw.toString());
        if (parsed.id === 77) {
          clearTimeout(timer);
          resolve(parsed);
        }
      });
      gwWs.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 77,
          method: "turn/start",
          params: { threadId: "t-gw-run", input: [{ type: "text", text: "hi" }] },
        }),
      );
    });
    gwWs.close();
    expect(rpcResult.id).toBe(77);

    const activeRun = store.getActiveRunForThread("t-gw-run");
    expect(activeRun).not.toBeNull();
    expect(activeRun?.status).toBe("running");
  });
});
