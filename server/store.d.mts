import type { DatabaseSync } from "node:sqlite";
import type {
  GatewayEvent,
  PendingApprovalRecord,
  QueuedSubmissionRecord,
  RunRecord,
} from "./types.d.mts";

export function resolveDefaultDbPath(): string;
export function compactEventPayloadForStorage(kind: string, payload: unknown): unknown;

export class GatewayStore {
  dbPath: string;
  db: DatabaseSync;
  maxEvents: number;
  constructor(dbPath?: string, opts?: { maxEvents?: number });
  runMigrations(): void;
  close(): void;
  getJournalMode(): string;
  getStats(): {
    dbPath: string;
    journalMode: string;
    latestSeq: number;
    eventCount: number;
    activeRuns: number;
    pendingQueueCount: number;
    pendingApprovalsCount: number;
  };
  appendEvent(input: {
    threadId?: string | null;
    runId?: string | null;
    source?: "upstream" | "gateway" | "client" | "trigger";
    kind: string;
    payload?: unknown;
    createdAt?: number;
  }): GatewayEvent;
  getLatestSeq(): number;
  listEventsAfter(opts?: {
    afterSeq?: number;
    threadId?: string | null;
    limit?: number;
  }): GatewayEvent[];
  listEventsByRun(runId: string, limit?: number): GatewayEvent[];
  pruneEventsKeepLatest(maxRows?: number): number;
  createRun(input: {
    threadId: string;
    turnId?: string | null;
    triggerId?: string | null;
    status?: RunRecord["status"];
    budget?: Record<string, unknown> | null;
    startedAt?: number;
  }): RunRecord;
  getRun(runId: string): RunRecord | null;
  getActiveRunForThread(threadId: string): RunRecord | null;
  updateRun(
    runId: string,
    patch: Partial<Pick<RunRecord, "turnId" | "status" | "usage" | "endedAt" | "exitReason">>,
  ): RunRecord | null;
  enqueueSubmission(input: {
    threadId: string;
    idempotencyKey?: string;
    payload?: Record<string, unknown>;
    mode?: "queue" | "steer";
  }): { record: QueuedSubmissionRecord; deduplicated: boolean };
  listQueuedSubmissions(opts?: {
    threadId?: string | null;
    includeDone?: boolean;
  }): QueuedSubmissionRecord[];
  claimNextQueuedSubmission(threadId: string): QueuedSubmissionRecord | null;
  markQueuedSubmission(
    id: string,
    status: QueuedSubmissionRecord["status"],
    errorMessage?: string | null,
  ): QueuedSubmissionRecord | null;
  removeQueuedSubmission(id: string): boolean;
  recordPendingApproval(input: {
    rawRequestId: string | number;
    threadId?: string | null;
    runId?: string | null;
    method: string;
    params?: unknown;
    policyDecision?: string | null;
    expiresAt?: number | null;
  }): PendingApprovalRecord;
  getApproval(requestId: string | number): PendingApprovalRecord | null;
  listPendingApprovals(opts?: { threadId?: string | null }): PendingApprovalRecord[];
  listApprovalsByRun(runId: string): PendingApprovalRecord[];
  listRecentApprovals(opts?: { limit?: number }): PendingApprovalRecord[];
  resolveApprovalAtomic(
    requestId: string | number,
    resolution: unknown,
    resolvedBy?: string,
  ): { won: boolean; record: PendingApprovalRecord | null };
  markApprovalExternallyResolved(requestId: string | number): PendingApprovalRecord | null;
  createTrigger(input: Record<string, unknown>): Record<string, unknown>;
  getTrigger(triggerId: string): Record<string, unknown> | null;
  listTriggers(opts?: { enabledOnly?: boolean }): Array<Record<string, unknown>>;
  updateTrigger(triggerId: string, patch: Record<string, unknown>): Record<string, unknown> | null;
  deleteTrigger(triggerId: string): boolean;
  upsertPolicyRule(input: Record<string, unknown>): Record<string, unknown> | null;
  listPolicyRules(opts?: { enabledOnly?: boolean }): Array<Record<string, unknown>>;
  deletePolicyRule(ruleId: string): boolean;
  recordEpisode(input: Record<string, unknown>): Record<string, unknown> | null;
  searchEpisodes(opts?: { query?: string; cwd?: string | null; limit?: number }): Array<Record<string, unknown>>;
  createEvolutionCandidate(input: Record<string, unknown>): Record<string, unknown> | null;
  listEvolutionCandidates(opts?: { status?: string | null }): Array<Record<string, unknown>>;
  getEvolutionCandidate(candidateId: string): Record<string, unknown> | null;
  updateEvolutionCandidate(
    candidateId: string,
    patch: { status?: string; evalScore?: Record<string, unknown> | null; diffOrContent?: string },
  ): Record<string, unknown> | null;
  upsertChannel(input: Record<string, unknown>): Record<string, unknown> | null;
  getChannel(channelId: string): Record<string, unknown> | null;
  listChannels(opts?: { enabledOnly?: boolean }): Array<Record<string, unknown>>;
  deleteChannel(channelId: string): boolean;
  getChannelRoute(sessionKey: string): Record<string, unknown> | null;
  upsertChannelRoute(input: {
    sessionKey: string;
    channelId: string;
    threadId: string;
  }): Record<string, unknown> | null;
  createCheckpoint(input: {
    checkpointId?: string;
    threadId: string;
    turnId?: string | null;
    repoRoot: string;
    cwd: string;
    treeSha: string;
    headSha?: string | null;
    branch?: string | null;
    kind?: "pre_turn" | "manual" | "pre_restore";
    label?: string | null;
  }): TurnCheckpointRecord | null;
  bindCheckpointTurn(checkpointId: string, turnId: string): TurnCheckpointRecord | null;
  getCheckpoint(checkpointId: string): TurnCheckpointRecord | null;
  listCheckpoints(opts?: { threadId?: string | null; limit?: number }): TurnCheckpointRecord[];
  listRecentRuns(opts?: { limit?: number }): Array<Record<string, unknown>>;
  listRuns(opts?: {
    triggerId?: string | null;
    threadId?: string | null;
    status?: string | null;
    limit?: number;
  }): Array<Record<string, unknown>>;
  listEventsLatest(opts?: {
    limit?: number;
    threadId?: string | null;
    source?: string | null;
    kind?: string | null;
  }): GatewayEvent[];
  upsertThreadCwd(threadId: string, cwd: string, updatedAt?: number): void;
  getThreadCwd(threadId: string): string | null;
  loadThreadCwds(limit?: number): Map<string, string>;
  getSetting<T = unknown>(key: string, fallback?: T): T;
  setSetting(key: string, value: unknown, updatedAt?: number): void;
  deleteSetting(key: string): boolean;
  listSettingsByPrefix<T = unknown>(prefix: string): Array<{ key: string; value: T; updatedAt: number }>;
}

export interface TurnCheckpointRecord {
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
