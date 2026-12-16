// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { WebSocketServer } from "ws";
import { CodexV2Adapter } from "./codex-v2-adapter.mjs";
import { describeFallbackReason } from "./daemon-resolver.mjs";

const cleanups = [];

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()();
  }
});

function startFakeAppServer() {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    const sockets = new Set();
    let connections = 0;
    wss.on("connection", (ws) => {
      connections += 1;
      sockets.add(ws);
      ws.on("close", () => sockets.delete(ws));
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.id !== undefined && typeof msg.method === "string") {
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "fake" } }));
        }
      });
    });
    wss.on("listening", () => {
      const { port } = wss.address();
      const server = {
        url: `ws://127.0.0.1:${port}`,
        get connections() {
          return connections;
        },
        notify(method, params) {
          for (const ws of sockets) ws.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
        },
        dropAll() {
          for (const ws of sockets) ws.terminate();
        },
      };
      cleanups.push(
        () =>
          new Promise((done) => {
            for (const ws of sockets) ws.terminate();
            wss.close(() => done());
          }),
      );
      resolve(server);
    });
  });
}

class TestAdapter extends CodexV2Adapter {
  async ensureSpawnedFallback() {
    this.spawnCount = (this.spawnCount ?? 0) + 1;
  }
}

function makeAdapter(opts) {
  const adapter = new TestAdapter({ probeSchema: false, reconnectBaseMs: 10, ...opts });
  cleanups.push(() => adapter.stop());
  return adapter;
}

const managed = (srv, extra = {}) => ({
  mode: "managed-daemon",
  endpoint: srv.url,
  binaryPath: "codex",
  cliVersion: "0.178.0",
  appServerVersion: "0.178.0",
  versionSkew: false,
  socketPath: "/tmp/fake-daemon.sock",
  fallbackReason: null,
  ...extra,
});

const fallback = (srv) => ({
  mode: "spawned-fallback",
  endpoint: srv.url,
  binaryPath: "codex",
  cliVersion: "0.178.0",
  appServerVersion: "0.178.0",
  versionSkew: false,
  socketPath: null,
  fallbackPort: 0,
  fallbackReason: "managed daemon socket not found: /tmp/fake-daemon.sock",
});

async function waitFor(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("waitFor timed out");
}

describe("upstream failover", () => {
  it("waits for a restarting managed daemon instead of falling back immediately", async () => {
    const daemon = await startFakeAppServer();
    const child = await startFakeAppServer();
    let daemonUp = true;
    let calls = 0;
    const adapter = makeAdapter({
      daemonGraceMs: 3000,
      upstreamProbeIntervalMs: 0,
      resolveTarget: async () => {
        calls += 1;
        return daemonUp ? managed(daemon) : fallback(child);
      },
    });
    await adapter.start();
    expect(adapter.getStatus().runtime.mode).toBe("managed-daemon");

    daemonUp = false;
    daemon.dropAll();
    await waitFor(() => calls >= 4);
    expect(adapter.getStatus().state).toBe("reconnecting");
    expect(adapter.getStatus().lastError).toContain("Waiting for managed daemon");

    daemonUp = true;
    await waitFor(() => adapter.getStatus().state === "ready");
    expect(adapter.getStatus().runtime.mode).toBe("managed-daemon");
    expect(adapter.spawnCount ?? 0).toBe(0);
    expect(child.connections).toBe(0);
  });

  it("falls back after the grace window and records why", async () => {
    const daemon = await startFakeAppServer();
    const child = await startFakeAppServer();
    let daemonUp = true;
    const adapter = makeAdapter({
      daemonGraceMs: 50,
      upstreamProbeIntervalMs: 0,
      resolveTarget: async () => (daemonUp ? managed(daemon) : fallback(child)),
    });
    await adapter.start();
    daemonUp = false;
    daemon.dropAll();
    await waitFor(
      () =>
        adapter.getStatus().state === "ready" &&
        adapter.getStatus().runtime?.mode === "spawned-fallback",
    );
    expect(adapter.getStatus().runtime.fallbackReason).toContain("socket not found");
    expect(adapter.spawnCount).toBe(1);
    expect(child.connections).toBe(1);
  });

  it("switches back to the managed daemon only once no turn is active", async () => {
    const daemon = await startFakeAppServer();
    const child = await startFakeAppServer();
    let daemonUp = false;
    const adapter = makeAdapter({
      daemonGraceMs: 1000,
      upstreamProbeIntervalMs: 20,
      resolveTarget: async () => (daemonUp ? managed(daemon) : fallback(child)),
    });
    await adapter.start();
    expect(adapter.getStatus().runtime.mode).toBe("spawned-fallback");

    child.notify("turn/started", { threadId: "t1", turn: { id: "turn-1" } });
    await waitFor(() => adapter.activeTurns.size === 1);
    daemonUp = true;
    await waitFor(() =>
      Boolean(adapter.getStatus().runtime?.switchPending?.includes("1 active turn")),
    );
    expect(adapter.getStatus().runtime.mode).toBe("spawned-fallback");
    expect(daemon.connections).toBe(0);

    child.notify("turn/completed", { threadId: "t1", turn: { id: "turn-1", status: "completed" } });
    await waitFor(
      () =>
        adapter.getStatus().state === "ready" &&
        adapter.getStatus().runtime?.mode === "managed-daemon",
    );
    expect(daemon.connections).toBe(1);
  });

  it("refreshes versionSkew from live probes instead of boot-time values", async () => {
    const daemon = await startFakeAppServer();
    let cliVersion = "0.178.0";
    const adapter = makeAdapter({
      upstreamProbeIntervalMs: 20,
      resolveTarget: async () => managed(daemon, { cliVersion }),
    });
    await adapter.start();
    expect(adapter.getStatus().runtime.versionSkew).toBe(false);

    cliVersion = "0.179.0";
    await waitFor(() => adapter.getStatus().runtime?.versionSkew === true);
    expect(adapter.getStatus().runtime.cliVersion).toBe("0.179.0");
    expect(typeof adapter.getStatus().runtime.versionCheckedAt).toBe("number");
  });
});

describe("describeFallbackReason", () => {
  it("explains each fallback cause", () => {
    expect(describeFallbackReason({ forcedMode: "spawn" })).toBe("CODEX_GATEWAY_MODE=spawn");
    expect(describeFallbackReason({ daemon: null })).toContain("not found");
    expect(describeFallbackReason({ daemon: { status: "stopped", socketPath: "/s" } })).toBe(
      "managed daemon status=stopped",
    );
    expect(describeFallbackReason({ daemon: { status: "running", socketPath: null } })).toContain(
      "socketPath missing",
    );
    expect(
      describeFallbackReason({ daemon: { status: "running", socketPath: "/s" }, socketExists: false }),
    ).toBe("managed daemon socket not found: /s");
    expect(
      describeFallbackReason({ daemon: { status: "running", socketPath: "/s" }, socketExists: true }),
    ).toBeNull();
  });
});
