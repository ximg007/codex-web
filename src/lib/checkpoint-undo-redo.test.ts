// @vitest-environment node
/**
 * Turn-level deep Undo / Redo regression suite.
 *
 *   pre_turn    : workspace snapshot captured before an agent turn starts (undo target)
 *   post_turn   : workspace snapshot captured when the turn completes (redo target + conflict baseline)
 *   pre_restore : automatic safety snapshot taken before every restore (undo-the-undo handle)
 */
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { GatewayStore } from "../../server/store.mjs";
import { CheckpointService } from "../../server/checkpoint-service.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import type { AgentEnginePort } from "../../server/types.d.mts";

const THREAD = "thread-undo-redo";

interface Harness {
  repoDir: string;
  store: GatewayStore;
  service: CheckpointService;
}

const harnesses: Harness[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function createHarness(): Harness {
  const repoDir = mkdtempSync(join(tmpdir(), "codex-web-undo-redo-"));
  git(repoDir, "init", "-q");
  git(repoDir, "config", "user.email", "test@example.com");
  git(repoDir, "config", "user.name", "Test User");
  writeFileSync(join(repoDir, ".gitignore"), "ignored_dir/\n", "utf8");
  writeFileSync(join(repoDir, "app.txt"), "v1\n", "utf8");
  writeFileSync(join(repoDir, "keep.txt"), "original\n", "utf8");
  mkdirSync(join(repoDir, "ignored_dir"), { recursive: true });
  writeFileSync(join(repoDir, "ignored_dir", "secret.txt"), "do-not-delete", "utf8");
  git(repoDir, "add", ".gitignore", "app.txt", "keep.txt");
  git(repoDir, "commit", "-q", "-m", "initial commit");
  const store = new GatewayStore(":memory:");
  const harness: Harness = { repoDir, store, service: new CheckpointService({ store }) };
  harnesses.push(harness);
  return harness;
}

afterEach(() => {
  while (harnesses.length > 0) {
    const harness = harnesses.pop()!;
    try {
      harness.store.close();
    } catch {
      // already closed
    }
    rmSync(harness.repoDir, { recursive: true, force: true });
  }
});

const tick = () => new Promise((resolveTick) => setTimeout(resolveTick, 5));
const abs = (h: Harness, rel: string) => join(h.repoDir, rel);
const read = (h: Harness, rel: string) => readFileSync(abs(h, rel), "utf8");
const exists = (h: Harness, rel: string) => existsSync(abs(h, rel));

function write(h: Harness, rel: string, content: string) {
  mkdirSync(dirname(abs(h, rel)), { recursive: true });
  writeFileSync(abs(h, rel), content, "utf8");
}

function remove(h: Harness, rel: string) {
  unlinkSync(abs(h, rel));
}

function gitState(h: Harness) {
  return {
    status: git(h.repoDir, "status", "--porcelain=v1", "--untracked-files=all"),
    head: git(h.repoDir, "rev-parse", "HEAD"),
    staged: git(h.repoDir, "diff", "--cached", "--name-only"),
    stash: git(h.repoDir, "stash", "list"),
  };
}

async function capture(h: Harness, turnId: string, kind: "pre_turn" | "post_turn") {
  const checkpoint = await h.service.captureCheckpoint({ threadId: THREAD, turnId, cwd: h.repoDir, kind });
  expect(checkpoint).not.toBeNull();
  await tick();
  return checkpoint!;
}

/** Simulates one agent turn: pre_turn snapshot -> agent edits -> post_turn snapshot. */
async function runAgentTurn(h: Harness, turnId: string, agentEdits: () => void) {
  const pre = await capture(h, turnId, "pre_turn");
  agentEdits();
  const post = await capture(h, turnId, "post_turn");
  return { pre, post };
}

type RestoreErrorShape = { statusCode?: number; code?: string; conflicts?: string[]; message?: string };

async function restoreError(promise: Promise<unknown>): Promise<RestoreErrorShape | null> {
  return promise.then(
    () => null,
    (err: unknown) => err as RestoreErrorShape,
  );
}

describe("Turn-level deep undo / redo (CheckpointService)", () => {
  it("undoes a single agent turn, redoes it, and undoes the redo (full round trip)", async () => {
    const h = createHarness();
    const before = gitState(h);
    const { pre, post } = await runAgentTurn(h, "turn-1", () => {
      write(h, "app.txt", "v2-agent\n");
      write(h, "new_dir/generated.ts", "export const g = 1;\n");
      remove(h, "keep.txt");
    });

    // Undo
    const undo = await h.service.restoreCheckpoint(pre.checkpointId);
    expect(undo.restored).toBe(true);
    expect(undo.checkpoint.checkpointId).toBe(pre.checkpointId);
    expect(undo.conflictMode).toBe("abort");
    expect(undo.skippedConflicts).toEqual([]);
    expect(undo.backedUpFiles).toEqual([]);
    expect(undo.filesRestored).toBe(2);
    expect(undo.filesDeleted).toBe(1);
    expect(read(h, "app.txt")).toBe("v1\n");
    expect(read(h, "keep.txt")).toBe("original\n");
    expect(exists(h, "new_dir")).toBe(false);
    expect(read(h, "ignored_dir/secret.txt")).toBe("do-not-delete");
    expect(gitState(h)).toEqual(before);
    expect(undo.backupCheckpoint?.kind).toBe("pre_restore");
    expect(undo.backupCheckpoint?.treeSha).toBe(post.treeSha);
    await tick();

    // Redo (re-apply the turn result) - must not be flagged as conflict after a system restore
    const redo = await h.service.restoreCheckpoint(post.checkpointId);
    expect(redo.skippedConflicts).toEqual([]);
    expect(redo.filesRestored).toBe(2);
    expect(redo.filesDeleted).toBe(1);
    expect(read(h, "app.txt")).toBe("v2-agent\n");
    expect(read(h, "new_dir/generated.ts")).toBe("export const g = 1;\n");
    expect(exists(h, "keep.txt")).toBe(false);
    expect(redo.backupCheckpoint?.treeSha).toBe(pre.treeSha);
    await tick();

    // Undo the redo through its safety backup
    await h.service.restoreCheckpoint(redo.backupCheckpoint!.checkpointId);
    expect(read(h, "app.txt")).toBe("v1\n");
    expect(read(h, "keep.txt")).toBe("original\n");
    expect(exists(h, "new_dir")).toBe(false);
    expect(gitState(h)).toEqual(before);
  });

  it("deep-undoes several turns at once and can step forward to any intermediate turn", async () => {
    const h = createHarness();
    const t1 = await runAgentTurn(h, "turn-1", () => {
      write(h, "app.txt", "v2-agent\n");
      write(h, "a.txt", "a\n");
    });
    const t2 = await runAgentTurn(h, "turn-2", () => {
      write(h, "app.txt", "v3-agent\n");
      remove(h, "a.txt");
      write(h, "b.txt", "b\n");
    });

    const deepUndo = await h.service.restoreCheckpoint(t1.pre.checkpointId);
    expect(deepUndo.skippedConflicts).toEqual([]);
    expect(deepUndo.filesRestored).toBe(1);
    expect(deepUndo.filesDeleted).toBe(1);
    expect(read(h, "app.txt")).toBe("v1\n");
    expect(exists(h, "a.txt")).toBe(false);
    expect(exists(h, "b.txt")).toBe(false);
    await tick();

    await h.service.restoreCheckpoint(t2.pre.checkpointId);
    expect(read(h, "app.txt")).toBe("v2-agent\n");
    expect(read(h, "a.txt")).toBe("a\n");
    expect(exists(h, "b.txt")).toBe(false);
    await tick();

    await h.service.restoreCheckpoint(t2.post.checkpointId);
    expect(read(h, "app.txt")).toBe("v3-agent\n");
    expect(exists(h, "a.txt")).toBe(false);
    expect(read(h, "b.txt")).toBe("b\n");
  });

  it("treats edits made between turns as part of the next turn (no false conflicts)", async () => {
    const h = createHarness();
    await runAgentTurn(h, "turn-1", () => write(h, "app.txt", "v2-agent\n"));
    write(h, "keep.txt", "user-between-turns\n");
    const t2 = await runAgentTurn(h, "turn-2", () => write(h, "app.txt", "v3-agent\n"));

    const preview = await h.service.previewCheckpoint(t2.pre.checkpointId);
    expect(preview.conflicts).toEqual([]);
    const res = await h.service.restoreCheckpoint(t2.pre.checkpointId);
    expect(res.skippedConflicts).toEqual([]);
    expect(read(h, "app.txt")).toBe("v2-agent\n");
    expect(read(h, "keep.txt")).toBe("user-between-turns\n");
  });

  it("aborts with 409 RESTORE_CONFLICT and touches nothing when files were edited manually after the turn", async () => {
    const h = createHarness();
    const { pre } = await runAgentTurn(h, "turn-1", () => {
      write(h, "app.txt", "v2-agent\n");
      write(h, "new_dir/generated.ts", "export const g = 1;\n");
    });
    write(h, "app.txt", "user-manual-edit\n");
    const checkpointCount = h.store.listCheckpoints({ threadId: THREAD }).length;

    const preview = await h.service.previewCheckpoint(pre.checkpointId);
    expect(preview.conflicts).toEqual(["app.txt"]);

    const err = await restoreError(h.service.restoreCheckpoint(pre.checkpointId));
    expect(err).toMatchObject({ statusCode: 409, code: "RESTORE_CONFLICT", conflicts: ["app.txt"] });
    const explicitAbort = await restoreError(h.service.restoreCheckpoint(pre.checkpointId, { conflictMode: "abort" }));
    expect(explicitAbort?.statusCode).toBe(409);

    expect(read(h, "app.txt")).toBe("user-manual-edit\n");
    expect(exists(h, "new_dir/generated.ts")).toBe(true);
    expect(h.store.listCheckpoints({ threadId: THREAD }).length).toBe(checkpointCount);
  });

  it("guards re-applying the latest turn result over manual edits", async () => {
    const h = createHarness();
    const { post } = await runAgentTurn(h, "turn-1", () => write(h, "app.txt", "v2-agent\n"));
    write(h, "app.txt", "user-manual-edit\n");
    const err = await restoreError(h.service.restoreCheckpoint(post.checkpointId));
    expect(err).toMatchObject({ statusCode: 409, code: "RESTORE_CONFLICT", conflicts: ["app.txt"] });
    expect(read(h, "app.txt")).toBe("user-manual-edit\n");
  });

  it("protects files the user created or deleted after the turn", async () => {
    const h = createHarness();
    const { pre } = await runAgentTurn(h, "turn-1", () => {
      write(h, "app.txt", "v2-agent\n");
      write(h, "keep.txt", "agent-keep\n");
    });
    remove(h, "keep.txt");
    write(h, "user-notes.md", "mine\n");

    const err = await restoreError(h.service.restoreCheckpoint(pre.checkpointId));
    expect(err?.statusCode).toBe(409);
    expect(err?.conflicts).toEqual(["keep.txt", "user-notes.md"]);

    const res = await h.service.restoreCheckpoint(pre.checkpointId, { conflictMode: "skip_conflicts" });
    expect(res.skippedConflicts).toEqual(["keep.txt", "user-notes.md"]);
    expect(read(h, "app.txt")).toBe("v1\n");
    expect(exists(h, "keep.txt")).toBe(false);
    expect(read(h, "user-notes.md")).toBe("mine\n");
  });

  it("skip_conflicts restores everything except manually edited files, and is undoable", async () => {
    const h = createHarness();
    const { pre } = await runAgentTurn(h, "turn-1", () => {
      write(h, "app.txt", "v2-agent\n");
      write(h, "keep.txt", "agent-keep\n");
      write(h, "new_dir/generated.ts", "export const g = 1;\n");
    });
    write(h, "app.txt", "user-manual-edit\n");

    const res = await h.service.restoreCheckpoint(pre.checkpointId, { conflictMode: "skip_conflicts" });
    expect(res.conflictMode).toBe("skip_conflicts");
    expect(res.skippedConflicts).toEqual(["app.txt"]);
    expect(res.backedUpFiles).toEqual([]);
    expect(res.filesRestored).toBe(1);
    expect(res.filesDeleted).toBe(1);
    expect(read(h, "app.txt")).toBe("user-manual-edit\n");
    expect(read(h, "keep.txt")).toBe("original\n");
    expect(exists(h, "new_dir")).toBe(false);
    await tick();

    await h.service.restoreCheckpoint(res.backupCheckpoint!.checkpointId);
    expect(read(h, "keep.txt")).toBe("agent-keep\n");
    expect(read(h, "new_dir/generated.ts")).toBe("export const g = 1;\n");
    expect(read(h, "app.txt")).toBe("user-manual-edit\n");
  });

  it("overwrite_with_backup writes .orig copies without clobbering existing ones, and is undoable", async () => {
    const h = createHarness();
    write(h, "app.txt.orig", "pre-existing-backup\n");
    const { pre } = await runAgentTurn(h, "turn-1", () => {
      write(h, "app.txt", "v2-agent\n");
      write(h, "new_dir/generated.ts", "export const g = 1;\n");
    });
    write(h, "app.txt", "user-manual-edit\n");

    const res = await h.service.restoreCheckpoint(pre.checkpointId, { conflictMode: "overwrite_with_backup" });
    expect(res.backedUpFiles).toEqual(["app.txt.orig.1"]);
    expect(res.skippedConflicts).toEqual([]);
    expect(res.filesRestored).toBe(1);
    expect(res.filesDeleted).toBe(1);
    expect(read(h, "app.txt")).toBe("v1\n");
    expect(read(h, "app.txt.orig.1")).toBe("user-manual-edit\n");
    expect(read(h, "app.txt.orig")).toBe("pre-existing-backup\n");
    expect(exists(h, "new_dir/generated.ts")).toBe(false);
    await tick();

    const undo = await h.service.restoreCheckpoint(res.backupCheckpoint!.checkpointId);
    expect(undo.skippedConflicts).toEqual([]);
    expect(read(h, "app.txt")).toBe("user-manual-edit\n");
    expect(read(h, "new_dir/generated.ts")).toBe("export const g = 1;\n");
    expect(exists(h, "app.txt.orig.1")).toBe(false);
    expect(read(h, "app.txt.orig")).toBe("pre-existing-backup\n");
  });

  it("restores only the requested files or directories when paths are given", async () => {
    const h = createHarness();
    const { pre } = await runAgentTurn(h, "turn-1", () => {
      write(h, "app.txt", "v2-agent\n");
      write(h, "keep.txt", "agent-keep\n");
      write(h, "new_dir/generated.ts", "export const g = 1;\n");
      write(h, "new_dir/nested/other.ts", "export const o = 1;\n");
    });

    const r1 = await h.service.restoreCheckpoint(pre.checkpointId, { paths: ["keep.txt"] });
    expect(r1.filesRestored).toBe(1);
    expect(r1.filesDeleted).toBe(0);
    expect(read(h, "keep.txt")).toBe("original\n");
    expect(read(h, "app.txt")).toBe("v2-agent\n");
    expect(exists(h, "new_dir/generated.ts")).toBe(true);
    await tick();

    const r2 = await h.service.restoreCheckpoint(pre.checkpointId, { paths: ["./new_dir/"] });
    expect(r2.filesRestored).toBe(0);
    expect(r2.filesDeleted).toBe(2);
    expect(exists(h, "new_dir")).toBe(false);
    expect(read(h, "app.txt")).toBe("v2-agent\n");
  });

  it("rejects invalid conflict modes, unsafe paths and unknown checkpoints without touching files", async () => {
    const h = createHarness();
    const { pre } = await runAgentTurn(h, "turn-1", () => write(h, "app.txt", "v2-agent\n"));
    const checkpointCount = h.store.listCheckpoints({ threadId: THREAD }).length;

    const badMode = await restoreError(
      h.service.restoreCheckpoint(pre.checkpointId, { conflictMode: "yolo" as never }),
    );
    expect(badMode?.statusCode).toBe(400);
    for (const badPath of ["../outside.txt", "/etc/passwd", ".git/config", ""]) {
      const err = await restoreError(h.service.restoreCheckpoint(pre.checkpointId, { paths: [badPath] }));
      expect(err?.statusCode).toBe(400);
    }
    const missing = await restoreError(h.service.restoreCheckpoint("does-not-exist"));
    expect(missing?.statusCode).toBe(404);

    expect(read(h, "app.txt")).toBe("v2-agent\n");
    expect(h.store.listCheckpoints({ threadId: THREAD }).length).toBe(checkpointCount);
  });
});

describe("Deep undo / redo over the gateway HTTP API", () => {
  it("maps restore conflicts to HTTP 409 with code + conflicts and honours conflictMode in the body", async () => {
    const h = createHarness();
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
    const gateway = new CodexGateway({ engine: fakeEngine, store: h.store });

    const call = async (method: string, url: string, body?: unknown) => {
      const buf = body !== undefined ? Buffer.from(JSON.stringify(body), "utf8") : undefined;
      const req = Readable.from(buf ? [buf] : []) as unknown as import("node:http").IncomingMessage;
      req.method = method;
      req.url = url;
      req.headers = { "content-type": "application/json" };
      let statusCode = 0;
      let responseBody = "";
      const res = {
        writeHead(code: number) {
          statusCode = code;
        },
        end(chunk?: string) {
          responseBody = chunk ? String(chunk) : "";
        },
      } as unknown as import("node:http").ServerResponse;
      await gateway.handleHttpRequest(req, res);
      return { statusCode, json: responseBody ? JSON.parse(responseBody) : null };
    };

    try {
      const pre = await call("POST", "/api/gateway/checkpoints", {
        threadId: THREAD,
        turnId: "turn-1",
        cwd: h.repoDir,
        kind: "pre_turn",
      });
      expect(pre.statusCode).toBe(201);
      const preId = pre.json.checkpoint.checkpointId as string;
      write(h, "app.txt", "v2-agent\n");
      write(h, "new_dir/generated.ts", "export const g = 1;\n");
      await tick();
      const post = await call("POST", "/api/gateway/checkpoints", {
        threadId: THREAD,
        turnId: "turn-1",
        cwd: h.repoDir,
        kind: "post_turn",
      });
      expect(post.statusCode).toBe(201);
      await tick();
      write(h, "app.txt", "user-manual-edit\n");

      const preview = await call("GET", `/api/gateway/checkpoints/${preId}/preview`);
      expect(preview.statusCode).toBe(200);
      expect(preview.json.conflicts).toEqual(["app.txt"]);

      const conflict = await call("POST", `/api/gateway/checkpoints/${preId}/restore`, {});
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json.code).toBe("RESTORE_CONFLICT");
      expect(conflict.json.conflicts).toEqual(["app.txt"]);
      expect(read(h, "app.txt")).toBe("user-manual-edit\n");

      const invalid = await call("POST", `/api/gateway/checkpoints/${preId}/restore`, { conflictMode: "nope" });
      expect(invalid.statusCode).toBe(400);

      const skipped = await call("POST", `/api/gateway/checkpoints/${preId}/restore`, {
        conflictMode: "skip_conflicts",
      });
      expect(skipped.statusCode).toBe(200);
      expect(skipped.json.skippedConflicts).toEqual(["app.txt"]);
      expect(skipped.json.filesDeleted).toBe(1);
      expect(read(h, "app.txt")).toBe("user-manual-edit\n");
      expect(exists(h, "new_dir/generated.ts")).toBe(false);
      await tick();

      const backupId = skipped.json.backupCheckpoint.checkpointId as string;
      const undo = await call("POST", `/api/gateway/checkpoints/${backupId}/restore`, {});
      expect(undo.statusCode).toBe(200);
      expect(exists(h, "new_dir/generated.ts")).toBe(true);
    } finally {
      await gateway.stop();
    }
  });
});
