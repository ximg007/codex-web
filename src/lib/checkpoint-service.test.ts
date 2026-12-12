// @vitest-environment node
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { GatewayStore } from "../../server/store.mjs";
import { CheckpointService } from "../../server/checkpoint-service.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import type { AgentEnginePort } from "../../server/types.d.mts";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "codex-web-ckpt-test-"));
  git(dir, "init");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test User");
  writeFileSync(join(dir, ".gitignore"), "ignored_dir/\n", "utf8");
  writeFileSync(join(dir, "app.txt"), "v1\n", "utf8");
  writeFileSync(join(dir, "keep.txt"), "original\n", "utf8");
  mkdirSync(join(dir, "ignored_dir"), { recursive: true });
  writeFileSync(join(dir, "ignored_dir", "secret.txt"), "do-not-delete", "utf8");
  git(dir, "add", ".gitignore", "app.txt", "keep.txt");
  git(dir, "commit", "-m", "initial commit");
  return dir;
}

describe("CheckpointService (real Git repository)", () => {
  it("captures snapshot without mutating git status, staged index, or stash, and restores cleanly with undo backup", async () => {
    const repoDir = createTempGitRepo();
    const store = new GatewayStore(":memory:");
    const service = new CheckpointService({ store });

    try {
      // Create dirty workspace state BEFORE turn: 1 staged change, 1 unstaged edit, 1 untracked file
      writeFileSync(join(repoDir, "keep.txt"), "staged-before-turn\n", "utf8");
      git(repoDir, "add", "keep.txt");
      writeFileSync(join(repoDir, "app.txt"), "v1-dirty\n", "utf8");
      writeFileSync(join(repoDir, "notes.txt"), "untracked-before-turn\n", "utf8");

      const statusBefore = git(repoDir, "status", "--porcelain");
      const cachedDiffBefore = git(repoDir, "diff", "--cached");
      const stashBefore = git(repoDir, "stash", "list");

      const ckpt = await service.captureCheckpoint({
        threadId: "thread-1",
        turnId: "turn-1",
        cwd: repoDir,
        kind: "pre_turn",
      });

      expect(ckpt).not.toBeNull();
      expect(ckpt!.treeSha).toMatch(/^[0-9a-f]{40}$/);
      // Snapshot must NOT touch real git index, status, or stash
      expect(git(repoDir, "status", "--porcelain")).toBe(statusBefore);
      expect(git(repoDir, "diff", "--cached")).toBe(cachedDiffBefore);
      expect(git(repoDir, "stash", "list")).toBe(stashBefore);

      // Simulate agent turn modifying app.txt, deleting notes.txt, and adding new_dir/generated.ts
      writeFileSync(join(repoDir, "app.txt"), "v2-broken-by-agent\n", "utf8");
      unlinkSync(join(repoDir, "notes.txt"));
      mkdirSync(join(repoDir, "new_dir"), { recursive: true });
      writeFileSync(join(repoDir, "new_dir", "generated.ts"), "export const bad = true;\n", "utf8");

      const preview = await service.previewCheckpoint(ckpt!.checkpointId);
      expect(preview.hasChanges).toBe(true);
      expect(preview.headChanged).toBe(false);
      expect(preview.files.map((f: { path: string }) => f.path).sort()).toEqual([
        "app.txt",
        "new_dir/generated.ts",
        "notes.txt",
      ]);
      expect(preview.diffPreview).toContain("v1-dirty");

      // Restore checkpoint
      const restored = await service.restoreCheckpoint(ckpt!.checkpointId);
      expect(restored.restored).toBe(true);
      expect(restored.backupCheckpoint).not.toBeNull();
      expect(readFileSync(join(repoDir, "app.txt"), "utf8")).toBe("v1-dirty\n");
      expect(readFileSync(join(repoDir, "notes.txt"), "utf8")).toBe("untracked-before-turn\n");
      expect(existsSync(join(repoDir, "new_dir", "generated.ts"))).toBe(false);
      // Ignored files & real staged index must survive intact!
      expect(readFileSync(join(repoDir, "ignored_dir", "secret.txt"), "utf8")).toBe("do-not-delete");
      expect(git(repoDir, "diff", "--cached")).toBe(cachedDiffBefore);

      // Undo the rollback using the automatic pre_restore backup checkpoint!
      const undone = await service.restoreCheckpoint(restored.backupCheckpoint!.checkpointId);
      expect(undone.restored).toBe(true);
      expect(readFileSync(join(repoDir, "app.txt"), "utf8")).toBe("v2-broken-by-agent\n");
      expect(existsSync(join(repoDir, "notes.txt"))).toBe(false);
      expect(readFileSync(join(repoDir, "new_dir", "generated.ts"), "utf8")).toBe(
        "export const bad = true;\n",
      );
    } finally {
      store.close();
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("returns null gracefully for non-git directories", async () => {
    const plainDir = mkdtempSync(join(tmpdir(), "codex-web-nongit-"));
    const store = new GatewayStore(":memory:");
    const service = new CheckpointService({ store });
    try {
      const ckpt = await service.captureCheckpoint({
        threadId: "thread-nongit",
        turnId: "turn-1",
        cwd: plainDir,
      });
      expect(ckpt).toBeNull();
    } finally {
      store.close();
      rmSync(plainDir, { recursive: true, force: true });
    }
  });

  it("exposes checkpoint list, capture, preview, and restore routes via CodexGateway HTTP API", async () => {
    const repoDir = createTempGitRepo();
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

    const callGateway = async (method: string, url: string, body?: unknown) => {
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
      const created = await callGateway("POST", "/api/gateway/checkpoints", {
        threadId: "t-api",
        turnId: "turn-1",
        cwd: repoDir,
      });
      expect(created.statusCode).toBe(201);
      const id = created.json.checkpoint.checkpointId;

      writeFileSync(join(repoDir, "app.txt"), "mutated-via-api\n", "utf8");

      const listed = await callGateway("GET", "/api/gateway/checkpoints?threadId=t-api");
      expect(listed.statusCode).toBe(200);
      expect(listed.json.checkpoints).toHaveLength(1);

      const preview = await callGateway("GET", `/api/gateway/checkpoints/${id}/preview`);
      expect(preview.statusCode).toBe(200);
      expect(preview.json.hasChanges).toBe(true);

      const restore = await callGateway("POST", `/api/gateway/checkpoints/${id}/restore`, {});
      expect(restore.statusCode).toBe(200);
      expect(restore.json.restored).toBe(true);
      expect(readFileSync(join(repoDir, "app.txt"), "utf8")).toBe("v1\n");
    } finally {
      await gateway.stop();
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("removes renamed target files instead of leaving orphan duplicates on restore", async () => {
    const repoDir = createTempGitRepo();
    try {
      const store = new GatewayStore(":memory:");
      const service = new CheckpointService({ store });
      const ckpt = await service.captureCheckpoint({
        threadId: "t-rename",
        turnId: "turn-1",
        cwd: repoDir,
      });
      expect(ckpt).not.toBeNull();

      renameSync(join(repoDir, "keep.txt"), join(repoDir, "renamed-keep.txt"));
      expect(existsSync(join(repoDir, "keep.txt"))).toBe(false);
      expect(existsSync(join(repoDir, "renamed-keep.txt"))).toBe(true);

      const restored = await service.restoreCheckpoint(ckpt!.checkpointId);
      expect(restored.filesDeleted).toBe(1);
      expect(existsSync(join(repoDir, "keep.txt"))).toBe(true);
      expect(existsSync(join(repoDir, "renamed-keep.txt"))).toBe(false);
      expect(readFileSync(join(repoDir, "keep.txt"), "utf8")).toBe("original\n");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
