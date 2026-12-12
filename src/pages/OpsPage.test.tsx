import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import OpsPage from "./OpsPage";

describe("OpsPage (/ops)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mockJsonResponse(data: unknown, status = 200) {
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(JSON.stringify(data)),
      json: () => Promise.resolve(data),
    });
  }

  it("renders telemetry KPIs, switches to guardrails to run policy dry-run & save budget, and views events", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method || "GET";
      if (url === "/api/gateway/status") {
        return mockJsonResponse({
          status: "ok",
          appServerAlive: true,
          upstreamState: "ready",
          runtime: { mode: "managed-daemon", cliVersion: "0.177.3", appServerVersion: "0.177.3", versionSkew: false },
          connectedClients: { ws: 2, gw: 0 },
          store: { journalMode: "wal", latestSeq: 24500, eventCount: 10200 },
        });
      }
      if (url === "/api/gateway/telemetry") {
        return mockJsonResponse({
          generatedAt: Date.now(),
          runs: { total: 68, completed: 65, failed: 0, interrupted: 0, successRate: 1 },
          tokens: {
            totalInputTokens: 659000000,
            totalCachedInputTokens: 616000000,
            totalOutputTokens: 5000000,
            totalReasoningTokens: 1450000,
            cacheHitRate: 0.9347,
          },
          episodes: {
            total: 65,
            totalToolCalls: 1020,
            totalRetries: 85,
            compactedEpisodes: 0,
            retryRate: 0.0833,
            compactionRate: 0,
            topFrictionTags: [{ tag: "tool_retry_loop", count: 19 }],
          },
          approvals: { total: 0, declinedCount: 0, policyResolvedCount: 0, declineRate: null },
          evolution: { draft: 0, verified: 0, applied: 0, rejected: 0 },
        });
      }
      if (url === "/api/gateway/policy" && method === "GET") {
        return mockJsonResponse({ rules: [] });
      }
      if (url === "/api/gateway/config-intent" && method === "POST") {
        return mockJsonResponse({
          source: "rules",
          summary: "已解析为「自动放行」策略",
          config: {
            name: "允许测试命令",
            scope: "all",
            method: "item/commandExecution/requestApproval",
            commandRegex: "^npm\\s+test",
            cwdPrefix: "/Users/adisonlau/codex-web",
            action: "allow",
            priority: 30,
          },
        });
      }
      if (url === "/api/gateway/policy" && method === "POST") {
        return mockJsonResponse({ rule: { ruleId: "r-new", name: "允许测试命令", scope: "all", method: "item/commandExecution/requestApproval", action: "allow", priority: 30, enabled: true } }, 201);
      }
      if (url === "/api/gateway/budget" && method === "GET") {
        return mockJsonResponse({
          budget: { enabled: false, maxTotalTokens: null, maxTurns: null, maxWallClockMs: null },
        });
      }
      if (url === "/api/gateway/budget" && method === "PUT") {
        return mockJsonResponse({
          budget: { enabled: true, maxTotalTokens: 300000, maxTurns: 20, maxWallClockMs: 300000 },
        });
      }
      if (url === "/api/gateway/policy/dry-run" && method === "POST") {
        return mockJsonResponse({
          input: { method: "item/commandExecution/requestApproval", command: "rm -rf /tmp/demo", cwd: "", isHeadless: true, sandboxProfile: "read-only" },
          decision: {
            action: "deny",
            ruleId: "builtin:deny-destructive-shell-headless",
            ruleName: "Deny destructive shell",
            reason: "Blocked destructive command in autonomous run",
          },
        });
      }
      if (url.startsWith("/api/gateway/events")) {
        return mockJsonResponse({
          latestSeq: 24500,
          events: [
            { seq: 24500, threadId: "t-1", runId: "r-1", source: "gateway", kind: "gateway/episodeRecorded", payload: {}, createdAt: Date.now() },
          ],
        });
      }
      if (url === "/api/gateway/capabilities") {
        return mockJsonResponse({
          clientMethods: ["turn/start", "thread/list"],
          serverNotifications: ["turn/completed"],
          serverRequests: [],
          degradations: [
            { feature: "turnSteer", preferredMethod: "turn/steer", available: true, fallbackBehavior: "queue" },
          ],
        });
      }
      return mockJsonResponse({});
    });

    render(<OpsPage />);

    await waitFor(() => {
      expect(screen.getByText("93.5%")).toBeInTheDocument();
      expect(screen.getByText("tool_retry_loop")).toBeInTheDocument();
    });

    // Switch to Guardrails tab
    fireEvent.click(screen.getByRole("button", { name: "策略与预算" }));
    await waitFor(() => {
      expect(screen.getByText("费用与时长安全护栏（超限自动刹车）")).toBeInTheDocument();
    });

    // 3-step NL policy wizard: type natural language -> AI parse -> step 2 -> step 3 -> submit
    fireEvent.change(screen.getByPlaceholderText(/一句话描述规则/), {
      target: { value: "在 /Users/adisonlau/codex-web 允许自动运行 npm test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "AI 智能解析并下一步" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "下一步：核对生效" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "下一步：核对生效" }));
    fireEvent.click(screen.getByRole("button", { name: "确认并启用规则" }));
    await waitFor(() => {
      expect(screen.getByText("安全规则已启用并立即生效。")).toBeInTheDocument();
    });

    // One-click scenario dry-run
    fireEvent.click(screen.getByText("高危删库命令"));
    await waitFor(() => {
      expect(screen.getByText("builtin:deny-destructive-shell-headless")).toBeInTheDocument();
    });

    // Save budget
    fireEvent.click(screen.getByRole("button", { name: "保存预算" }));
    await waitFor(() => {
      expect(screen.getByText("费用与时长安全护栏已保存并生效。")).toBeInTheDocument();
    });

    // Switch to Diagnostics tab
    fireEvent.click(screen.getByRole("button", { name: "事件与诊断" }));
    await waitFor(() => {
      expect(screen.getByText("gateway/episodeRecorded")).toBeInTheDocument();
      expect(screen.getByText("原生可用")).toBeInTheDocument();
    });
  });
});
