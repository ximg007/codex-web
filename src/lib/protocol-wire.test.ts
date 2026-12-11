// @vitest-environment node
import { describe, it, expect, afterAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import WebSocket from "ws";

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Could not allocate port"));
        return;
      }
      const port = addr.port;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

async function waitForReady(port: number, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/readyz`);
      if (resp.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`codex app-server on port ${port} did not become ready`);
}

describe("Live codex app-server wire contract", () => {
  let proc: ChildProcess | null = null;

  afterAll(() => {
    if (proc && !proc.killed) {
      proc.kill("SIGTERM");
    }
  });

  it("verifies initialize, model/list, thread/start, thread/resume, thread/list, and cleanup", async () => {
    const port = await findFreePort();
    proc = spawn("codex", ["app-server", "--listen", `ws://127.0.0.1:${port}`], {
      stdio: "ignore",
    });

    await waitForReady(port);

    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    let nextId = 1;
    const rpc = <T,>(method: string, params: unknown = {}): Promise<T> =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        const onMessage = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(raw.toString());
          if (msg.id !== id) return;
          ws.off("message", onMessage);
          if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
          else resolve(msg.result as T);
        };
        ws.on("message", onMessage);
        ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      });

    const initResp = await rpc<{ userAgent: string; codexHome: string }>("initialize", {
      clientInfo: { name: "codex-web-wire-test", version: "0.2.0" },
      capabilities: null,
    });
    expect(initResp.userAgent).toBeTruthy();
    ws.send(JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }));

    const modelsResp = await rpc<{ data: Array<{ id: string; model: string }> }>("model/list", {
      includeHidden: false,
    });
    expect(Array.isArray(modelsResp.data)).toBe(true);
    expect(modelsResp.data.length).toBeGreaterThan(0);

    const started = await rpc<{ thread: { id: string }; model: string }>("thread/start", {
      ephemeral: true,
    });
    expect(started.thread.id).toBeTruthy();

    const configResp = await rpc<{ config: Record<string, unknown> }>("config/read", {});
    expect(configResp.config).toBeDefined();

    const listed = await rpc<{
      data: Array<{ id: string; status: { type: string } }>;
    }>("thread/list", { limit: 10 });
    expect(Array.isArray(listed.data)).toBe(true);

    const nonActive = listed.data.find((entry) => entry.status?.type !== "active");
    if (nonActive) {
      try {
        const resumed = await rpc<{ thread: { id: string }; model: string }>("thread/resume", {
          threadId: nonActive.id,
        });
        expect(resumed.thread.id).toBe(nonActive.id);
        expect(resumed.model).toBeTruthy();
      } catch (err) {
        expect(String(err)).toMatch(/active writer|no rollout/i);
        const readResp = await rpc<{ thread: { id: string } }>("thread/read", {
          threadId: nonActive.id,
          includeTurns: true,
        });
        expect(readResp.thread.id).toBe(nonActive.id);
      }
    }

    ws.close();
  }, 20_000);
});
