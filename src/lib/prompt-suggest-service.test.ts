import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayStore } from "../../server/store.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import {
  PromptSuggestService,
  containsSensitiveSecret,
  isEligiblePromptCandidate,
  sanitizeAiCompletionSuffix,
} from "../../server/prompt-suggest-service.mjs";

const tempDirs: string[] = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "codex-web-prompt-suggest-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("prompt-suggest-service", () => {
  it("blocks prompts containing API keys, bearer tokens, passwords, or private keys", () => {
    expect(containsSensitiveSecret("为测试配置 API key 为 sk-dummytesttoken000000000000000000")).toBe(true);
    expect(containsSensitiveSecret("tvly-dev-dummytesttoken000000000000000000")).toBe(true);
    expect(containsSensitiveSecret("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef")).toBe(true);
    expect(containsSensitiveSecret("password=mySuperSecret123")).toBe(true);
    expect(containsSensitiveSecret("-----BEGIN OPENSSH PRIVATE KEY-----")).toBe(true);
    expect(containsSensitiveSecret("请帮我排查 ChatComposer 的 Tab 补全测试失败原因")).toBe(false);
  });

  it("rejects slash commands, shell escapes, synthetic run summaries, and oversized dumps", () => {
    expect(isEligiblePromptCandidate("/model deepseek-v4pro")).toBe(false);
    expect(isEligiblePromptCandidate("!git status")).toBe(false);
    expect(isEligiblePromptCandidate("Run 87790e1e on thread 01a2688b")).toBe(false);
    expect(isEligiblePromptCandidate("ok")).toBe(false);
    expect(isEligiblePromptCandidate("x".repeat(400))).toBe(false);
    expect(isEligiblePromptCandidate("运行完整类型检查与单元测试并汇报结果")).toBe(true);
  });

  it("aggregates history.jsonl and SQLite episodes with secret scrubbing, deduplication, and cwd frecency boost", () => {
    const dir = makeTempDir();
    const dbPath = join(dir, "gateway.db");
    const historyPath = join(dir, "history.jsonl");
    const nowSec = Math.floor(Date.now() / 1000);

    writeFileSync(
      historyPath,
      [
        JSON.stringify({ session_id: "s1", ts: nowSec - 600, text: "帮我检查并修复所有单元测试" }),
        JSON.stringify({ session_id: "s2", ts: nowSec - 100, text: "帮我检查并修复所有单元测试" }),
        JSON.stringify({
          session_id: "s3",
          ts: nowSec - 50,
          text: "配置 APIkey 为 sk-secretkey1234567890abcdef",
        }),
        JSON.stringify({ session_id: "s4", ts: nowSec - 40, text: "/compact" }),
        JSON.stringify({ session_id: "s5", ts: nowSec - 30, text: "帮我审查未提交的 Git 变更" }),
        "not-valid-json",
      ].join("\n"),
      "utf8",
    );

    const store = new GatewayStore(dbPath);
    try {
      store.recordEpisode({
        episodeId: "ep-1",
        runId: "r-1",
        threadId: "t-1",
        cwd: "/Users/adisonlau/codex-web",
        intentSummary: "帮我优化输入栏 Tab 自动补全并验证",
        outcome: "success",
        createdAt: Date.now() - 2000,
      });
      store.recordEpisode({
        episodeId: "ep-2",
        runId: "r-2",
        threadId: "t-2",
        cwd: "/Users/adisonlau/other-repo",
        intentSummary: "帮我部署另一套服务",
        outcome: "success",
        createdAt: Date.now() - 1000,
      });
      store.recordEpisode({
        episodeId: "ep-3",
        runId: "r-3",
        threadId: "t-3",
        cwd: "/Users/adisonlau/codex-web",
        intentSummary: "Run deadbeef on thread 01a2688b",
        outcome: "success",
        createdAt: Date.now(),
      });

      const service = new PromptSuggestService({ store, historyPath });
      const result = service.getSuggestions({
        cwd: "/Users/adisonlau/codex-web",
        limit: 20,
      });

      expect(result.entries.some((entry) => entry.text.includes("sk-secretkey"))).toBe(false);
      expect(result.entries.some((entry) => entry.text.startsWith("/"))).toBe(false);
      expect(result.entries.some((entry) => entry.text.startsWith("Run deadbeef"))).toBe(false);

      // Same-cwd episode should rank ahead of other-repo episode
      const sameCwdIdx = result.entries.findIndex(
        (entry) => entry.text === "帮我优化输入栏 Tab 自动补全并验证",
      );
      const otherCwdIdx = result.entries.findIndex((entry) => entry.text === "帮我部署另一套服务");
      expect(sameCwdIdx).toBeGreaterThanOrEqual(0);
      expect(otherCwdIdx).toBeGreaterThan(sameCwdIdx);

      // Deduplicated history prompt preserves count === 2
      const repeated = result.entries.find((entry) => entry.text === "帮我检查并修复所有单元测试");
      expect(repeated).toBeDefined();
      expect(repeated?.count).toBe(2);

      // Prefix filtering works directly on the service
      const filtered = service.getSuggestions({
        cwd: "/Users/adisonlau/codex-web",
        prefix: "帮我优化",
        limit: 5,
      });
      expect(filtered.entries[0]?.text).toBe("帮我优化输入栏 Tab 自动补全并验证");
      expect(filtered.entries[0]?.suffix).toBe("输入栏 Tab 自动补全并验证");
    } finally {
      store.close();
    }
  });

  it("serves GET /api/gateway/prompt-suggestions via CodexGateway HTTP router", async () => {
    const dir = makeTempDir();
    const dbPath = join(dir, "gateway.db");
    const historyPath = join(dir, "history.jsonl");
    writeFileSync(
      historyPath,
      JSON.stringify({ session_id: "s1", ts: Math.floor(Date.now() / 1000), text: "请审查所有修改并跑测试" }) + "\n",
      "utf8",
    );
    const store = new GatewayStore(dbPath);
    const promptSuggestService = new PromptSuggestService({ store, historyPath });
    const fakeEngine = {
      onNotification: () => () => {},
      onServerRequest: () => () => {},
      onStatusChange: () => () => {},
      start: async () => {},
      stop: async () => {},
      getCapabilities: () => null,
      getRuntimeInfo: () => ({ mode: "test" }),
      getStatus: () => "ready",
      isAlive: () => true,
      request: async () => ({}),
      notify: () => {},
      respondToServerRequest: () => {},
    };
    const gateway = new CodexGateway({
      engine: fakeEngine as never,
      store,
      promptSuggestService,
    });

    let statusCode = 0;
    let rawBody = "";
    const res = {
      writeHead(code: number) {
        statusCode = code;
      },
      end(body?: string) {
        rawBody = body || "";
      },
    };

    try {
      const handled = await gateway.handleHttpRequest(
        {
          method: "GET",
          url: "/api/gateway/prompt-suggestions?prefix=%E8%AF%B7%E5%AE%A1%E6%9F%A5&limit=5",
          headers: { host: "127.0.0.1:5180" },
        } as never,
        res as never,
      );
      expect(handled).toBe(true);
      expect(statusCode).toBe(200);
      const payload = JSON.parse(rawBody);
      expect(payload.entries[0]?.text).toBe("请审查所有修改并跑测试");
      expect(payload.entries[0]?.suffix).toBe("所有修改并跑测试");
    } finally {
      store.close();
    }
  });

  it("sanitizes AI completion output by stripping echoed prefix, overlap, quotes, and secrets", () => {
    expect(
      sanitizeAiCompletionSuffix("请帮我分析一下", "“请帮我分析一下这个项目的核心架构”"),
    ).toBe("这个项目的核心架构");
    expect(
      sanitizeAiCompletionSuffix("帮我优化一下", "一下输入栏的渲染性能\n第二行说明"),
    ).toBe("输入栏的渲染性能");
    expect(
      sanitizeAiCompletionSuffix("设置密钥", "为 sk-secretkey1234567890abcdef"),
    ).toBe("");
  });

  it("completes novel prompts via configured OpenAI-compatible endpoint with LRU cache and secret guard", async () => {
    let calls = 0;
    const mockFetch = async () => {
      calls += 1;
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: "单元测试与边界条件覆盖。" } }],
        }),
      } as Response;
    };
    const service = new PromptSuggestService({
      env: {
        CODEX_AUTOCOMPLETE_API_URL: "http://127.0.0.1:3425/v1/chat/completions",
        CODEX_AUTOCOMPLETE_API_KEY: "test-key",
        CODEX_AUTOCOMPLETE_MODEL: "auto/gemini-4-carbon",
      },
      fetchImpl: mockFetch,
    });

    const first = await service.completePrompt({
      prefix: "给这个模块补充",
      cwd: "/Users/adisonlau/codex-web",
      contextSummary: "刚刚改完 ChatComposer",
    });
    expect(first.suffix).toBe("单元测试与边界条件覆盖。");
    expect(first.cached).toBe(false);
    expect(calls).toBe(1);

    const second = await service.completePrompt({
      prefix: "给这个模块补充",
      cwd: "/Users/adisonlau/codex-web",
      contextSummary: "刚刚改完 ChatComposer",
    });
    expect(second.suffix).toBe("单元测试与边界条件覆盖。");
    expect(second.cached).toBe(true);
    expect(calls).toBe(1);

    // Sensitive prefixes never call the AI endpoint
    const blocked = await service.completePrompt({
      prefix: "api_key=sk-1234567890abcdef",
    });
    expect(blocked.suffix).toBe("");
    expect(calls).toBe(1);
  });
});
