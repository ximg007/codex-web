// @vitest-environment node
import { describe, it, expect } from "vitest";
import { Readable } from "node:stream";
import { GatewayStore } from "../../server/store.mjs";
import { EvolutionDistiller } from "../../server/evolution-engine.mjs";
import { computeTelemetrySummary } from "../../server/telemetry-service.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import type { AgentEnginePort } from "../../server/types.d.mts";

describe("P13 Telemetry & Evolution A/B Replay", () => {
  it("computes cache hit rate, success rate, retry rate, approval decline rate, and friction hotspots", () => {
    const store = new GatewayStore(":memory:");
    try {
      const r1 = store.createRun({ threadId: "t1", turnId: "turn-1", status: "running" });
      store.updateRun(r1.runId, {
        status: "completed",
        endedAt: Date.now(),
        usage: {
          total: {
            inputTokens: 10000,
            cachedInputTokens: 7500,
            outputTokens: 1200,
            reasoningOutputTokens: 300,
          },
        },
      });
      const r2 = store.createRun({ threadId: "t1", turnId: "turn-2", status: "running" });
      store.updateRun(r2.runId, {
        status: "failed",
        endedAt: Date.now(),
        usage: {
          total: {
            inputTokens: 10000,
            cachedInputTokens: 2500,
            outputTokens: 800,
            reasoningOutputTokens: 100,
          },
        },
      });

      store.recordEpisode({
        runId: r1.runId,
        threadId: "t1",
        cwd: "/repo",
        intentSummary: "Fix unit tests",
        toolCount: 10,
        retryCount: 2,
        approvalCount: 2,
        compacted: true,
        diffFilesCount: 2,
        outcome: "success",
        frictionTags: ["tool_retry_loop", "context_compacted"],
      });
      store.recordEpisode({
        runId: r2.runId,
        threadId: "t1",
        cwd: "/repo",
        intentSummary: "Run deploy script",
        toolCount: 10,
        retryCount: 0,
        approvalCount: 1,
        compacted: false,
        diffFilesCount: 0,
        outcome: "failed",
        frictionTags: ["tool_retry_loop"],
      });

      store.recordPendingApproval({
        rawRequestId: "req-1",
        threadId: "t1",
        runId: r1.runId,
        method: "item/commandExecution/requestApproval",
        params: { command: "git status" },
      });
      store.resolveApprovalAtomic("req-1", { result: { decision: "accept" } }, "policy");

      store.recordPendingApproval({
        rawRequestId: "req-2",
        threadId: "t1",
        runId: r2.runId,
        method: "item/commandExecution/requestApproval",
        params: { command: "rm -rf /tmp/x" },
      });
      store.resolveApprovalAtomic("req-2", { result: { decision: "decline" } }, "client");

      const summary = computeTelemetrySummary(store);
      expect(summary.runs.total).toBe(2);
      expect(summary.runs.successRate).toBeCloseTo(0.5);
      expect(summary.tokens.totalInputTokens).toBe(20000);
      expect(summary.tokens.totalCachedInputTokens).toBe(10000);
      expect(summary.tokens.cacheHitRate).toBeCloseTo(0.5);
      expect(summary.episodes.total).toBe(2);
      expect(summary.episodes.retryRate).toBeCloseTo(0.1);
      expect(summary.episodes.compactionRate).toBeCloseTo(0.5);
      expect(summary.episodes.topFrictionTags[0]).toEqual({ tag: "tool_retry_loop", count: 2 });
      expect(summary.approvals.total).toBe(2);
      expect(summary.approvals.declinedCount).toBe(1);
      expect(summary.approvals.declineRate).toBeCloseTo(0.5);
    } finally {
      store.close();
    }
  });

  it("produces baseline vs treatment A/B comparison and flags overly broad allow policy rules", () => {
    const store = new GatewayStore(":memory:");
    try {
      for (let i = 1; i <= 3; i += 1) {
        const run = store.createRun({ threadId: "t-ab", turnId: `turn-${i}`, status: "completed" });
        store.recordEpisode({
          runId: run.runId,
          threadId: "t-ab",
          cwd: "/repo",
          intentSummary: `Check status ${i}`,
          toolCount: 4,
          retryCount: 1,
          approvalCount: 1,
          compacted: false,
          diffFilesCount: 1,
          outcome: "success",
          frictionTags: ["tool_retry_loop"],
        });
        store.recordPendingApproval({
          rawRequestId: `ap-${i}`,
          threadId: "t-ab",
          runId: run.runId,
          method: "item/commandExecution/requestApproval",
          params: { command: "git status" },
        });
        store.resolveApprovalAtomic(`ap-${i}`, { result: { decision: "accept" } }, "client");
      }

      const distiller = new EvolutionDistiller({ store });
      const safeCand = store.createEvolutionCandidate({
        kind: "policy",
        sourceEpisodeIds: ["e1", "e2"],
        targetPath: "policy://safe-git-status",
        diffOrContent: JSON.stringify({
          name: "Allow git status",
          method: "item/commandExecution/requestApproval",
          commandRegex: "^git\\s+status$",
          action: "allow",
        }),
      });
      const evaluatedSafe = distiller.evaluateCandidate(String(safeCand!.candidateId));
      const ab = (evaluatedSafe!.evalScore as Record<string, unknown>).abComparison as {
        baseline: { totalApprovals: number; frictionScore: number };
        treatment: { projectedApprovals: number; projectedFrictionScore: number };
        delta: { approvalsDelta: number; frictionReductionPct: number; riskFlags: string[] };
      };
      expect(ab.baseline.totalApprovals).toBe(3);
      expect(ab.treatment.projectedApprovals).toBe(0);
      expect(ab.delta.approvalsDelta).toBe(-3);
      expect(ab.delta.frictionReductionPct).toBeGreaterThan(0);
      expect(ab.delta.riskFlags).toEqual([]);

      const riskyCand = store.createEvolutionCandidate({
        kind: "policy",
        sourceEpisodeIds: ["e1", "e2"],
        targetPath: "policy://allow-everything",
        diffOrContent: JSON.stringify({
          name: "Allow anything",
          method: "*",
          commandRegex: ".*",
          action: "allow",
        }),
      });
      const evaluatedRisky = distiller.evaluateCandidate(String(riskyCand!.candidateId));
      const riskyScore = evaluatedRisky!.evalScore as {
        recommendation: string;
        abComparison: { delta: { riskFlags: string[] } };
      };
      expect(riskyScore.abComparison.delta.riskFlags).toContain("overly_broad_allow_rule");
      expect(riskyScore.recommendation).toBe("review");
    } finally {
      store.close();
    }
  });

  it("serves GET /api/gateway/telemetry through CodexGateway", async () => {
    const store = new GatewayStore(":memory:");
    const fakeEngine = {
      on: () => {},
      start: async () => {},
      stop: async () => {},
      getCapabilities: () => ({ available: true }),
      getRuntimeInfo: () => ({ mode: "test" }),
      isAlive: () => true,
      getState: () => "open",
      sendRaw: () => {},
      request: async () => ({}),
      respond: () => {},
    } as unknown as AgentEnginePort;
    const gateway = new CodexGateway({ engine: fakeEngine, store });
    try {
      const req = Readable.from([]) as unknown as import("node:http").IncomingMessage;
      req.method = "GET";
      req.url = "/api/gateway/telemetry";
      req.headers = {};
      let statusCode = 0;
      let body = "";
      const res = {
        writeHead(code: number) {
          statusCode = code;
        },
        end(chunk?: string) {
          body = chunk ? String(chunk) : "";
        },
      } as unknown as import("node:http").ServerResponse;
      await gateway.handleHttpRequest(req, res);
      expect(statusCode).toBe(200);
      const parsed = JSON.parse(body);
      expect(parsed.runs.total).toBe(0);
      expect(parsed.tokens.cacheHitRate).toBeNull();
    } finally {
      await gateway.stop();
    }
  });
});
