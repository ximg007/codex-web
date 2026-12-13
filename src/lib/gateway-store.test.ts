// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayStore } from "../../server/store.mjs";

const tempDirs: string[] = [];

function createTempStore() {
  const dir = mkdtempSync(join(tmpdir(), "codex-gw-store-test-"));
  tempDirs.push(dir);
  const dbPath = join(dir, "gateway.db");
  return { dbPath, store: new GatewayStore(dbPath) };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("GatewayStore (SQLite WAL Control Plane persistence)", () => {
  it("initializes WAL mode and creates all 7 RFC tables + episodes_fts", () => {
    const { store } = createTempStore();
    try {
      expect(store.getJournalMode().toLowerCase()).toBe("wal");
      const tables = store.db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table') ORDER BY name")
        .all()
        .map((row) => String(row.name));

      for (const expected of [
        "schema_migrations",
        "events",
        "runs",
        "queued_submissions",
        "pending_approvals",
        "triggers",
        "episodes",
        "episodes_fts",
        "evolution_candidates",
      ]) {
        expect(tables).toContain(expected);
      }
    } finally {
      store.close();
    }
  });

  it("persists monotonic events and replays incrementally by afterSeq and threadId", () => {
    const { dbPath, store } = createTempStore();
    const e1 = store.appendEvent({ threadId: "t1", kind: "turn/started", payload: { turnId: "u1" } });
    const e2 = store.appendEvent({ threadId: "t2", kind: "item/agentMessage/delta", payload: { delta: "x" } });
    const e3 = store.appendEvent({ threadId: "t1", kind: "item/agentMessage/delta", payload: { delta: "hi" } });
    store.close();

    // Reopen DB from disk to prove durability across restarts
    const reopened = new GatewayStore(dbPath);
    try {
      expect(e1.seq).toBe(1);
      expect(e3.seq).toBe(3);
      expect(reopened.getLatestSeq()).toBe(3);

      const after1All = reopened.listEventsAfter({ afterSeq: 1 });
      expect(after1All.map((e: { seq: number }) => e.seq)).toEqual([2, 3]);

      const after1T1 = reopened.listEventsAfter({ afterSeq: 1, threadId: "t1" });
      expect(after1T1.map((e: { seq: number }) => e.seq)).toEqual([3]);
      expect(after1T1[0].payload).toEqual({ delta: "hi" });
    } finally {
      reopened.close();
    }
  });

  it("deduplicates queued submissions by idempotencyKey and claims in FIFO order", () => {
    const { store } = createTempStore();
    try {
      const first = store.enqueueSubmission({
        threadId: "t1",
        idempotencyKey: "key-1",
        payload: { input: [{ type: "text", text: "first" }] },
      });
      const duplicate = store.enqueueSubmission({
        threadId: "t1",
        idempotencyKey: "key-1",
        payload: { input: [{ type: "text", text: "first" }] },
      });
      const second = store.enqueueSubmission({
        threadId: "t1",
        idempotencyKey: "key-2",
        payload: { input: [{ type: "text", text: "second" }] },
      });

      expect(first.deduplicated).toBe(false);
      expect(duplicate.deduplicated).toBe(true);
      expect(duplicate.record.id).toBe(first.record.id);
      expect(second.record.position).toBe(1);

      const claimed1 = store.claimNextQueuedSubmission("t1");
      expect(claimed1?.id).toBe(first.record.id);
      expect(claimed1?.status).toBe("dispatching");

      const claimed2 = store.claimNextQueuedSubmission("t1");
      expect(claimed2?.id).toBe(second.record.id);
      expect(store.claimNextQueuedSubmission("t1")).toBeNull();
    } finally {
      store.close();
    }
  });

  it("enforces atomic single-winner approval resolution", () => {
    const { store } = createTempStore();
    try {
      store.recordPendingApproval({
        rawRequestId: 42,
        threadId: "t1",
        method: "item/commandExecution/requestApproval",
        params: { threadId: "t1", command: "npm test" },
      });

      const tabA = store.resolveApprovalAtomic(42, { decision: "accept" }, "tab-a");
      const tabB = store.resolveApprovalAtomic(42, { decision: "decline" }, "tab-b");

      expect(tabA.won).toBe(true);
      expect(tabA.record?.resolvedBy).toBe("tab-a");
      expect(tabB.won).toBe(false);
      expect(tabB.record?.resolvedBy).toBe("tab-a");
      expect(store.listPendingApprovals()).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("bounds oversized archived event payloads and auto-prunes rolling event retention", () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-gw-store-prune-"));
    tempDirs.push(dir);
    const store = new GatewayStore(join(dir, "gateway.db"), { maxEvents: 120 });
    try {
      const hugeOutput = "x".repeat(20_000);
      const ev = store.appendEvent({
        threadId: "t1",
        kind: "item/completed",
        payload: { item: { type: "commandExecution", aggregatedOutput: hugeOutput, exitCode: 0 } },
      });
      const saved = (ev.payload as { item: { aggregatedOutput: string; exitCode: number } }).item;
      expect(saved.exitCode).toBe(0);
      expect(saved.aggregatedOutput.length).toBeLessThan(2500);
      expect(saved.aggregatedOutput).toContain("truncated");

      for (let i = 0; i < 150; i += 1) {
        store.appendEvent({ threadId: "t1", kind: "item/agentMessage/delta", payload: { delta: "a" } });
      }
      const removed = store.pruneEventsKeepLatest(120);
      expect(removed).toBeGreaterThan(0);
      expect(store.getStats().eventCount).toBe(120);
    } finally {
      store.close();
    }
  });

  it("enables incremental auto_vacuum, caches prepared statements, and installs v6 query indexes", () => {
    const { store } = createTempStore();
    try {
      const internalDb = (store as unknown as {
        db: { prepare: (sql: string) => { get: () => Record<string, unknown>; all: () => Array<Record<string, unknown>> } };
        stmtCache: Map<string, unknown>;
      });
      const autoVacuumRow = internalDb.db.prepare("PRAGMA auto_vacuum").get();
      expect(Number(autoVacuumRow.auto_vacuum)).toBe(2);

      const indexRows = internalDb.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all();
      const indexNames = new Set(indexRows.map((row) => String(row.name)));
      expect(indexNames.has("idx_events_kind_seq")).toBe(true);
      expect(indexNames.has("idx_runs_started_at")).toBe(true);
      expect(indexNames.has("idx_runs_thread_status_started")).toBe(true);
      expect(indexNames.has("idx_approvals_status_created")).toBe(true);
      expect(indexNames.has("idx_approvals_status_thread_created")).toBe(true);

      store.appendEvent({ threadId: "t1", kind: "turn/completed", payload: { ok: true } });
      const cacheSizeAfterFirst = internalDb.stmtCache.size;
      store.appendEvent({ threadId: "t1", kind: "turn/completed", payload: { ok: true } });
      expect(internalDb.stmtCache.size).toBe(cacheSizeAfterFirst);
      expect(store.listEventsLatest({ kind: "turn/completed", limit: 10 })).toHaveLength(2);
    } finally {
      store.close();
    }
  });
});
