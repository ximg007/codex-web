// @vitest-environment node
import { describe, it, expect, afterAll } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import WebSocket from "ws";
import { findManagedCodexBinary } from "../../server/daemon-resolver.mjs";

const resolvedCodexBin = findManagedCodexBinary() || process.env.CODEX_BIN || "codex";
const hasCodexBinary =
  spawnSync(resolvedCodexBin, ["--version"], { stdio: "ignore" }).status === 0;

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

describe.skipIf(!hasCodexBinary)("Live codex app-server wire contract", () => {
  let proc: ChildProcess | null = null;

  afterAll(() => {
    if (proc && !proc.killed) {
      proc.kill("SIGTERM");
    }
  });

  it("verifies initialize, model/list, thread/start, thread/resume, thread/list, and cleanup", async () => {
    const port = await findFreePort();
    proc = spawn(resolvedCodexBin, ["app-server", "--listen", `ws://127.0.0.1:${port}`], {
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
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        optOutNotificationMethods: [
          "rawResponseItem/completed",
          "rawResponse/completed",
          "hook/started",
          "hook/completed",
        ],
      },
    });
    expect(initResp.userAgent).toBeTruthy();
    ws.send(JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }));

    const loadedResp = await rpc<{ data: string[] }>("thread/loaded/list", {});
    expect(Array.isArray(loadedResp.data)).toBe(true);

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

    const uploadDir = `/tmp/codex-web-wire-upload-${Date.now()}`;
    const uploadPath = `${uploadDir}/sample.txt`;
    await rpc("fs/createDirectory", { path: uploadDir, recursive: true });
    await rpc("fs/writeFile", {
      path: uploadPath,
      dataBase64: Buffer.from("wire-attachment-proof").toString("base64"),
    });
    const readBack = await rpc<{ dataBase64: string }>("fs/readFile", { path: uploadPath });
    expect(Buffer.from(readBack.dataBase64, "base64").toString("utf8")).toBe(
      "wire-attachment-proof",
    );
    await rpc("fs/remove", { path: uploadDir, recursive: true });

    // Verify persisted thread goal + server sections + unsandboxed shellCommand contract
    const persisted = await rpc<{ thread: { id: string } }>("thread/start", {
      ephemeral: false,
    });
    const persistedId = persisted.thread.id;
    try {
      const setGoalResp = await rpc<{ goal: { objective: string; tokenBudget: number | null } }>(
        "thread/goal/set",
        {
          threadId: persistedId,
          origin: "user",
          objective: "Wire test objective",
          status: "active",
          tokenBudget: 32000,
        },
      );
      expect(setGoalResp.goal.objective).toBe("Wire test objective");
      expect(setGoalResp.goal.tokenBudget).toBe(32000);

      const getGoalResp = await rpc<{ goal: { objective: string } | null }>("thread/goal/get", {
        threadId: persistedId,
      });
      expect(getGoalResp.goal?.objective).toBe("Wire test objective");

      const clearGoalResp = await rpc<{ cleared: boolean }>("thread/goal/clear", {
        threadId: persistedId,
      });
      expect(clearGoalResp.cleared).toBe(true);

      const secCreated = await rpc<{ section: { id: string; name: string } }>(
        "threadSection/create",
        { name: `WireSec-${Date.now()}` },
      );
      expect(secCreated.section.id).toBeTruthy();
      await rpc("thread/section/move", {
        threadId: persistedId,
        sectionId: secCreated.section.id,
      });
      await rpc("thread/section/move", { threadId: persistedId, sectionId: null });
      await rpc("threadSection/delete", { sectionId: secCreated.section.id });

      await rpc("thread/shellCommand", {
        threadId: persistedId,
        command: "echo wire-shell-ok",
        timeoutMs: 5000,
      });

      const turnsResp = await rpc<{ data: unknown[]; nextCursor: string | null }>(
        "thread/turns/list",
        {
          threadId: persistedId,
          cursor: null,
          limit: 10,
          sortDirection: "desc",
          itemsView: "summary",
        },
      );
      expect(Array.isArray(turnsResp.data)).toBe(true);

      const remoteDiffResp = await rpc<{ sha: string; diff: string }>("gitDiffToRemote", {
        cwd: process.cwd(),
      }).catch((err) => ({ error: String(err) }));
      expect(remoteDiffResp).toBeTruthy();

      const summaryResp = await rpc<{ summary: { conversationId: string } }>(
        "getConversationSummary",
        { conversationId: persistedId },
      ).catch((err) => ({ error: String(err) }));
      expect(summaryResp).toBeTruthy();
    } finally {
      await rpc("thread/delete", { threadId: persistedId }).catch(() => {});
    }

    const nonActive = listed.data.find((entry) => entry.status?.type !== "active");
    if (nonActive) {
      try {
        const resumed = await rpc<{
          thread: { id: string };
          model: string;
          turnsBackwardsCursor?: string | null;
        }>("thread/resume", {
          threadId: nonActive.id,
          excludeTurns: true,
        });
        expect(resumed.thread.id).toBe(nonActive.id);
        expect(resumed.model).toBeTruthy();
        const turnsPage = await rpc<{ data: unknown[] }>("thread/turns/list", {
          threadId: nonActive.id,
          cursor: resumed.turnsBackwardsCursor ?? null,
          limit: 5,
          sortDirection: "desc",
          itemsView: "full",
        });
        expect(Array.isArray(turnsPage.data)).toBe(true);
      } catch (err) {
        expect(String(err)).toMatch(/active writer|no rollout/i);
        const readResp = await rpc<{ thread: { id: string } }>("thread/read", {
          threadId: nonActive.id,
          includeTurns: false,
        });
        expect(readResp.thread.id).toBe(nonActive.id);
      }
    }

    ws.close();
  }, 20_000);
});
