import type { GatewayStore, TurnCheckpointRecord } from "./store.d.mts";

export interface CheckpointPreviewFile {
  status: string;
  path: string;
  previousPath?: string;
}

export interface CheckpointPreviewResult {
  checkpoint: TurnCheckpointRecord;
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
  checkpoint: TurnCheckpointRecord;
  backupCheckpoint: TurnCheckpointRecord | null;
  filesRestored: number;
  filesDeleted: number;
}

export class CheckpointService {
  constructor(opts: { store: GatewayStore });
  isCachedNonGit(cwd: string): boolean;
  resolveGitRepo(cwd: string): Promise<{
    repoRoot: string;
    gitDir: string;
    headSha: string | null;
    branch: string | null;
  } | null>;
  captureCheckpoint(opts: {
    threadId: string;
    turnId?: string | null;
    cwd: string;
    kind?: "pre_turn" | "manual" | "pre_restore";
    label?: string | null;
  }): Promise<TurnCheckpointRecord | null>;
  previewCheckpoint(checkpointId: string): Promise<CheckpointPreviewResult>;
  restoreCheckpoint(checkpointId: string): Promise<CheckpointRestoreResult>;
}
