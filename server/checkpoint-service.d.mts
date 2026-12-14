import type { GatewayStore, TurnCheckpointRecord } from "./store.d.mts";

export type CheckpointConflictMode = "abort" | "skip_conflicts" | "overwrite_with_backup";

export declare const CHECKPOINT_CONFLICT_MODES: readonly CheckpointConflictMode[];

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
  /** Files the restore would overwrite that were edited manually after the latest turn. */
  conflicts: string[];
}

export interface CheckpointRestoreOptions {
  /** Repository-relative files or directories to restore; null / empty = whole workspace. */
  paths?: string[] | null;
  conflictMode?: CheckpointConflictMode;
}

export interface CheckpointRestoreResult {
  restored: boolean;
  checkpoint: TurnCheckpointRecord;
  backupCheckpoint: TurnCheckpointRecord | null;
  filesRestored: number;
  filesDeleted: number;
  conflictMode: CheckpointConflictMode;
  skippedConflicts: string[];
  backedUpFiles: string[];
}

export interface CheckpointRestoreConflictError extends Error {
  statusCode: 409;
  code: "RESTORE_CONFLICT";
  conflicts: string[];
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
    kind?: "pre_turn" | "post_turn" | "manual" | "pre_restore";
    label?: string | null;
  }): Promise<TurnCheckpointRecord | null>;
  findConflictBaseline(checkpoint: TurnCheckpointRecord): TurnCheckpointRecord | null;
  previewCheckpoint(checkpointId: string): Promise<CheckpointPreviewResult>;
  restoreCheckpoint(checkpointId: string, options?: CheckpointRestoreOptions): Promise<CheckpointRestoreResult>;
}
