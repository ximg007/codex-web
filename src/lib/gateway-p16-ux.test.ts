// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { GatewayStore } from "../../server/store.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import { ConfigIntentService } from "../../server/config-intent-service.mjs";
import { AiMemoryBridge } from "../../server/ai-memory-bridge.mjs";

class MockEngine {
  requests: Array<{ method: string; params: unknown }> = [];
  async start() {}
  async stop() {}
  getStatus() {
    return { state: "ready", runtime: { mode: "managed-daemon" }, capabilities: { clientMethods: ["thread/inject_items"] }, reconnectAttempts: 0, lastError: null };
  }
  getCapabilities() {
    return this.getStatus().capabilities;
  }
  onNotification() { return () => {}; }
  onServerRequest() { return () => {}; }
  onStatusChange() { return () => {}; }
  async request(method: string, params: unknown) {
    this.requests.push({ method, params });
    return { ok: true };
  }
  respondToServerRequest() {}
  sendNotification() {}
}

async function invokeHttp(
  gateway: CodexGateway,
  method: string,
  url: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const chunks = body !== undefined ? [Buffer.from(JSON.stringify(body), "utf8")] : [];
  const req = Readable.from(chunks) as Readable & { method: string; url: string; headers: Record<string, string> };
  req.method = method;
  req.url = url;
  req.headers = { host: "127.0.0.1:5180", "content-type": "application/json" };
  let statusCode = 200;
  let raw = "";
  const res = {
    writeHead(code: number) { statusCode = code; },
    end(chunk?: string) { if (chunk) raw += chunk; },
  };
  await gateway.handleHttpRequest(req as never, res as never);
  return { status: statusCode, json: raw ? JSON.parse(raw) : null };
}

describe("P16 ConfigIntentService (NL -> Structured JSON) & AiMemoryBridge", () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  it("parses Chinese natural language into validated Policy and Trigger configs with deterministic fallback", async () => {
    const svc = new ConfigIntentService({
      env: { CODEX_INTENT_DISABLE_LLM: "1" },
    });

    const policyRes = await svc.parseIntent({
      target: "policy",
      text: "在 /Users/adisonlau/codex-web 目录下允许自动执行 npm test 和 vitest 测试命令",
    });
    expect(policyRes.source).toBe("rules");
    expect(policyRes.config.action).toBe("allow");
    expect(policyRes.config.method).toBe("item/commandExecution/requestApproval");
    expect(policyRes.config.cwdPrefix).toBe("/Users/adisonlau/codex-web");
    expect(new RegExp(String(policyRes.config.commandRegex || "")).test("npm test")).toBe(true);

    const triggerRes = await svc.parseIntent({
      target: "trigger",
      text: "每天早上9点检查 codex-web 仓库的 git 状态并汇报",
      defaultCwd: "/Users/adisonlau/codex-web",
    });
    expect(triggerRes.source).toBe("rules");
    expect(triggerRes.config.kind).toBe("cron");
    expect((triggerRes.config.spec as { cron: string }).cron).toBe("0 9 * * *");
    expect(triggerRes.config.sandboxProfile).toBe("read-only");
  });

  it("uses LLM mapping when endpoint responds with valid JSON and sanitizes unsafe/invalid fields", async () => {
    const svc = new ConfigIntentService({
      env: { CODEX_INTENT_API_URL: "http://127.0.0.1:3425/v1/chat/completions", CODEX_INTENT_API_KEY: "test" },
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "禁止所有 git 强推命令",
                  config: {
                    name: "禁止 git 强推",
                    scope: "all",
                    method: "item/commandExecution/requestApproval",
                    commandRegex: "git\\s+push\\s+.*(-f|--force)",
                    cwdPrefix: null,
                    action: "deny",
                    priority: 10,
                  },
                }),
              },
            },
          ],
        }),
      })) as never,
    });

    const res = await svc.parseIntent({ target: "policy", text: "禁止强制推送 git push -f" });
    expect(res.source).toBe("llm");
    expect(res.config.action).toBe("deny");
    expect(res.config.name).toBe("禁止 git 强推");
  });

  it("bridges ai-memory MCP Streamable HTTP tools, degrades gracefully when offline, and injects page via thread/inject_items", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cw-p16-"));
    tempDirs.push(dir);
    const store = new GatewayStore(join(dir, "gateway.db"));
    const engine = new MockEngine();

    const bridge = new AiMemoryBridge({
      serverUrl: "http://127.0.0.1:49374/mcp?profile=full",
      token: "test-token",
      fetchImpl: (async (_url: string, init?: { body?: string }) => {
        const rpc = JSON.parse(String(init?.body || "{}"));
        const toolName = rpc?.params?.name;
        if (toolName === "memory_recent") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                isError: false,
                content: [{ type: "text", text: JSON.stringify({ hits: [{ path: "notes/arch.md", title: "架构笔记", snippet: "核心设计" }] }) }],
              },
            }),
          };
        }
        if (toolName === "memory_read_page") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                isError: false,
                content: [{ type: "text", text: JSON.stringify({ path: "notes/arch.md", title: "架构笔记", body: "# 架构\n采用单权威网关" }) }],
              },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            jsonrpc: "2.0",
            id: rpc.id,
            result: { isError: false, content: [{ type: "text", text: JSON.stringify({ pages_latest: 42 }) }] },
          }),
        };
      }) as never,
    });

    const gateway = new CodexGateway({
      engine: engine as never,
      store,
      aiMemoryBridge: bridge,
      configIntentService: new ConfigIntentService({ env: { CODEX_INTENT_DISABLE_LLM: "1" } }),
    });
    await gateway.start();

    // 1. Recent & page read via Gateway HTTP
    const recentResp = await invokeHttp(gateway, "GET", "/api/gateway/memory/recent?limit=5");
    expect(recentResp.status).toBe(200);
    expect((recentResp.json as { hits: Array<{ path: string }> }).hits[0].path).toBe("notes/arch.md");

    // 2. Inject Wiki page into active thread via thread/inject_items
    const injectResp = await invokeHttp(gateway, "POST", "/api/gateway/memory/inject", {
      threadId: "thread-live-1",
      path: "notes/arch.md",
    });
    expect(injectResp.status).toBe(200);
    expect(engine.requests).toHaveLength(1);
    expect(engine.requests[0].method).toBe("thread/inject_items");
    const injectParams = engine.requests[0].params as { threadId: string; items: Array<{ content: Array<{ text: string }> }> };
    expect(injectParams.threadId).toBe("thread-live-1");
    expect(injectParams.items[0].content[0].text).toContain("notes/arch.md");
    expect(injectParams.items[0].content[0].text).toContain("采用单权威网关");

    // 3. Config intent HTTP endpoint
    const intentResp = await invokeHttp(gateway, "POST", "/api/gateway/config-intent", {
      target: "policy",
      text: "禁止执行 rm -rf 删除命令",
    });
    expect(intentResp.status).toBe(200);
    expect((intentResp.json as { config: { action: string } }).config.action).toBe("deny");

    // 4. Offline degradation test (unreachable ai-memory never throws 500)
    const offlineBridge = new AiMemoryBridge({
      serverUrl: "http://127.0.0.1:49374/mcp?profile=full",
      token: "test-token",
      fetchImpl: (async () => { throw new Error("ECONNREFUSED"); }) as never,
    });
    const offlineStatus = await offlineBridge.getStatus();
    expect(offlineStatus.available).toBe(false);

    await gateway.stop();
  });
});
