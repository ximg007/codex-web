// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayStore } from "../../server/store.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import { buildCapabilityManifest } from "../../server/contract-spec.mjs";
import type { AgentEnginePort, EngineStatusSnapshot } from "../../server/types.d.mts";

class MockP8Engine implements AgentEnginePort {
  responses: Array<{ requestId: string | number; result: unknown; error: unknown }> = [];
  private notifHandlers = new Set<(m: string, p: unknown) => void>();
  private reqHandlers = new Set<(id: string | number, m: string, p: unknown) => void>();
  private statusHandlers = new Set<(s: EngineStatusSnapshot) => void>();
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
  async request() {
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

async function startP8Harness() {
  const dir = mkdtempSync(join(tmpdir(), "codex-gw-p8-test-"));
  const skillsRoot = join(dir, "skills");
  const memoryNotesRoot = join(dir, "memory-notes");
  const store = new GatewayStore(join(dir, "gateway.db"));
  const engine = new MockP8Engine();
  const gateway = new CodexGateway({
    engine,
    store,
    skillsRoot,
    memoryNotesRoot,
    triggerTickIntervalMs: 60_000,
  });
  await gateway.start();

  const httpServer = createServer(async (req, res) => {
    const handled = await gateway.handleHttpRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end();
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

  return { gateway, engine, store, port, dir, skillsRoot, memoryNotesRoot };
}

describe("P8 Closed-Loop Evolution Engine (Episode Extraction + Gated Distillation + Offline Replay)", () => {
  it("automatically extracts an evidence-bounded Episode when a run completes", async () => {
    const { engine, store } = await startP8Harness();

    engine.emitNotification("turn/started", { threadId: "t-ep", turn: { id: "u1" }, cwd: "/repo/app" });
    engine.emitNotification("item/started", {
      threadId: "t-ep",
      item: { type: "userMessage", content: [{ type: "text", text: "Fix flaky vitest suite" }] },
    });
    engine.emitNotification("item/completed", {
      threadId: "t-ep",
      item: { type: "commandExecution", command: "npm test", exitCode: 1, status: "failed" },
    });
    engine.emitNotification("item/completed", {
      threadId: "t-ep",
      item: { type: "commandExecution", command: "npm test", exitCode: 1, status: "failed" },
    });
    engine.emitNotification("item/completed", {
      threadId: "t-ep",
      item: {
        type: "fileChange",
        changes: [{ path: "a.ts" }, { path: "b.ts" }, { path: "c.ts" }],
      },
    });
    engine.emitNotification("thread/compacted", { threadId: "t-ep" });
    engine.emitNotification("turn/completed", { threadId: "t-ep", turn: { id: "u1" }, status: "completed" });

    const found = store.searchEpisodes({ query: "vitest" });
    expect(found).toHaveLength(1);
    const ep = found[0] as Record<string, any>;
    expect(ep.intentSummary).toContain("Fix flaky vitest suite");
    expect(ep.toolCount).toBe(3);
    expect(ep.retryCount).toBe(2);
    expect(ep.compacted).toBe(true);
    expect(ep.diffFilesCount).toBe(3);
    expect(ep.outcome).toBe("success");
    expect(ep.frictionTags).toContain("tool_retry_loop");
    expect(ep.frictionTags).toContain("context_compaction");
    expect(ep.frictionTags).toContain("multi_file_workflow");
  });

  it("distills gated candidates across 20+ episodes with zero unapproved writes, passes offline eval, and applies safely on explicit approval", async () => {
    const { gateway, engine, store, port, skillsRoot, memoryNotesRoot } = await startP8Harness();

    // Seed 22 realistic episodes with recurring `npm test` approvals, retries, and compactions
    for (let i = 0; i < 22; i += 1) {
      const threadId = `t-${i}`;
      engine.emitNotification("turn/started", { threadId, turn: { id: `u-${i}` }, cwd: "/Users/adisonlau/codex-web" });
      if (i < 8) {
        engine.emitServerRequest(500 + i, "item/commandExecution/requestApproval", {
          threadId,
          command: "npm test",
        });
        gateway.resolveApproval(500 + i, { result: { decision: "accept" } }, "human-tab");
      }
      if (i < 4) {
        engine.emitNotification("item/completed", {
          threadId,
          item: { type: "commandExecution", command: "npm run build", exitCode: 1, status: "failed" },
        });
        engine.emitNotification("item/completed", {
          threadId,
          item: { type: "commandExecution", command: "npm run build", exitCode: 1, status: "failed" },
        });
      }
      if (i < 3) {
        engine.emitNotification("thread/compacted", { threadId });
      }
      engine.emitNotification("turn/completed", { threadId, turn: { id: `u-${i}` }, status: "completed" });
    }

    // 1. Distill via HTTP API -> must create draft candidates for policy, skill, and memory
    const distillResp = await fetch(`http://127.0.0.1:${port}/api/gateway/evolution/distill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/Users/adisonlau/codex-web", minEpisodes: 2 }),
    });
    expect(distillResp.status).toBe(200);
    const distilled = await distillResp.json();
    expect(distilled.scannedEpisodes).toBe(22);
    const kinds = distilled.created.map((c: { kind: string }) => c.kind).sort();
    expect(kinds).toEqual(["memory", "policy", "skill"]);

    // Hard privacy/anti-pollution gate: ZERO disk writes and ZERO policy mutations before explicit approval!
    expect(existsSync(skillsRoot)).toBe(false);
    expect(existsSync(memoryNotesRoot)).toBe(false);
    expect(store.listPolicyRules()).toHaveLength(0);

    const policyCand = distilled.created.find((c: { kind: string }) => c.kind === "policy");
    const skillCand = distilled.created.find((c: { kind: string }) => c.kind === "skill");
    const memCand = distilled.created.find((c: { kind: string }) => c.kind === "memory");

    // 2. Offline replay evaluation proves quantitative improvement (8 approvals saved)
    const verifiedResp = await fetch(
      `http://127.0.0.1:${port}/api/gateway/candidates/${policyCand.candidateId}/verify`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    const verified = (await verifiedResp.json()).candidate;
    expect(verified.status).toBe("verified");
    expect(verified.evalScore.evaluatedEpisodes).toBe(22);
    expect(verified.evalScore.estimatedApprovalsSaved).toBe(8);
    expect(verified.evalScore.recommendation).toBe("promote");

    // 3. Explicit Apply on policy candidate -> installs rule and immediately reduces future approvals
    const applyPolicyResp = await fetch(
      `http://127.0.0.1:${port}/api/gateway/candidates/${policyCand.candidateId}/apply`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    expect(applyPolicyResp.status).toBe(200);
    expect(store.listPolicyRules()).toHaveLength(1);

    // Verify the applied policy now auto-accepts `npm test` without interrupting the human!
    engine.responses.length = 0;
    engine.emitNotification("turn/started", { threadId: "t-after", turn: { id: "u-after" } });
    engine.emitServerRequest(999, "item/commandExecution/requestApproval", {
      threadId: "t-after",
      cwd: "/Users/adisonlau/codex-web",
      command: "npm test",
    });
    expect(engine.responses).toEqual([
      { requestId: 999, result: { decision: "accept" }, error: undefined },
    ]);

    // 4. Explicit Apply on skill candidate -> writes SKILL.md inside safe skillsRoot
    const applySkillResp = await fetch(
      `http://127.0.0.1:${port}/api/gateway/candidates/${skillCand.candidateId}/apply`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    expect(applySkillResp.status).toBe(200);
    const appliedSkill = await applySkillResp.json();
    expect(existsSync(appliedSkill.writtenPath)).toBe(true);
    expect(readFileSync(appliedSkill.writtenPath, "utf8")).toContain("Pre-Flight Guardrail");

    // 5. Reject memory candidate -> never writes to disk
    const rejectResp = await fetch(
      `http://127.0.0.1:${port}/api/gateway/candidates/${memCand.candidateId}/reject`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    expect(rejectResp.status).toBe(200);
    expect(existsSync(memoryNotesRoot)).toBe(false);
  });

  it("blocks path-traversal skill targets escaping skillsRoot on apply", async () => {
    const { gateway, store } = await startP8Harness();
    const malicious = store.createEvolutionCandidate({
      kind: "skill",
      sourceEpisodeIds: [],
      targetPath: "/tmp/outside-skills-root/SKILL.md",
      diffOrContent: "# evil",
    }) as Record<string, any>;

    expect(() => gateway.evolutionDistiller.applyCandidate(malicious.candidateId)).toThrow(
      /Blocked unsafe skill target path/,
    );
  });
});
