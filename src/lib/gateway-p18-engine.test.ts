import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayStore } from "../../server/store.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import { AcpStdioAdapter } from "../../server/acp-engine-adapter.mjs";
import type { AgentEnginePort, EngineStatusSnapshot } from "../../server/types.d.mts";

class MockSwitchableEngine implements AgentEnginePort {
  kind: "codex-v2" | "acp-stdio";
  shouldFailStart: boolean;
  started = false;
  stopped = false;
  private statusHandlers = new Set<(status: EngineStatusSnapshot) => void>();

  constructor(kind: "codex-v2" | "acp-stdio", shouldFailStart = false) {
    this.kind = kind;
    this.shouldFailStart = shouldFailStart;
  }

  async start() {
    if (this.shouldFailStart) {
      throw new Error(`Simulated ${this.kind} boot failure`);
    }
    this.started = true;
    const snap = this.getStatus();
    for (const h of this.statusHandlers) h(snap);
  }

  async stop() {
    this.stopped = true;
  }

  getStatus(): EngineStatusSnapshot {
    return {
      state: this.started && !this.stopped ? "ready" : "disconnected",
      runtime: {
        mode: this.kind === "codex-v2" ? "managed-daemon" : "spawned-fallback",
        endpoint: this.kind === "codex-v2" ? "ws+unix:///mock.sock:/" : "stdio://mock-acp",
        binaryPath: this.kind === "codex-v2" ? "/usr/local/bin/codex" : "/usr/local/bin/mock-acp",
        cliVersion: "0.177.3",
        appServerVersion: this.kind === "codex-v2" ? "0.177.3" : "acp-1",
        versionSkew: false,
        socketPath: null,
      },
      initResult: { userAgent: `${this.kind}/1.0` },
      capabilities: this.getCapabilities(),
      reconnectAttempts: 0,
      lastError: null,
    };
  }

  getInitResult() {
    return { userAgent: `${this.kind}/1.0` };
  }

  getCapabilities() {
    return {
      engine: this.kind,
      appServerVersion: this.kind === "codex-v2" ? "0.177.3" : "acp-1",
      cliVersion: "0.177.3",
      userAgent: `${this.kind}/1.0`,
      probedAt: Date.now(),
      clientMethods: ["initialize", "thread/start", "turn/start"],
      serverNotifications: [],
      serverRequests: [],
      features: {
        turnSteer: this.kind === "codex-v2",
        threadInjectItems: this.kind === "codex-v2",
        threadRevert: false,
        threadGoals: false,
        threadSections: false,
        threadAttachments: false,
        dynamicTools: false,
        fsWatch: false,
        permissionsApproval: false,
        mcpElicitation: false,
        reviewStart: this.kind === "codex-v2",
        accountUsage: this.kind === "codex-v2",
      },
      degradations: [],
    };
  }

  async request() {
    return {};
  }

  notify() {}

  respondToServerRequest() {}

  onNotification() {
    return () => {};
  }

  onServerRequest() {
    return () => {};
  }

  onStatusChange(handler: (status: EngineStatusSnapshot) => void) {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function bootEngineGateway(options: {
  initialEngine?: MockSwitchableEngine;
  engineFactory?: (cfg: { engineKind: "codex-v2" | "acp-stdio"; acpCommand: string; acpArgs: string[] }) => AgentEnginePort;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "codex-p18-engine-"));
  const store = new GatewayStore(join(dir, "gateway.db"));
  const engine = options.initialEngine ?? new MockSwitchableEngine("codex-v2");
  const gateway = new CodexGateway({
    engine,
    store,
    triggerTickIntervalMs: 60_000,
    ...(options.engineFactory ? { engineFactory: options.engineFactory } : {}),
  });
  await gateway.start();

  const server: Server = createServer(async (req, res) => {
    const handled = await gateway.handleHttpRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  cleanups.push(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  return { gateway, engine, store, port, baseUrl: `http://127.0.0.1:${port}` };
}

describe("P18 Gateway Engine Config & Hot-Switch API", () => {
  it("returns active and configured engine state from GET /api/gateway/engine", async () => {
    const { baseUrl } = await bootEngineGateway();
    const resp = await fetch(`${baseUrl}/api/gateway/engine`);
    expect(resp.status).toBe(200);
    const data = await resp.json();
    expect(data.active.engineKind).toBe("codex-v2");
    expect(data.active.state).toBe("ready");
    expect(data.configured.engineKind).toBe("codex-v2");
    expect(data.restartRequired).toBe(false);
  });

  it("validates acp-stdio payload and persists config without disrupting running engine when applyNow=false", async () => {
    const { baseUrl, engine, store } = await bootEngineGateway();

    const badResp = await fetch(`${baseUrl}/api/gateway/engine`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ engineKind: "acp-stdio", acpCommand: "   " }),
    });
    expect(badResp.status).toBe(400);

    const saveResp = await fetch(`${baseUrl}/api/gateway/engine`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        engineKind: "acp-stdio",
        acpCommand: "/usr/local/bin/my-acp",
        acpArgs: "--stdio --verbose",
        acpEngineName: "my-acp",
        applyNow: false,
      }),
    });
    expect(saveResp.status).toBe(200);
    const saved = await saveResp.json();
    expect(saved.switched).toBe(false);
    expect(saved.restartRequired).toBe(true);
    expect(saved.active.engineKind).toBe("codex-v2");
    expect(saved.configured.engineKind).toBe("acp-stdio");
    expect(saved.configured.acpCommand).toBe("/usr/local/bin/my-acp");
    expect(saved.configured.acpArgs).toEqual(["--stdio", "--verbose"]);
    expect(engine.stopped).toBe(false);
    expect(store.getSetting("engine_config")).toMatchObject({
      engineKind: "acp-stdio",
      acpCommand: "/usr/local/bin/my-acp",
      acpArgs: ["--stdio", "--verbose"],
      acpEngineName: "my-acp",
    });
  });

  it("hot-switches engine safely when applyNow=true and rolls back cleanly if new engine fails to start", async () => {
    const initialEngine = new MockSwitchableEngine("codex-v2");
    const spawned: MockSwitchableEngine[] = [];
    const { baseUrl, gateway, store } = await bootEngineGateway({
      initialEngine,
      engineFactory: (cfg) => {
        const shouldFail = cfg.acpCommand.includes("broken");
        const next = new MockSwitchableEngine(cfg.engineKind, shouldFail);
        spawned.push(next);
        return next;
      },
    });

    const failResp = await fetch(`${baseUrl}/api/gateway/engine`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        engineKind: "acp-stdio",
        acpCommand: "/nonexistent/broken-acp",
        applyNow: true,
      }),
    });
    expect(failResp.status).toBe(502);
    expect(initialEngine.stopped).toBe(false);
    expect(gateway.engine).toBe(initialEngine);
    expect(store.getSetting("engine_config", null)).toBeNull();

    const okResp = await fetch(`${baseUrl}/api/gateway/engine`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        engineKind: "acp-stdio",
        acpCommand: "/usr/local/bin/mock-acp",
        acpArgs: ["--stdio"],
        applyNow: true,
      }),
    });
    expect(okResp.status).toBe(200);
    const switched = await okResp.json();
    expect(switched.switched).toBe(true);
    expect(switched.restartRequired).toBe(false);
    expect(switched.active.engineKind).toBe("acp-stdio");
    expect(initialEngine.stopped).toBe(true);
    const activeNext = spawned[spawned.length - 1];
    expect(gateway.engine).toBe(activeNext);
    expect(gateway.budgetGuard.engine).toBe(activeNext);
    expect(gateway.triggerEngine.engine).toBe(activeNext);
  });

  it("AcpStdioAdapter rejects cleanly on missing binary without crashing process and reports engine='acp-stdio'", async () => {
    const missing = new AcpStdioAdapter({
      command: "/definitely/does/not/exist/acp-bin",
      args: [],
    });
    await expect(missing.start()).rejects.toThrow();
    await missing.stop();

    const scriptDir = mkdtempSync(join(tmpdir(), "codex-p18-acp-ok-"));
    cleanups.push(() => rmSync(scriptDir, { recursive: true, force: true }));
    const script = join(scriptDir, "ok-acp.mjs");
    writeFileSync(
      script,
      `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "acp-1", agentInfo: { name: "ok-acp", version: "1.0.0" } } }) + "\\n");
        }
      });
      `,
    );
    const okAdapter = new AcpStdioAdapter({ command: process.execPath, args: [script], engineName: "ok-acp" });
    await okAdapter.start();
    expect(okAdapter.getCapabilities()?.engine).toBe("acp-stdio");
    await okAdapter.stop();
  });
});
