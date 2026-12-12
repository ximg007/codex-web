import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

const GIT_TIMEOUT_MS = 10_000;
const MAX_DIFF_PREVIEW_BYTES = 64 * 1024;
const NON_GIT_CACHE_TTL_MS = 30_000;

function runGit(args, { cwd, env = process.env, timeout = GIT_TIMEOUT_MS, maxBuffer = 8 * 1024 * 1024 }) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile("git", args, { cwd, env, timeout, maxBuffer }, (err, stdout, stderr) => {
      if (err) {
        const detail = typeof stderr === "string" && stderr.trim() ? `: ${stderr.trim().slice(0, 240)}` : "";
        rejectPromise(new Error(`git ${args[0]} failed${detail || `: ${err.message}`}`));
        return;
      }
      resolvePromise(String(stdout ?? ""));
    });
  });
}

function parseNullDelimitedNameStatus(raw) {
  if (!raw) return [];
  const tokens = raw.split("\0").filter((token) => token.length > 0);
  const files = [];
  for (let idx = 0; idx < tokens.length; idx += 1) {
    const statusToken = tokens[idx];
    const code = statusToken[0];
    if (code === "R" || code === "C") {
      const oldPath = tokens[idx + 1] ?? "";
      const newPath = tokens[idx + 2] ?? "";
      idx += 2;
      if (newPath) {
        files.push({ status: code, path: newPath, previousPath: oldPath || undefined });
      }
    } else {
      const filePath = tokens[idx + 1] ?? "";
      idx += 1;
      if (filePath) {
        files.push({ status: code, path: filePath });
      }
    }
  }
  return files;
}

function resolvePathInsideRoot(rootDir, relativePath) {
  const normalizedRoot = resolve(rootDir);
  if (!relativePath || relativePath.includes("\0")) return null;
  const full = resolve(normalizedRoot, relativePath);
  if (!full.startsWith(normalizedRoot + sep)) return null;
  if (full === join(normalizedRoot, ".git") || full.startsWith(join(normalizedRoot, ".git") + sep)) {
    return null;
  }
  return full;
}

async function pruneEmptyParents(startDir, stopRoot) {
  const normalizedRoot = resolve(stopRoot);
  let current = resolve(startDir);
  while (current !== normalizedRoot && current.startsWith(normalizedRoot + sep)) {
    try {
      await rmdir(current);
    } catch {
      break;
    }
    current = dirname(current);
  }
}

export class CheckpointService {
  constructor({ store }) {
    this.store = store;
    /** @type {Map<string, number>} */
    this.nonGitCache = new Map();
  }

  isCachedNonGit(cwd) {
    if (!cwd || typeof cwd !== "string") return false;
    const key = resolve(cwd);
    const expiresAt = this.nonGitCache.get(key);
    if (!expiresAt) return false;
    if (Date.now() > expiresAt) {
      this.nonGitCache.delete(key);
      return false;
    }
    return true;
  }

  async resolveGitRepo(cwd) {
    if (!cwd || typeof cwd !== "string" || !existsSync(cwd)) return null;
    const normalizedCwd = resolve(cwd);
    if (this.isCachedNonGit(normalizedCwd)) return null;
    try {
      const repoRoot = (await runGit(["rev-parse", "--show-toplevel"], { cwd })).trim();
      if (!repoRoot) {
        this.nonGitCache.set(normalizedCwd, Date.now() + NON_GIT_CACHE_TTL_MS);
        return null;
      }
      this.nonGitCache.delete(normalizedCwd);
      const gitDirRaw = (await runGit(["rev-parse", "--git-dir"], { cwd: repoRoot })).trim();
      const gitDir = resolve(repoRoot, gitDirRaw);
      let headSha = null;
      try {
        headSha = (await runGit(["rev-parse", "HEAD"], { cwd: repoRoot })).trim() || null;
      } catch {
        headSha = null;
      }
      let branch = null;
      try {
        branch = (await runGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repoRoot })).trim() || null;
      } catch {
        branch = null;
      }
      return { repoRoot, gitDir, headSha, branch };
    } catch {
      this.nonGitCache.set(normalizedCwd, Date.now() + NON_GIT_CACHE_TTL_MS);
      return null;
    }
  }

  async writeWorkingTreeSnapshot(repoRoot, gitDir) {
    const workDir = await mkdtemp(join(tmpdir(), "codex-web-ckpt-"));
    const tmpIndex = join(workDir, "index");
    try {
      const realIndex = join(gitDir, "index");
      if (existsSync(realIndex)) {
        await copyFile(realIndex, tmpIndex);
      }
      const isolatedEnv = { ...process.env, GIT_INDEX_FILE: tmpIndex };
      await runGit(["add", "-A"], { cwd: repoRoot, env: isolatedEnv });
      const treeSha = (await runGit(["write-tree"], { cwd: repoRoot, env: isolatedEnv })).trim();
      return treeSha;
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async captureCheckpoint({
    threadId,
    turnId = null,
    cwd,
    kind = "pre_turn",
    label = null,
  }) {
    if (!threadId || !cwd) return null;
    const repo = await this.resolveGitRepo(cwd);
    if (!repo) return null;

    const treeSha = await this.writeWorkingTreeSnapshot(repo.repoRoot, repo.gitDir);
    if (!treeSha) return null;

    return this.store.createCheckpoint({
      threadId,
      turnId,
      repoRoot: repo.repoRoot,
      cwd,
      treeSha,
      headSha: repo.headSha,
      branch: repo.branch,
      kind,
      label,
    });
  }

  async verifyTreeExists(repoRoot, treeSha) {
    try {
      const kind = (await runGit(["cat-file", "-t", treeSha], { cwd: repoRoot })).trim();
      return kind === "tree";
    } catch {
      return false;
    }
  }

  async previewCheckpoint(checkpointId) {
    const checkpoint = this.store.getCheckpoint(checkpointId);
    if (!checkpoint) {
      const err = new Error("Checkpoint not found");
      err.statusCode = 404;
      throw err;
    }
    const repo = await this.resolveGitRepo(checkpoint.repoRoot);
    if (!repo) {
      const err = new Error("Git repository is no longer available");
      err.statusCode = 410;
      throw err;
    }
    if (!(await this.verifyTreeExists(repo.repoRoot, checkpoint.treeSha))) {
      const err = new Error("Checkpoint snapshot object was pruned by git gc");
      err.statusCode = 410;
      throw err;
    }

    const currentTreeSha = await this.writeWorkingTreeSnapshot(repo.repoRoot, repo.gitDir);
    const nameStatusRaw = await runGit(
      ["diff", "--name-status", "-z", currentTreeSha, checkpoint.treeSha],
      { cwd: repo.repoRoot },
    );
    const files = parseNullDelimitedNameStatus(nameStatusRaw);
    const diffStat = (
      await runGit(["diff", "--stat", currentTreeSha, checkpoint.treeSha], { cwd: repo.repoRoot })
    ).trim();
    const fullDiff = await runGit(["diff", currentTreeSha, checkpoint.treeSha], {
      cwd: repo.repoRoot,
    });
    const truncated = Buffer.byteLength(fullDiff, "utf8") > MAX_DIFF_PREVIEW_BYTES;
    const diffPreview = truncated
      ? `${fullDiff.slice(0, MAX_DIFF_PREVIEW_BYTES)}\n... (diff preview truncated)`
      : fullDiff;

    return {
      checkpoint,
      hasChanges: files.length > 0,
      headChanged: Boolean(checkpoint.headSha && repo.headSha && checkpoint.headSha !== repo.headSha),
      currentHeadSha: repo.headSha,
      files,
      diffStat,
      diffPreview,
      truncated,
    };
  }

  async restoreCheckpoint(checkpointId) {
    const checkpoint = this.store.getCheckpoint(checkpointId);
    if (!checkpoint) {
      const err = new Error("Checkpoint not found");
      err.statusCode = 404;
      throw err;
    }
    const repo = await this.resolveGitRepo(checkpoint.repoRoot);
    if (!repo) {
      const err = new Error("Git repository is no longer available");
      err.statusCode = 410;
      throw err;
    }
    if (!(await this.verifyTreeExists(repo.repoRoot, checkpoint.treeSha))) {
      const err = new Error("Checkpoint snapshot object was pruned by git gc");
      err.statusCode = 410;
      throw err;
    }

    const backupCheckpoint = await this.captureCheckpoint({
      threadId: checkpoint.threadId,
      turnId: checkpoint.turnId,
      cwd: checkpoint.cwd,
      kind: "pre_restore",
      label: `恢复前自动备份 (${checkpoint.checkpointId.slice(0, 12)})`,
    });

    const currentTreeSha = backupCheckpoint
      ? backupCheckpoint.treeSha
      : await this.writeWorkingTreeSnapshot(repo.repoRoot, repo.gitDir);

    // Files added after checkpoint (present in currentTreeSha, absent in checkpoint.treeSha)
    const addedAfterRaw = await runGit(
      ["diff", "--no-renames", "--name-status", "-z", checkpoint.treeSha, currentTreeSha],
      { cwd: repo.repoRoot },
    );
    const addedAfter = parseNullDelimitedNameStatus(addedAfterRaw).filter((entry) => entry.status === "A");

    let filesDeleted = 0;
    for (const entry of addedAfter) {
      const fullPath = resolvePathInsideRoot(repo.repoRoot, entry.path);
      if (!fullPath || !existsSync(fullPath)) continue;
      await unlink(fullPath);
      await pruneEmptyParents(dirname(fullPath), repo.repoRoot);
      filesDeleted += 1;
    }

    const restoreListRaw = await runGit(
      ["diff", "--no-renames", "--name-status", "-z", currentTreeSha, checkpoint.treeSha],
      { cwd: repo.repoRoot },
    );
    const filesToRestore = parseNullDelimitedNameStatus(restoreListRaw).filter(
      (entry) => entry.status !== "D",
    );

    // Checkout all files from checkpoint.treeSha using an isolated temporary GIT_INDEX_FILE
    // so the user's real .git/index, HEAD, stash, and ignored files remain untouched.
    const workDir = await mkdtemp(join(tmpdir(), "codex-web-restore-"));
    const tmpIndex = join(workDir, "index");
    try {
      const isolatedEnv = { ...process.env, GIT_INDEX_FILE: tmpIndex };
      await runGit(["read-tree", checkpoint.treeSha], { cwd: repo.repoRoot, env: isolatedEnv });
      await runGit(["checkout-index", "-a", "-f"], { cwd: repo.repoRoot, env: isolatedEnv });
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }

    return {
      restored: true,
      checkpoint,
      backupCheckpoint,
      filesRestored: filesToRestore.length,
      filesDeleted,
    };
  }
}
