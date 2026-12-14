import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdtemp, rm, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

const GIT_TIMEOUT_MS = 10_000;
const MAX_DIFF_PREVIEW_BYTES = 64 * 1024;
const NON_GIT_CACHE_TTL_MS = 30_000;
const CHECKOUT_BATCH_SIZE = 200;
const MAX_ORIG_BACKUP_SUFFIX = 100;

/** Conflict strategies accepted by restoreCheckpoint(). */
export const CHECKPOINT_CONFLICT_MODES = Object.freeze(["abort", "skip_conflicts", "overwrite_with_backup"]);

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

async function pathExists(fullPath) {
  try {
    await lstat(fullPath);
    return true;
  } catch {
    return false;
  }
}

function createHttpError(statusCode, message, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  Object.assign(err, extra);
  return err;
}

function normalizeRelativePath(rawPath) {
  if (typeof rawPath !== "string") return null;
  let out = rawPath.trim().split("\\").join("/");
  while (out.startsWith("./")) out = out.slice(2);
  while (out.endsWith("/")) out = out.slice(0, -1);
  if (!out || out.startsWith("/") || out.includes("\0")) return null;
  const segments = out.split("/");
  if (segments.some((seg) => seg === ".." || seg === "." || seg === "")) return null;
  if (segments[0] === ".git") return null;
  return out;
}

function buildPathMatcher(paths) {
  if (paths == null) return null;
  if (!Array.isArray(paths)) {
    throw createHttpError(400, "paths must be an array of repository-relative paths");
  }
  if (paths.length === 0) return null;
  const normalized = [];
  for (const raw of paths) {
    const value = normalizeRelativePath(raw);
    if (!value) throw createHttpError(400, `Invalid restore path: ${String(raw)}`);
    normalized.push(value);
  }
  return (filePath) => normalized.some((prefix) => filePath === prefix || filePath.startsWith(`${prefix}/`));
}

async function nextOrigBackupPath(fullPath) {
  const base = `${fullPath}.orig`;
  if (!(await pathExists(base))) return base;
  for (let idx = 1; idx <= MAX_ORIG_BACKUP_SUFFIX; idx += 1) {
    const candidate = `${base}.${idx}`;
    if (!(await pathExists(candidate))) return candidate;
  }
  throw createHttpError(500, `Too many .orig backups already exist for ${fullPath}`);
}

function toRepoRelative(repoRoot, fullPath) {
  return relative(repoRoot, fullPath).split(sep).join("/");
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

  async diffTrees(repoRoot, fromTree, toTree) {
    if (!fromTree || !toTree || fromTree === toTree) return [];
    const raw = await runGit(["diff", "--no-renames", "--name-status", "-z", fromTree, toTree], {
      cwd: repoRoot,
    });
    return parseNullDelimitedNameStatus(raw);
  }

  async loadRestorableCheckpoint(checkpointId) {
    const checkpoint = this.store.getCheckpoint(checkpointId);
    if (!checkpoint) throw createHttpError(404, "Checkpoint not found");
    const repo = await this.resolveGitRepo(checkpoint.repoRoot);
    if (!repo) throw createHttpError(410, "Git repository is no longer available");
    if (!(await this.verifyTreeExists(repo.repoRoot, checkpoint.treeSha))) {
      throw createHttpError(410, "Checkpoint snapshot object was pruned by git gc");
    }
    return { checkpoint, repo };
  }

  /**
   * Conflict baseline = the latest agent-produced workspace state (post_turn) of this thread/repo.
   * Anything that differs between that baseline and the current workspace was changed manually.
   * Detection is skipped when a restore happened after the baseline (the system itself rewrote
   * the workspace, so the diff no longer means "manual edits") and for pre_restore targets
   * (undoing a restore must always be possible).
   */
  findConflictBaseline(checkpoint) {
    if (!checkpoint || checkpoint.kind === "pre_restore") return null;
    const candidates = this.store
      .listCheckpoints({ threadId: checkpoint.threadId, limit: 500 })
      .filter((entry) => entry.repoRoot === checkpoint.repoRoot);
    let latestPostTurn = null;
    let latestPreRestore = null;
    for (const entry of candidates) {
      if (entry.kind === "post_turn") {
        if (!latestPostTurn || entry.createdAt > latestPostTurn.createdAt) latestPostTurn = entry;
      } else if (entry.kind === "pre_restore") {
        if (!latestPreRestore || entry.createdAt > latestPreRestore.createdAt) latestPreRestore = entry;
      }
    }
    if (!latestPostTurn) return null;
    if (latestPostTurn.createdAt < checkpoint.createdAt) return null;
    if (latestPreRestore && latestPreRestore.createdAt >= latestPostTurn.createdAt) return null;
    return latestPostTurn;
  }

  async detectConflicts(checkpoint, repo, currentTreeSha, changes) {
    if (!changes || changes.length === 0) return [];
    const baseline = this.findConflictBaseline(checkpoint);
    if (!baseline || baseline.treeSha === currentTreeSha) return [];
    if (!(await this.verifyTreeExists(repo.repoRoot, baseline.treeSha))) return [];
    const manualEdits = new Set(
      (await this.diffTrees(repo.repoRoot, baseline.treeSha, currentTreeSha)).map((entry) => entry.path),
    );
    return changes
      .filter((entry) => manualEdits.has(entry.path))
      .map((entry) => entry.path)
      .sort();
  }

  async previewCheckpoint(checkpointId) {
    const { checkpoint, repo } = await this.loadRestorableCheckpoint(checkpointId);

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
    const restoreChanges = await this.diffTrees(repo.repoRoot, currentTreeSha, checkpoint.treeSha);
    const conflicts = await this.detectConflicts(checkpoint, repo, currentTreeSha, restoreChanges);

    return {
      checkpoint,
      hasChanges: files.length > 0,
      headChanged: Boolean(checkpoint.headSha && repo.headSha && checkpoint.headSha !== repo.headSha),
      currentHeadSha: repo.headSha,
      files,
      diffStat,
      diffPreview,
      truncated,
      conflicts,
    };
  }

  /**
   * Restore the workspace to a checkpoint (turn-level undo / redo).
   * @param {string} checkpointId
   * @param {{ paths?: string[] | null, conflictMode?: "abort" | "skip_conflicts" | "overwrite_with_backup" }} [options]
   */
  async restoreCheckpoint(checkpointId, options = {}) {
    const conflictMode = options?.conflictMode ?? "abort";
    if (!CHECKPOINT_CONFLICT_MODES.includes(conflictMode)) {
      throw createHttpError(400, `Unsupported conflictMode: ${String(conflictMode)}`);
    }
    const matchesPath = buildPathMatcher(options?.paths ?? null);
    const { checkpoint, repo } = await this.loadRestorableCheckpoint(checkpointId);

    const currentTreeSha = await this.writeWorkingTreeSnapshot(repo.repoRoot, repo.gitDir);
    const allChanges = await this.diffTrees(repo.repoRoot, currentTreeSha, checkpoint.treeSha);
    const changes = matchesPath ? allChanges.filter((entry) => matchesPath(entry.path)) : allChanges;

    const conflicts = await this.detectConflicts(checkpoint, repo, currentTreeSha, changes);
    if (conflicts.length > 0 && conflictMode === "abort") {
      throw createHttpError(
        409,
        `检测到 ${conflicts.length} 个文件在该轮结束后被手动修改，已中止恢复（未改动任何文件）`,
        { code: "RESTORE_CONFLICT", conflicts },
      );
    }
    const conflictSet = new Set(conflicts);
    const skippedConflicts = conflictMode === "skip_conflicts" ? conflicts : [];
    const effectiveChanges =
      conflictMode === "skip_conflicts" ? changes.filter((entry) => !conflictSet.has(entry.path)) : changes;

    // Safety net / redo handle: reuse the tree we just wrote so the backup is exactly the pre-restore state.
    const backupCheckpoint = this.store.createCheckpoint({
      threadId: checkpoint.threadId,
      turnId: checkpoint.turnId,
      repoRoot: repo.repoRoot,
      cwd: checkpoint.cwd,
      treeSha: currentTreeSha,
      headSha: repo.headSha,
      branch: repo.branch,
      kind: "pre_restore",
      label: `恢复前自动备份 (${checkpoint.checkpointId.slice(0, 12)})`,
    });

    const backedUpFiles = [];
    if (conflictMode === "overwrite_with_backup") {
      for (const relPath of conflicts) {
        const fullPath = resolvePathInsideRoot(repo.repoRoot, relPath);
        if (!fullPath || !existsSync(fullPath)) continue;
        const backupPath = await nextOrigBackupPath(fullPath);
        await copyFile(fullPath, backupPath);
        backedUpFiles.push(toRepoRelative(repo.repoRoot, backupPath));
      }
    }

    // Deletions first so file <-> directory type changes cannot collide with the checkout below.
    let filesDeleted = 0;
    const toCheckout = [];
    for (const entry of effectiveChanges) {
      if (entry.status === "D") {
        const fullPath = resolvePathInsideRoot(repo.repoRoot, entry.path);
        if (!fullPath || !(await pathExists(fullPath))) continue;
        await unlink(fullPath);
        await pruneEmptyParents(dirname(fullPath), repo.repoRoot);
        filesDeleted += 1;
      } else {
        toCheckout.push(entry.path);
      }
    }

    // Selective checkout through an isolated temporary GIT_INDEX_FILE so the user's real
    // .git/index, HEAD, stash and ignored files remain untouched.
    if (toCheckout.length > 0) {
      const workDir = await mkdtemp(join(tmpdir(), "codex-web-restore-"));
      const tmpIndex = join(workDir, "index");
      try {
        const isolatedEnv = { ...process.env, GIT_INDEX_FILE: tmpIndex };
        await runGit(["read-tree", checkpoint.treeSha], { cwd: repo.repoRoot, env: isolatedEnv });
        for (let idx = 0; idx < toCheckout.length; idx += CHECKOUT_BATCH_SIZE) {
          const batch = toCheckout.slice(idx, idx + CHECKOUT_BATCH_SIZE);
          await runGit(["checkout-index", "-f", "--", ...batch], { cwd: repo.repoRoot, env: isolatedEnv });
        }
      } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    return {
      restored: true,
      checkpoint,
      backupCheckpoint,
      filesRestored: toCheckout.length,
      filesDeleted,
      conflictMode,
      skippedConflicts,
      backedUpFiles,
    };
  }
}
