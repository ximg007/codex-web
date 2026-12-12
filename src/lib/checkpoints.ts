export interface TurnCheckpoint {
  checkpointId: string;
  threadId: string;
  turnId: string | null;
  repoRoot: string;
  cwd: string;
  treeSha: string;
  headSha: string | null;
  branch: string | null;
  kind: "pre_turn" | "manual" | "pre_restore";
  label: string | null;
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
): Promise<CheckpointRestoreResult> {
  const resp = await fetch(
    `/api/gateway/checkpoints/${encodeURIComponent(checkpointId)}/restore`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    },
  );
  const data = (await resp.json().catch(() => ({}))) as CheckpointRestoreResult & { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `恢复工作区快照失败（HTTP ${resp.status}）`);
  }
  return data;
}
