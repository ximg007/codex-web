export interface TurnCheckpoint {
  checkpointId: string;
  threadId: string;
  turnId: string | null;
  repoRoot: string;
  cwd: string;
  treeSha: string;
  headSha: string | null;
  branch: string | null;
  kind: "pre_turn" | "post_turn" | "manual" | "pre_restore";
  label: string | null;
  isShadow?: boolean;
  refName?: string | null;
  createdAt: number;
}

export interface CheckpointPreviewFile {
  status: string;
  path: string;
  previousPath?: string;
}

export interface CheckpointPreview {
  checkpoint: TurnCheckpoint;
  hasChanges: boolean;
  headChanged: boolean;
  currentHeadSha: string | null;
  files: CheckpointPreviewFile[];
  diffStat: string;
  diffPreview: string;
  truncated: boolean;
}

export interface CheckpointRestoreResult {
  restored: boolean;
  checkpoint: TurnCheckpoint;
  backupCheckpoint: TurnCheckpoint | null;
  filesRestored: number;
  filesDeleted: number;
  skippedConflicts?: string[];
  backedUpFiles?: string[];
}

export type CheckpointConflictMode = "abort" | "skip_conflicts" | "overwrite_with_backup";

export interface RestoreCheckpointOptions {
  paths?: string[];
  conflictMode?: CheckpointConflictMode;
}

export class CheckpointConflictError extends Error {
  readonly status = 409;
  readonly conflicts: string[];
  constructor(message: string, conflicts: string[]) {
    super(message);
    this.name = "CheckpointConflictError";
    this.conflicts = conflicts;
  }
}

export function indexPreTurnCheckpoints(
  checkpoints: TurnCheckpoint[],
): Record<string, TurnCheckpoint> {
  const byTurn: Record<string, TurnCheckpoint> = {};
  for (const ckpt of checkpoints) {
    if (ckpt.kind !== "pre_turn" || !ckpt.turnId) continue;
    if (!byTurn[ckpt.turnId]) {
      byTurn[ckpt.turnId] = ckpt;
    }
  }
  return byTurn;
}

export async function fetchThreadCheckpoints(
  threadId: string,
): Promise<Record<string, TurnCheckpoint>> {
  if (!threadId || typeof fetch !== "function") return {};
  try {
    const params = new URLSearchParams({ threadId });
    const resp = await fetch(`/api/gateway/checkpoints?${params.toString()}`);
    if (!resp.ok) return {};
    const data = (await resp.json()) as { checkpoints?: TurnCheckpoint[] };
    return indexPreTurnCheckpoints(data.checkpoints ?? []);
  } catch {
    return {};
  }
}

export async function previewWorkspaceCheckpoint(
  checkpointId: string,
): Promise<CheckpointPreview> {
  const resp = await fetch(
    `/api/gateway/checkpoints/${encodeURIComponent(checkpointId)}/preview`,
  );
  const data = (await resp.json().catch(() => ({}))) as CheckpointPreview & { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `获取快照差异失败（HTTP ${resp.status}）`);
  }
  return data;
}

export async function restoreWorkspaceCheckpoint(
  checkpointId: string,
  options: RestoreCheckpointOptions = {},
): Promise<CheckpointRestoreResult> {
  const payload: Record<string, unknown> = {};
  if (Array.isArray(options.paths) && options.paths.length > 0) {
    payload.paths = options.paths;
  }
  if (options.conflictMode) {
    payload.conflictMode = options.conflictMode;
  }
  const resp = await fetch(
    `/api/gateway/checkpoints/${encodeURIComponent(checkpointId)}/restore`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const data = (await resp.json().catch(() => ({}))) as CheckpointRestoreResult & {
    error?: string;
    code?: string;
    conflicts?: string[];
  };
  if (resp.status === 409 && Array.isArray(data.conflicts)) {
    throw new CheckpointConflictError(
      data.error || `检测到 ${data.conflicts.length} 个文件在轮次后被手动修改`,
      data.conflicts,
    );
  }
  if (!resp.ok) {
    throw new Error(data.error || `恢复工作区快照失败（HTTP ${resp.status}）`);
  }
  return data;
}
