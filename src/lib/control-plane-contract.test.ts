// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayStore } from "../../server/store.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import { computeTelemetrySummary } from "../../server/telemetry-service.mjs";
import type { AgentEnginePort, EngineStatusSnapshot } from "../../server/types.d.mts";

class MockEngine implements AgentEnginePort {
  requests: Array<{ method: string; params: unknown }> = [];
  private threadSeq = 1;
  private turnSeq = 1;
  async start() {}
  async stop() {}
  getInitResult() {
    return { userAgent: "mock" };
  }
  getCapabilities() {
    return null;
  }
  getStatus(): EngineStatusSnapshot {
    return {
      state: "ready",
      runtime: null,
      initResult: null,
      capabilities: null,
      reconnectAttempts: 0,
      lastError: null,
    };
  }
  async request(method: string, params?: unknown) {
    this.requests.push({ method, params });
    if (method === "thread/start" || method === "thread/resume") {
      return { thread: { id: `thread-${this.threadSeq++}` } };
    }
    if (method === "turn/start") {
      return { turn: { id: `turn-${this.turnSeq++}` } };
    }
    return { ok: true };
  }
  notify() {}
  respondToServerRequest() {}
  onNotification() {
    return () => {};
  }
  onServerRequest() {
    return () => {};
  }
  onStatusChange() {
    return () => {};
  }
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function startHarness() {
  const dir = mkdtempSync(join(tmpdir(), "codex-contract-"));
  const store = new GatewayStore(join(dir, "gateway.db"));
  const engine = new MockEngine();
  const gateway = new CodexGateway({
    engine,
    store,
    enableDesktopNotifications: false,
    triggerTickIntervalMs: 60_000,
  });
  await gateway.start();
  cleanups.push(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return { gateway, engine, store, dir };
}

describe("trigger filesystem contract", () => {
  it("registers a watcher for the wizard fs_watch/watchPath payload and still watches legacy fs/path rows", async () => {
    const { gateway, store } = await startHarness();
    const wizardDir = mkdtempSync(join(tmpdir(), "codex-watch-wizard-"));
    const legacyDir = mkdtempSync(join(tmpdir(), "codex-watch-legacy-"));
    cleanups.push(() => {
      rmSync(wizardDir, { recursive: true, force: true });
      rmSync(legacyDir, { recursive: true, force: true });
    });

    const created = gateway.triggerEngine.createTrigger({
      name: "Wizard folder watch",
      kind: "fs_watch",
      spec: { watchPath: wizardDir },
      promptTemplate: "Inspect the changed file",
      enabled: true,
    }) as { triggerId: string; kind: string; spec: { path?: string } };

    expect(created.kind).toBe("fs");
    expect(created.spec.path).toBe(wizardDir);
    expect(gateway.triggerEngine.fsWatchers.has(created.triggerId)).toBe(true);

    const legacy = store.createTrigger({
      name: "Legacy fs row",
      kind: "fs",
      spec: { path: legacyDir },
      promptTemplate: "Inspect the changed file",
      enabled: true,
    }) as { triggerId: string };
    gateway.triggerEngine.reconcileAll();
    expect(gateway.triggerEngine.fsWatchers.has(legacy.triggerId)).toBe(true);
  });
});

describe("policy resolution telemetry", () => {
  it("counts gateway policy:<ruleId> decisions, not only the literal policy string", () => {
    const store = new GatewayStore(":memory:");
    try {
      store.recordPendingApproval({
        rawRequestId: "req-policy-rule",
        threadId: "t1",
        method: "item/commandExecution/requestApproval",
        params: { command: "rm -rf /tmp/x" },
      });
      store.resolveApprovalAtomic(
        "req-policy-rule",
        { result: { decision: "decline" } },
        "policy:builtin:deny-destructive-shell-headless",
      );

      const summary = computeTelemetrySummary(store);
      expect(summary.approvals.policyResolvedCount).toBe(1);
    } finally {
      store.close();
    }
  });
});

describe("turn admission", () => {
  async function armSpies() {
    const harness = await startHarness();
    harness.gateway.defaultConfiguredModel = "gpt-test";
    harness.gateway.opsService.setDefaultBudget({
      enabled: true,
      maxTotalTokens: 1000,
    });
    const quota = vi.spyOn(harness.gateway.modelQuotaGuard, "checkBeforeTurn");
    const arm = vi.spyOn(harness.gateway.budgetGuard, "armRun");
    return { ...harness, quota, arm };
  }

  it("checks quota, arms budget, and records a run for an interactive turn/start", async () => {
    const { gateway, store, quota, arm } = await armSpies();
    await gateway.executeTrackedClientRequest("turn/start", {
      threadId: "t-interactive",
      model: "gpt-test",
      input: [{ type: "text", text: "hello" }],
    });
    expect(quota).toHaveBeenCalled();
    expect(arm).toHaveBeenCalled();
    expect(store.getActiveRunForThread("t-interactive")).toBeTruthy();
  });

  it("checks quota, arms budget, and records a run when the durable queue drains", async () => {
    const { gateway, store, quota, arm } = await armSpies();
    await gateway.enqueueSubmission({
      threadId: "t-queue",
      idempotencyKey: "queue-1",
      payload: { model: "gpt-test", input: [{ type: "text", text: "queued" }] },
      mode: "queue",
    });
    expect(quota).toHaveBeenCalled();
    expect(arm).toHaveBeenCalled();
    expect(store.getActiveRunForThread("t-queue")).toBeTruthy();
  });

  it("checks quota, arms budget, and records a run when a trigger fires", async () => {
    const { gateway, store, quota, arm } = await armSpies();
    const trigger = gateway.triggerEngine.createTrigger({
      name: "Nightly",
      kind: "cron",
      spec: { cron: "0 9 * * *" },
      promptTemplate: "Audit",
    });
    quota.mockClear();
    arm.mockClear();
    const fired = await gateway.triggerEngine.fireTrigger(String(trigger.triggerId));
    expect(quota).toHaveBeenCalled();
    expect(arm).toHaveBeenCalled();
    expect(store.getRun(String(fired.runId))?.threadId).toBe(fired.threadId);
  });
});

describe("fast catalog on the send path", () => {
  it("does not read the model catalog unless the logical fast tier is requested", async () => {
    const { gateway } = await startHarness();
    let reads = 0;
    gateway.fastModes.getIndex = () => {
      reads += 1;
      return new Map();
    };

    const standard = gateway.applyLogicalFastTier("turn/start", {
      threadId: "t-standard",
      model: "gpt-test",
      serviceTier: "default",
    });
    expect(standard).toMatchObject({ serviceTier: "default" });
    expect(reads).toBe(0);

    gateway.applyLogicalFastTier("turn/start", {
      threadId: "t-fast",
      model: "gpt-test",
      serviceTier: "fast",
    });
    expect(reads).toBe(1);
  });
});
