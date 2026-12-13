// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { GatewayStore } from "../../server/store.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import {
  EXPERIENTIAL_FREE_MODEL_ID,
  ModelQuotaGuard,
} from "../../server/model-quota-guard.mjs";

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
        clientMethods: ["turn/start", "turn/interrupt", "model/list", "config/read"],
        serverNotifications: ["turn/completed", "thread/tokenUsage/updated"],
        serverRequests: [],
        features: {},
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
    if (method === "turn/interrupt") return {};
    if (method === "config/read") {
      return { config: { model: EXPERIENTIAL_FREE_MODEL_ID } };
    }
    if (method === "model/list") {
      return { data: [{ id: "auto/gemini-4-neon", model: "auto/gemini-4-neon", isDefault: true }] };
    }
    return {};
  }
  notify() {}
  respondToServerRequest() {}
}

async function invokeGatewayHttp(
  gateway: CodexGateway,
  method: string,
  url: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const payload = body !== undefined ? JSON.stringify(body) : "";
  const req = Readable.from(payload ? [Buffer.from(payload, "utf8")] : []) as unknown as import("node:http").IncomingMessage;
  req.method = method;
  req.url = url;
  req.headers = { host: "127.0.0.1:5180" };

  let statusCode = 200;
  let rawBody = "";
  const res = {
    writeHead(code: number) {
      statusCode = code;
    },
    end(chunk?: string | Buffer) {
      if (chunk) rawBody += chunk.toString();
    },
  } as unknown as import("node:http").ServerResponse;

  await gateway.handleHttpRequest(req, res);
  return { status: statusCode, json: rawBody ? JSON.parse(rawBody) : null };
}

describe("ModelQuotaGuard & CodexGateway free-tier enforcement", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aggregates rolling 1h and 24h input+cache_read and output tokens from usage.jsonl", () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-quota-"));
    tempDirs.push(dir);
    const usagePath = join(dir, "usage.jsonl");
    const now = Date.parse("2026-12-12T15:00:00Z");

    const lines = [
      // 30 minutes ago (counts in both hourly and daily)
      JSON.stringify({
        t: new Date(now - 30 * 60 * 1000).toISOString(),
        provider: "experiential",
        model: "gpt-6.3-astra:free",
        req: EXPERIENTIAL_FREE_MODEL_ID,
        in: 100_000,
        cache_read: 50_000,
        out: 20_000,
      }),
      // 3 hours ago (counts in daily only)
      JSON.stringify({
        t: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
        provider: "experiential",
        model: "gpt-6.3-astra:free",
        req: EXPERIENTIAL_FREE_MODEL_ID,
        in: 300_000,
        cache_read: 0,
        out: 40_000,
      }),
      // 26 hours ago (expired)
      JSON.stringify({
        t: new Date(now - 26 * 60 * 60 * 1000).toISOString(),
        provider: "experiential",
        model: "gpt-6.3-astra:free",
        req: EXPERIENTIAL_FREE_MODEL_ID,
        in: 999_999,
        out: 999_999,
      }),
      // Unrelated model (ignored)
      JSON.stringify({
        t: new Date(now - 10 * 60 * 1000).toISOString(),
        provider: "vertex-ai",
        model: "gemini-4-neon",
        req: "vertex-ai/gemini-4-neon",
        in: 800_000,
        out: 100_000,
      }),
    ];
    writeFileSync(usagePath, `${lines.join("\n")}\n`, "utf8");

    const guard = new ModelQuotaGuard({ usageLogPath: usagePath, nowFn: () => now });
    const status = guard.getQuotaStatus(EXPERIENTIAL_FREE_MODEL_ID);

    expect(status.matched).toBe(true);
    expect(status.blocked).toBe(false);
    expect(status.usage?.hourly).toEqual({
      inputTokens: 150_000,
      outputTokens: 20_000,
      calls: 1,
    });
    expect(status.usage?.daily).toEqual({
      inputTokens: 450_000,
      outputTokens: 60_000,
      calls: 2,
    });
  });

  it("does not charge another experiential :free model against the Astra rule", () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-quota-other-"));
    tempDirs.push(dir);
    const usagePath = join(dir, "usage.jsonl");
    const now = Date.parse("2026-12-12T15:00:00Z");
    writeFileSync(
      usagePath,
      [
        JSON.stringify({
          t: new Date(now - 10 * 60 * 1000).toISOString(),
          provider: "experiential",
          model: "gpt-6.3-astra:free",
          req: EXPERIENTIAL_FREE_MODEL_ID,
          in: 1_000,
          out: 100,
        }),
        JSON.stringify({
          t: new Date(now - 10 * 60 * 1000).toISOString(),
          provider: "experiential",
          model: "other-model:free",
          req: "experiential/other-model:free",
          in: 900_000,
          out: 200_000,
        }),
      ].join("\n") + "\n",
      "utf8",
    );

    const guard = new ModelQuotaGuard({ usageLogPath: usagePath, nowFn: () => now });
    const status = guard.getQuotaStatus(EXPERIENTIAL_FREE_MODEL_ID);
    expect(status.blocked).toBe(false);
    expect(status.usage?.hourly.inputTokens).toBe(1_000);
    expect(status.usage?.hourly.outputTokens).toBe(100);
  });

  it("treats protocol cached and reasoning tokens as subsets, not extra usage", () => {
    const guard = new ModelQuotaGuard({
      usageLogPath: join(tmpdir(), "missing-codex-usage.jsonl"),
      nowFn: () => Date.parse("2026-12-12T15:00:00Z"),
    });
    const status = guard.checkMidTurn(EXPERIENTIAL_FREE_MODEL_ID, {
      tokenUsage: {
        last: {
          inputTokens: 400_000,
          cachedInputTokens: 100_000,
          outputTokens: 60_000,
          reasoningOutputTokens: 20_000,
          totalTokens: 460_000,
        },
      },
    });
    expect(status.allowed).toBe(true);
    expect(status.status.usage?.hourly).toMatchObject({
      inputTokens: 400_000,
      outputTokens: 60_000,
    });
  });

  it("blocks before turn/start when hourly or daily free cap is reached and injects catalog model", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-gw-quota-"));
    tempDirs.push(dir);
    const usagePath = join(dir, "usage.jsonl");
    const now = Date.now();

    writeFileSync(
      usagePath,
      `${JSON.stringify({
        t: new Date(now - 5 * 60 * 1000).toISOString(),
        provider: "experiential",
        model: "gpt-6.3-astra:free",
        req: EXPERIENTIAL_FREE_MODEL_ID,
        in: 460_000,
        cache_read: 0,
        out: 10_000,
      })}\n`,
      "utf8",
    );

    const store = new GatewayStore(join(dir, "gateway.sqlite"));
    const engine = new MockEngine();
    const gateway = new CodexGateway({
      engine: engine as unknown as import("../../server/types.d.mts").AgentEnginePort,
      store,
      usageLogPath: usagePath,
    });

    try {
      await gateway.executeTrackedClientRequest("config/read", {});
      const modelsRes = (await gateway.executeTrackedClientRequest("model/list", {})) as {
        data: Array<{ id: string; model: string; isDefault: boolean }>;
      };
      expect(modelsRes.data.map((entry) => entry.model)).not.toContain(EXPERIENTIAL_FREE_MODEL_ID);
      expect(modelsRes.data[0]?.model).toBe("auto/gemini-4-neon");

      await expect(
        gateway.executeTrackedClientRequest("turn/start", {
          threadId: "thread-free-1",
          model: EXPERIENTIAL_FREE_MODEL_ID,
        }),
      ).rejects.toThrow(/免费额度硬保护/);

      // Upstream turn/start must never have been called
      expect(engine.requests.some((req) => req.method === "turn/start")).toBe(false);

      // HTTP inspection & rule update endpoints work
      const getRes = await invokeGatewayHttp(gateway, "GET", "/api/gateway/model-quotas");
      expect(getRes.status).toBe(200);
      const quotas = (getRes.json as { quotas: Array<{ modelId: string; blocked: boolean }> }).quotas;
      expect(quotas[0]?.modelId).toBe(EXPERIENTIAL_FREE_MODEL_ID);
      expect(quotas[0]?.blocked).toBe(true);

      const putRes = await invokeGatewayHttp(gateway, "PUT", "/api/gateway/model-quotas", {
        modelId: EXPERIENTIAL_FREE_MODEL_ID,
        hourlyInputTokens: 480_000,
      });
      expect(putRes.status).toBe(200);
      expect((putRes.json as { quota: { blocked: boolean } }).quota.blocked).toBe(false);
    } finally {
      await gateway.stop();
    }
  });

  it("interrupts active turn mid-flight when tokenUsage crosses the hourly output free cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-mid-quota-"));
    tempDirs.push(dir);
    const usagePath = join(dir, "usage.jsonl");
    const now = Date.now();

    writeFileSync(
      usagePath,
      `${JSON.stringify({
        t: new Date(now - 2 * 60 * 1000).toISOString(),
        provider: "experiential",
        model: "gpt-6.3-astra:free",
        req: EXPERIENTIAL_FREE_MODEL_ID,
        in: 10_000,
        out: 60_000,
      })}\n`,
      "utf8",
    );

    const store = new GatewayStore(join(dir, "gateway.sqlite"));
    const engine = new MockEngine();
    const gateway = new CodexGateway({
      engine: engine as unknown as import("../../server/types.d.mts").AgentEnginePort,
      store,
      usageLogPath: usagePath,
    });
    await gateway.start();

    try {
      await gateway.executeTrackedClientRequest("turn/start", {
        threadId: "thread-mid-1",
        model: EXPERIENTIAL_FREE_MODEL_ID,
      });
      engine.emitNotification("thread/tokenUsage/updated", {
        threadId: "thread-mid-1",
        tokenUsage: {
          last: {
            inputTokens: 5_000,
            outputTokens: 8_000,
          },
        },
      });

      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(engine.requests.some((req) => req.method === "turn/interrupt")).toBe(true);
      const runs = store.listRuns({ threadId: "thread-mid-1" });
      expect(runs[0]?.status).toBe("budget_exceeded");
      expect(runs[0]?.exitReason).toBe("model_free_quota_exceeded");
    } finally {
      await gateway.stop();
    }
  });

  it("marks a drained queue item failed when the free quota rejects it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-queue-quota-"));
    tempDirs.push(dir);
    const usagePath = join(dir, "usage.jsonl");
    const now = Date.now();
    writeFileSync(
      usagePath,
      `${JSON.stringify({
        t: new Date(now - 5 * 60 * 1000).toISOString(),
        provider: "experiential",
        model: "gpt-6.3-astra:free",
        req: EXPERIENTIAL_FREE_MODEL_ID,
        in: 460_000,
        cache_read: 0,
        out: 10_000,
      })}\n`,
      "utf8",
    );

    const store = new GatewayStore(join(dir, "gateway.sqlite"));
    const engine = new MockEngine();
    const gateway = new CodexGateway({
      engine: engine as unknown as import("../../server/types.d.mts").AgentEnginePort,
      store,
      usageLogPath: usagePath,
    });
    await gateway.start();

    try {
      await gateway.enqueueSubmission({
        threadId: "thread-queue-quota",
        idempotencyKey: "quota-block-1",
        payload: { model: EXPERIENTIAL_FREE_MODEL_ID, input: [] },
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const items = store.listQueuedSubmissions({
        threadId: "thread-queue-quota",
        includeDone: true,
      });
      expect(items).toHaveLength(1);
      expect(items[0]?.status).toBe("failed");
      expect(items[0]?.errorMessage ?? "").toMatch(/免费额度硬保护/);
      expect(engine.requests.some((req) => req.method === "turn/start")).toBe(false);
    } finally {
      await gateway.stop();
    }
  });
});
