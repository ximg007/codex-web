// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { GatewayStore } from "../../server/store.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import { AcpStdioAdapter } from "../../server/acp-engine-adapter.mjs";
import { buildCapabilityManifest } from "../../server/contract-spec.mjs";
import type { AgentEnginePort, EngineStatusSnapshot } from "../../server/types.d.mts";

class MockP9Engine implements AgentEnginePort {
  requests: Array<{ method: string; params: unknown }> = [];
  responses: Array<{ requestId: string | number; result: unknown; error: unknown }> = [];
  private notifHandlers = new Set<(m: string, p: unknown) => void>();
  private reqHandlers = new Set<(id: string | number, m: string, p: unknown) => void>();
  private statusHandlers = new Set<(s: EngineStatusSnapshot) => void>();
  private threadSeq = 1;
  private capabilities = buildCapabilityManifest({
    appServerVersion: "0.177.3",
    cliVersion: "0.177.3",
    userAgent: "mock/0.177.3",
  });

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
        cliVersion: "0.177.3",
        appServerVersion: "0.177.3",
        versionSkew: false,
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
      return { thread: { id: `ch-thread-${this.threadSeq++}` } };
    }
    if (method === "turn/start") {
      return { turn: { id: `ch-turn-${this.requests.length}` } };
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

async function waitFor(predicate: () => boolean, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

async function bootGatewayServer(engine: AgentEnginePort, extraOpts: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "codex-gw-p9-test-"));
  const store = new GatewayStore(join(dir, "gateway.db"));
  const gateway = new CodexGateway({
    engine,
    store,
    triggerTickIntervalMs: 60_000,
    ...extraOpts,
  });
  await gateway.start();

  const httpServer = createServer(async (req, res) => {
    const handled = await gateway.handleHttpRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  const wsServer = new WebSocketServer({ noServer: true });
  httpServer.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url || "/", "http://127.0.0.1").pathname;
    if (path === "/ws") {
      wsServer.handleUpgrade(req, socket, head, (ws) => gateway.attachWsClient(ws));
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

  return { gateway, store, port, dir };
}

describe("P9 Multi-Surface Channels & Multi-Engine Port Proof", () => {
  it("delivers remote webhook approval with one-time token, resolves upstream, syncs Web UI, and routes inbound sessionKey consistently", async () => {
    const deliveries: Array<{ url: string; body: any; sig: string | null }> = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      const headers = (init?.headers || {}) as Record<string, string>;
      deliveries.push({
        url: String(url),
        body: JSON.parse(String(init?.body || "{}")),
        sig: headers["X-Codex-Signature"] || null,
      });
      return new Response("ok", { status: 200 });
    }) as typeof globalThis.fetch;

    const engine = new MockP9Engine();
    const { store, port } = await bootGatewayServer(engine, { fetchImpl: fakeFetch });

    // Register a signed remote channel
    const channelSecret = "remote-channel-secret";
    store.upsertChannel({
      channelId: "mobile-bridge",
      name: "Mobile Bridge",
      kind: "webhook",
      config: { url: "https://remote.local/notify", secret: channelSecret },
      enabled: true,
    });

    // Connect a Web UI /ws tab
    const wsMessages: any[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on("message", (d) => wsMessages.push(JSON.parse(d.toString())));
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    cleanups.push(() => ws.close());

    // Upstream emits an approval request -> both Web UI and remote channel receive it
    engine.emitServerRequest(303, "item/commandExecution/requestApproval", {
      threadId: "t-remote",
      command: "npm run build",
    });
    await waitFor(() => deliveries.length === 1 && wsMessages.some((m) => m.id === 303));

    expect(deliveries[0].sig).toMatch(/^sha256=[a-f0-9]{64}$/);
    const callbackToken = deliveries[0].body.callbackToken;
    expect(typeof callbackToken).toBe("string");

    // Invalid callback token -> 401
    const badResp = await fetch(`http://127.0.0.1:${port}/api/gateway/channels/approval-callback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: 303, decision: "accept", callbackToken: "wrong-token" }),
    });
    expect(badResp.status).toBe(401);

    // Valid remote callback -> resolves upstream AND broadcasts serverRequest/resolved to Web UI tab!
    const goodResp = await fetch(`http://127.0.0.1:${port}/api/gateway/channels/approval-callback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: 303, decision: "accept", callbackToken, actor: "iphone" }),
    });
    expect(goodResp.status).toBe(200);
    await waitFor(() =>
      wsMessages.some((m) => m.method === "serverRequest/resolved" && m.params?.requestId === 303),
    );
    expect(engine.responses).toEqual([
      { requestId: 303, result: { decision: "accept" }, error: undefined },
    ]);

    // Replay of already-used one-time token -> 401
    const replayResp = await fetch(`http://127.0.0.1:${port}/api/gateway/channels/approval-callback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: 303, decision: "decline", callbackToken }),
    });
    expect(replayResp.status).toBe(401);

    // Inbound sessionKey routing proof: two messages with same sessionKey bind to the exact same threadId
    const sendInbound = async (bodyObj: Record<string, unknown>) => {
      const raw = JSON.stringify(bodyObj);
      const sig = "sha256=" + createHmac("sha256", channelSecret).update(raw).digest("hex");
      return fetch(`http://127.0.0.1:${port}/api/gateway/channels/mobile-bridge/inbound`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Codex-Signature": sig },
        body: raw,
      });
    };

    const in1 = await (await sendInbound({ sessionKey: "feishu:chat-42", text: "Hello 1", idempotencyKey: "k1" })).json();
    const in2 = await (await sendInbound({ sessionKey: "feishu:chat-42", text: "Hello 2", idempotencyKey: "k2" })).json();
    expect(in1.createdThread).toBe(true);
    expect(in2.createdThread).toBe(false);
    expect(in2.threadId).toBe(in1.threadId);
  });

  it("swaps in a real stdio AcpStdioAdapter child process and reuses Gateway WS, PolicyEngine, durable queue, and EpisodeExtractor with zero Gateway edits", async () => {
    const scriptDir = mkdtempSync(join(tmpdir(), "acp-mock-bin-"));
    cleanups.push(() => rmSync(scriptDir, { recursive: true, force: true }));

    // Minimal real ACP-style stdio JSON-RPC child process
    const acpScript = join(scriptDir, "mock-acp.mjs");
    writeFileSync(
      acpScript,
      `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let turnCount = 0;
let lastDecision = null;

rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && msg.method === undefined) {
    lastDecision = msg.result?.decision || null;
    return;
  }
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "acp-1", agentInfo: { name: "mock-acp", version: "1.2.3" } } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp-session-1" } });
  } else if (msg.method === "session/prompt") {
    turnCount += 1;
    const tid = "acp-turn-" + turnCount;
    send({ jsonrpc: "2.0", id: msg.id, result: { turnId: tid } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, turnId: tid, kind: "turn_started" } });
    if (turnCount === 1) {
      send({ jsonrpc: "2.0", id: 901, method: "session/request_permission", params: { sessionId: msg.params.sessionId, command: "git status" } });
    }
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, turnId: tid, kind: "agent_message_chunk", text: "Echo: " + msg.params.prompt } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, turnId: tid, kind: "tool_completed", command: "git status", exitCode: 0 } });
    setTimeout(() => {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, turnId: tid, kind: "turn_completed", status: "completed" } });
    }, 40);
  }
});
`,
      "utf8",
    );

    const acpEngine = new AcpStdioAdapter({
      command: process.execPath,
      args: [acpScript],
      engineName: "mock-acp-cli",
    });
    const { gateway, store, port } = await bootGatewayServer(acpEngine);

    // Add a PolicyEngine rule -> auto-allow `git status` even on the ACP engine!
    store.upsertPolicyRule({
      ruleId: "acp-allow-git-status",
      name: "Allow git status on ACP",
      scope: "all",
      method: "item/commandExecution/requestApproval",
      commandRegex: "^git\\s+status$",
      action: "allow",
      priority: 1,
    });

    // Start a thread & turn via standard /ws client (unchanged Web SPA wire format!)
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages: any[] = [];
    ws.on("message", (d) => messages.push(JSON.parse(d.toString())));
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    cleanups.push(() => ws.close());

    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
    await waitFor(() => messages.some((m) => m.id === 1));
    expect(messages.find((m) => m.id === 1).result.userAgent).toBe("mock-acp-cli/1.2.3");

    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "thread/start", params: {} }));
    await waitFor(() => messages.some((m) => m.id === 2));
    const threadId = messages.find((m) => m.id === 2).result.thread.id;
    expect(threadId).toBe("acp-session-1");

    // Queue a 2nd turn while turn 1 runs -> proves durable queue + auto-drain work identically on ACP engine
    ws.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "turn/start",
        params: { threadId, input: [{ type: "text", text: "First ACP prompt" }] },
      }),
    );
    await waitFor(() => messages.some((m) => m.method === "turn/started"));
    await gateway.enqueueSubmission({
      threadId,
      idempotencyKey: "acp-q-2",
      payload: { input: [{ type: "text", text: "Queued ACP prompt" }] },
    });

    // Both turns should complete (turn 1 + auto-drained turn 2), PolicyEngine auto-approved request 901,
    // and EpisodeExtractor automatically recorded 2 Episodes in SQLite!
    await waitFor(
      () => messages.filter((m) => m.method === "turn/completed").length >= 2,
      4000,
    );
    expect(messages.some((m) => m.method === "item/agentMessage/delta" && m.params?.delta === "Echo: First ACP prompt")).toBe(true);
    expect(messages.some((m) => m.method === "item/agentMessage/delta" && m.params?.delta === "Echo: Queued ACP prompt")).toBe(true);
    expect(store.getApproval(901)?.resolvedBy).toBe("policy:acp-allow-git-status");
    expect(store.searchEpisodes({ limit: 10 })).toHaveLength(2);
  });
});
