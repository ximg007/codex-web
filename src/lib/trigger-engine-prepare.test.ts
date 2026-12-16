// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayStore } from "../../server/store.mjs";
import { TriggerEngine, type PrepareFireHook } from "../../server/trigger-engine.mjs";
import type { AgentEnginePort } from "../../server/types.d.mts";
import type { BudgetGuard } from "../../server/budget-guard.d.mts";

type Req = { method: string; params: Record<string, unknown> };
type Ev = { threadId: string | null; runId: string | null; kind: string; payload: unknown };

class FakeEngine {
  requests: Req[] = [];
  async request(method: string, params?: unknown) {
    this.requests.push({ method, params: (params ?? {}) as Record<string, unknown> });
    if (method === "thread/start") return { thread: { id: "t-new" } };
    return {};
  }
}

const ID = "bot:demo-bot:daily";
const REUSE = "reuse-1";
let dir: string;
let store: InstanceType<typeof GatewayStore>;
let fake: FakeEngine;
let admits: Array<Record<string, unknown>>;
let events: Ev[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "trigger-prepare-"));
  store = new GatewayStore(join(dir, "gateway.db"));
  fake = new FakeEngine();
  admits = [];
  events = [];
  store.createTrigger({
    triggerId: ID,
    name: "示例",
    kind: "cron",
    spec: { cron: "35 15 * * 1-5" },
    cwd: "/tmp/demo",
    promptTemplate: "跑日报",
    sandboxProfile: "workspace-write",
    enabled: true,
  });
  store.createTrigger({
    triggerId: REUSE,
    name: "复用",
    kind: "cron",
    spec: { cron: "0 9 * * *" },
    threadStrategy: "reuse_thread",
    targetThreadId: "t-old",
    cwd: "/tmp/demo",
    promptTemplate: "继续",
    sandboxProfile: "workspace-write",
    enabled: true,
  });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function make(prepareFire?: PrepareFireHook) {
  return new TriggerEngine({
    engine: fake as unknown as AgentEnginePort,
    store,
    budgetGuard: {} as unknown as BudgetGuard,
    tickIntervalMs: 3_600_000,
    admitTurn: async (input) => {
      admits.push(input);
      return { run: { runId: "run-1" }, turnId: "turn-1" };
    },
    onEvent: (ev) => events.push(ev),
    ...(prepareFire ? { prepareFire } : {}),
  });
}

const BASE_START = { cwd: "/tmp/demo", sandbox: "workspace-write", approvalPolicy: "on-request" };
const BASE_TURN = { threadId: "t-new", input: [{ type: "text", text: "跑日报" }] };

describe("TriggerEngine without prepareFire (regression)", () => {
  it("sends byte-identical thread/start and turn params for new_thread", async () => {
    const res = await make().fireTrigger(ID);
    expect(fake.requests.map((r) => r.method)).toEqual(["thread/start"]);
    expect(JSON.stringify(fake.requests[0].params)).toBe(JSON.stringify(BASE_START));
    expect(admits).toHaveLength(1);
    expect(JSON.stringify(admits[0].turnParams)).toBe(JSON.stringify(BASE_TURN));
    expect(res).toMatchObject({ fired: true, threadId: "t-new", runId: "run-1", turnId: "turn-1" });
    expect(res).not.toHaveProperty("meta");
  });

  it("treats a hook returning null exactly like no hook", async () => {
    await make(() => null).fireTrigger(ID);
    expect(JSON.stringify(fake.requests[0].params)).toBe(JSON.stringify(BASE_START));
    expect(JSON.stringify(admits[0].turnParams)).toBe(JSON.stringify(BASE_TURN));
  });
});

describe("reuse_thread resume (S2 fix)", () => {
  it("restates sandbox and approvalPolicy so a cold resume cannot fall back to full access", async () => {
    await make().fireTrigger(REUSE);
    expect(fake.requests).toEqual([
      {
        method: "thread/resume",
        params: { threadId: "t-old", excludeTurns: true, sandbox: "workspace-write", approvalPolicy: "on-request" },
      },
    ]);
    expect(admits[0].turnParams).toEqual({ threadId: "t-old", input: [{ type: "text", text: "继续" }] });
  });

  it("uses read-only for a trigger stored without a sandbox profile", async () => {
    store.createTrigger({
      triggerId: "ro",
      name: "只读",
      kind: "cron",
      spec: { cron: "0 9 * * *" },
      threadStrategy: "reuse_thread",
      targetThreadId: "t-ro",
      promptTemplate: "看看",
    });
    await make().fireTrigger("ro");
    expect(fake.requests[0].params).toMatchObject({ threadId: "t-ro", sandbox: "read-only", approvalPolicy: "on-request" });
  });

  it("merges threadResume extras but never lets them loosen the sandbox", async () => {
    const roots = { sandbox_workspace_write: { writable_roots: ["/tmp/demo/reports"] } };
    await make(() => ({ threadResume: { config: roots, sandbox: "danger-full-access", threadId: "evil" } })).fireTrigger(REUSE);
    expect(fake.requests[0].params).toEqual({
      config: roots,
      threadId: "t-old",
      excludeTurns: true,
      sandbox: "workspace-write",
      approvalPolicy: "on-request",
    });
  });
});

describe("prepareFire skip", () => {
  it("skips before any engine request, reports why, and releases the in-flight lock", async () => {
    const calls: unknown[] = [];
    const eng = make((ctx) => {
      calls.push(ctx);
      return { skip: true, reason: "market_closed", detail: { date: "2026-12-19" } };
    });
    const res = await eng.fireTrigger(ID, { scheduledFor: 123 });
    expect(res).toEqual({ skipped: true, reason: "market_closed", triggerId: ID, detail: { date: "2026-12-19" } });
    expect(fake.requests).toEqual([]);
    expect(admits).toEqual([]);
    expect(store.getTrigger(ID)?.lastRunAt).toBeNull();
    expect(calls[0]).toMatchObject({ trigger: { triggerId: ID }, eventPayload: { scheduledFor: 123 } });
    expect(typeof (calls[0] as { firedAt: unknown }).firedAt).toBe("number");
    expect(events).toEqual([
      {
        threadId: null,
        runId: null,
        kind: "gateway/triggerSkipped",
        payload: { triggerId: ID, triggerName: "示例", reason: "market_closed", detail: { date: "2026-12-19" } },
      },
    ]);
    expect((await eng.fireTrigger(ID)).reason).toBe("market_closed");
  });

  it("fails closed when the hook throws", async () => {
    const res = await make(async () => {
      throw new Error("boom");
    }).fireTrigger(ID);
    expect(res).toMatchObject({ skipped: true, reason: "prepare_failed", triggerId: ID, detail: { message: "boom" } });
    expect(fake.requests).toEqual([]);
    expect(admits).toEqual([]);
  });
});

describe("prepareFire injection", () => {
  const roots = { sandbox_workspace_write: { writable_roots: ["/tmp/demo/reports"] } };
  const meta = { botId: "demo-bot", automationKey: "daily" };

  it("adds persona, config, effort and an input prefix, and echoes meta", async () => {
    const res = await make(async () => ({
      threadStart: { developerInstructions: "人设", config: roots },
      turnStart: { effort: "max" },
      inputPrefix: [{ type: "text", text: "会话规则" }],
      meta,
    })).fireTrigger(ID);
    expect(fake.requests[0].params).toEqual({ developerInstructions: "人设", config: roots, ...BASE_START });
    expect(admits[0].turnParams).toEqual({
      effort: "max",
      threadId: "t-new",
      input: [
        { type: "text", text: "会话规则" },
        { type: "text", text: "跑日报" },
      ],
    });
    expect(res.meta).toEqual(meta);
    expect(events.find((e) => e.kind === "gateway/triggerFired")?.payload).toMatchObject({ meta });
  });

  it("cannot override sandbox, approvalPolicy, cwd, threadId or the prompt", async () => {
    await make(() => ({
      threadStart: { sandbox: "danger-full-access", approvalPolicy: "never", cwd: "/", model: "m-x" },
      turnStart: { threadId: "evil", input: [] },
    })).fireTrigger(ID);
    expect(fake.requests[0].params).toEqual({ model: "m-x", ...BASE_START });
    expect(admits[0].turnParams).toEqual(BASE_TURN);
  });
});

describe("prepareFire onThread check", () => {
  it("checks the started thread before the first turn and skips on a failed check", async () => {
    const seen: unknown[] = [];
    const te = make(() => ({
      onThread: async (ctx) => {
        seen.push(ctx);
        return { ok: false, reason: "sandbox_mismatch", detail: { reported: "dangerFullAccess" } };
      },
    }));
    const out = await te.fireTrigger(ID);
    expect(seen).toEqual([{ threadId: "t-new", method: "thread/start", result: { thread: { id: "t-new" } } }]);
    expect(admits).toEqual([]);
    expect(out).toEqual({
      skipped: true,
      reason: "sandbox_mismatch",
      triggerId: ID,
      threadId: "t-new",
      detail: { reported: "dangerFullAccess", threadId: "t-new" },
    });
    expect(events).toEqual([
      {
        threadId: "t-new",
        runId: null,
        kind: "gateway/triggerSkipped",
        payload: { triggerId: ID, triggerName: "示例", reason: "sandbox_mismatch", detail: { reported: "dangerFullAccess", threadId: "t-new" } },
      },
    ]);
    expect((await te.fireTrigger(ID)).reason).toBe("sandbox_mismatch");
  });

  it("fails closed when the thread check throws", async () => {
    const out = await make(() => ({
      onThread: async () => {
        throw new Error("boom");
      },
    })).fireTrigger(ID);
    expect(out).toMatchObject({ skipped: true, reason: "thread_check_failed", threadId: "t-new" });
    expect(admits).toEqual([]);
  });

  it("checks a resumed thread too", async () => {
    const seen: Array<Record<string, unknown>> = [];
    await make(() => ({
      onThread: async (ctx) => {
        seen.push(ctx);
        return { ok: true };
      },
    })).fireTrigger(REUSE);
    expect(seen).toMatchObject([{ threadId: "t-old", method: "thread/resume" }]);
    expect(admits).toHaveLength(1);
  });

  it("runs the check before admitting the turn, so a failing turn still leaves the thread checked", async () => {
    const order: string[] = [];
    const te = new TriggerEngine({
      engine: fake as unknown as AgentEnginePort,
      store,
      budgetGuard: {} as unknown as BudgetGuard,
      tickIntervalMs: 3_600_000,
      admitTurn: async () => {
        order.push("admit");
        throw new Error("quota");
      },
      prepareFire: () => ({
        onThread: async ({ threadId }) => {
          order.push(`check:${threadId}`);
          return { ok: true };
        },
      }),
    });
    await expect(te.fireTrigger(ID)).rejects.toThrow(/quota/);
    expect(order).toEqual(["check:t-new", "admit"]);
  });
});
