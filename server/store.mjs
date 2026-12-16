import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";

export function resolveDefaultDbPath() {
  if (process.env.CODEX_WEB_DB_PATH) {
    return process.env.CODEX_WEB_DB_PATH;
  }
  return join(homedir(), ".local", "share", "codex-web", "gateway.db");
}

const MIGRATIONS = [
  {
    version: 1,
    name: "p6_control_plane_core_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT,
        run_id TEXT,
        source TEXT NOT NULL CHECK (source IN ('upstream', 'gateway', 'client', 'trigger')),
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_thread_seq ON events(thread_id, seq);
      CREATE INDEX IF NOT EXISTS idx_events_run_seq ON events(run_id, seq);
      CREATE INDEX IF NOT EXISTS idx_events_created_at ON events(created_at);

      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        turn_id TEXT,
        trigger_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'interrupted', 'failed', 'budget_exceeded')),
        budget_json TEXT,
        usage_json TEXT,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        exit_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_runs_thread_status ON runs(thread_id, status);
      CREATE INDEX IF NOT EXISTS idx_runs_turn_id ON runs(turn_id);

      CREATE TABLE IF NOT EXISTS queued_submissions (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        payload_json TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('queue', 'steer')),
        position INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'dispatching', 'dispatched', 'cancelled', 'failed')),
        error_message TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_queue_thread_status_pos ON queued_submissions(thread_id, status, position, created_at);

      CREATE TABLE IF NOT EXISTS pending_approvals (
        request_id TEXT PRIMARY KEY,
        raw_request_id_json TEXT NOT NULL,
        thread_id TEXT,
        run_id TEXT,
        method TEXT NOT NULL,
        params_json TEXT NOT NULL,
        policy_decision TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending', 'resolved', 'expired', 'cancelled')),
        resolution_json TEXT,
        resolved_by TEXT,
        created_at INTEGER NOT NULL,
        resolved_at INTEGER,
        expires_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_status_thread ON pending_approvals(status, thread_id);

      CREATE TABLE IF NOT EXISTS triggers (
        trigger_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('cron', 'fs', 'webhook')),
        spec_json TEXT NOT NULL,
        thread_strategy TEXT NOT NULL CHECK (thread_strategy IN ('new_thread', 'reuse_thread')),
        target_thread_id TEXT,
        cwd TEXT,
        prompt_template TEXT NOT NULL,
        sandbox_profile TEXT NOT NULL DEFAULT 'read-only',
        budget_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at INTEGER,
        next_run_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS episodes (
        episode_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        cwd TEXT,
        intent_summary TEXT NOT NULL,
        tool_count INTEGER NOT NULL DEFAULT 0,
        retry_count INTEGER NOT NULL DEFAULT 0,
        approval_count INTEGER NOT NULL DEFAULT 0,
        compacted INTEGER NOT NULL DEFAULT 0,
        diff_files_count INTEGER NOT NULL DEFAULT 0,
        outcome TEXT NOT NULL CHECK (outcome IN ('success', 'partial', 'failed', 'interrupted', 'unknown')),
        friction_tags_json TEXT NOT NULL DEFAULT '[]',
        evidence_gaps_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_episodes_thread ON episodes(thread_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_episodes_cwd ON episodes(cwd, created_at);

      CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(
        episode_id UNINDEXED,
        intent_summary,
        friction_tags,
        cwd
      );

      CREATE TABLE IF NOT EXISTS evolution_candidates (
        candidate_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('skill', 'policy', 'memory')),
        source_episode_ids_json TEXT NOT NULL,
        target_path TEXT NOT NULL,
        diff_or_content TEXT NOT NULL,
        eval_score_json TEXT,
        status TEXT NOT NULL CHECK (status IN ('draft', 'verified', 'applied', 'rejected')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_evolution_status ON evolution_candidates(status, created_at);
    `,
  },
  {
    version: 2,
    name: "p7_policy_rules_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS policy_rules (
        rule_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        scope TEXT NOT NULL CHECK (scope IN ('all', 'interactive', 'headless')),
        method TEXT NOT NULL,
        cwd_prefix TEXT,
        command_regex TEXT,
        action TEXT NOT NULL CHECK (action IN ('allow', 'deny', 'ask')),
        priority INTEGER NOT NULL DEFAULT 100,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_policy_rules_enabled_prio ON policy_rules(enabled, priority);
    `,
  },
  {
    version: 3,
    name: "p9_channels_and_routes_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS channels (
        channel_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('macos', 'webhook', 'telegram', 'feishu')),
        config_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS channel_routes (
        session_key TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_channel_routes_thread ON channel_routes(thread_id);
    `,
  },
  {
    version: 4,
    name: "p11_turn_checkpoints_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS turn_checkpoints (
        checkpoint_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        turn_id TEXT,
        repo_root TEXT NOT NULL,
        cwd TEXT NOT NULL,
        tree_sha TEXT NOT NULL,
        head_sha TEXT,
        branch TEXT,
        kind TEXT NOT NULL DEFAULT 'pre_turn' CHECK (kind IN ('pre_turn', 'manual', 'pre_restore')),
        label TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_turn_checkpoints_thread ON turn_checkpoints(thread_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_turn_checkpoints_turn ON turn_checkpoints(thread_id, turn_id);
    `,
  },
  {
    version: 5,
    name: "p14_thread_context_and_settings",
    sql: `
      CREATE TABLE IF NOT EXISTS thread_context (
        thread_id TEXT PRIMARY KEY,
        cwd TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gateway_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_runs_trigger_started ON runs(trigger_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_events_source_seq ON events(source, seq DESC);
    `,
  },
  {
    version: 6,
    name: "p19_query_perf_indexes",
    sql: `
      CREATE INDEX IF NOT EXISTS idx_events_kind_seq ON events(kind, seq DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs(started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_thread_status_started ON runs(thread_id, status, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_approvals_status_created ON pending_approvals(status, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_approvals_status_thread_created ON pending_approvals(status, thread_id, created_at ASC);
    `,
  },
  {
    version: 7,
    name: "deep_undo_checkpoints_v2",
    sql: `
      CREATE TABLE turn_checkpoints_v2 (
        checkpoint_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        turn_id TEXT,
        repo_root TEXT NOT NULL,
        cwd TEXT NOT NULL,
        tree_sha TEXT NOT NULL,
        head_sha TEXT,
        branch TEXT,
        kind TEXT NOT NULL DEFAULT 'pre_turn' CHECK (kind IN ('pre_turn', 'post_turn', 'manual', 'pre_restore')),
        label TEXT,
        is_shadow INTEGER NOT NULL DEFAULT 0,
        ref_name TEXT,
        created_at INTEGER NOT NULL
      );
      INSERT INTO turn_checkpoints_v2
        (checkpoint_id, thread_id, turn_id, repo_root, cwd, tree_sha, head_sha, branch, kind, label, is_shadow, ref_name, created_at)
      SELECT checkpoint_id, thread_id, turn_id, repo_root, cwd, tree_sha, head_sha, branch, kind, label, 0, NULL, created_at
      FROM turn_checkpoints;
      DROP TABLE turn_checkpoints;
      ALTER TABLE turn_checkpoints_v2 RENAME TO turn_checkpoints;
      CREATE INDEX IF NOT EXISTS idx_turn_checkpoints_thread ON turn_checkpoints(thread_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_turn_checkpoints_turn ON turn_checkpoints(thread_id, turn_id);
    `,
  },
];

function mapCheckpointRow(row) {
  return {
    checkpointId: row.checkpoint_id,
    threadId: row.thread_id,
    turnId: row.turn_id ?? null,
    repoRoot: row.repo_root,
    cwd: row.cwd,
    treeSha: row.tree_sha,
    headSha: row.head_sha ?? null,
    branch: row.branch ?? null,
    kind: row.kind,
    label: row.label ?? null,
    isShadow: Boolean(row.is_shadow),
    refName: row.ref_name ?? null,
    createdAt: Number(row.created_at),
  };
}

function parseJsonSafe(raw, fallback = null) {
  if (raw === null || raw === undefined) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function mapEventRow(row) {
  return {
    seq: Number(row.seq),
    threadId: row.thread_id ?? null,
    runId: row.run_id ?? null,
    source: row.source,
    kind: row.kind,
    payload: parseJsonSafe(row.payload_json, null),
    createdAt: Number(row.created_at),
  };
}

function mapRunRow(row) {
  return {
    runId: row.run_id,
    threadId: row.thread_id,
    turnId: row.turn_id ?? null,
    triggerId: row.trigger_id ?? null,
    status: row.status,
    budget: parseJsonSafe(row.budget_json, null),
    usage: parseJsonSafe(row.usage_json, null),
    startedAt: Number(row.started_at),
    endedAt: row.ended_at === null || row.ended_at === undefined ? null : Number(row.ended_at),
    exitReason: row.exit_reason ?? null,
  };
}

function mapQueueRow(row) {
  return {
    id: row.id,
    threadId: row.thread_id,
    idempotencyKey: row.idempotency_key,
    payload: parseJsonSafe(row.payload_json, {}),
    mode: row.mode,
    position: Number(row.position),
    status: row.status,
    errorMessage: row.error_message ?? null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapChannelRow(row) {
  return {
    channelId: row.channel_id,
    name: row.name,
    kind: row.kind,
    config: parseJsonSafe(row.config_json, {}),
    enabled: Boolean(row.enabled),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapChannelRouteRow(row) {
  return {
    sessionKey: row.session_key,
    channelId: row.channel_id,
    threadId: row.thread_id,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapApprovalRow(row) {
  return {
    requestId: row.request_id,
    rawRequestId: parseJsonSafe(row.raw_request_id_json, row.request_id),
    threadId: row.thread_id ?? null,
    runId: row.run_id ?? null,
    method: row.method,
    params: parseJsonSafe(row.params_json, null),
    policyDecision: row.policy_decision ?? null,
    status: row.status,
    resolution: parseJsonSafe(row.resolution_json, null),
    resolvedBy: row.resolved_by ?? null,
    createdAt: Number(row.created_at),
    resolvedAt: row.resolved_at === null || row.resolved_at === undefined ? null : Number(row.resolved_at),
    expiresAt: row.expires_at === null || row.expires_at === undefined ? null : Number(row.expires_at),
  };
}

function mapTriggerRow(row) {
  return {
    triggerId: row.trigger_id,
    name: row.name,
    kind: row.kind,
    spec: parseJsonSafe(row.spec_json, {}),
    threadStrategy: row.thread_strategy,
    targetThreadId: row.target_thread_id ?? null,
    cwd: row.cwd ?? null,
    promptTemplate: row.prompt_template,
    sandboxProfile: row.sandbox_profile,
    budget: parseJsonSafe(row.budget_json, {}),
    enabled: Boolean(row.enabled),
    lastRunAt: row.last_run_at === null || row.last_run_at === undefined ? null : Number(row.last_run_at),
    nextRunAt: row.next_run_at === null || row.next_run_at === undefined ? null : Number(row.next_run_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapPolicyRuleRow(row) {
  return {
    ruleId: row.rule_id,
    name: row.name,
    scope: row.scope,
    method: row.method,
    cwdPrefix: row.cwd_prefix ?? null,
    commandRegex: row.command_regex ?? null,
    action: row.action,
    priority: Number(row.priority),
    enabled: Boolean(row.enabled),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapEpisodeRow(row) {
  return {
    episodeId: row.episode_id,
    runId: row.run_id,
    threadId: row.thread_id,
    cwd: row.cwd ?? null,
    intentSummary: row.intent_summary,
    toolCount: Number(row.tool_count),
    retryCount: Number(row.retry_count),
    approvalCount: Number(row.approval_count),
    compacted: Boolean(row.compacted),
    diffFilesCount: Number(row.diff_files_count),
    outcome: row.outcome,
    frictionTags: parseJsonSafe(row.friction_tags_json, []),
    evidenceGaps: parseJsonSafe(row.evidence_gaps_json, []),
    createdAt: Number(row.created_at),
  };
}

function mapCandidateRow(row) {
  return {
    candidateId: row.candidate_id,
    kind: row.kind,
    sourceEpisodeIds: parseJsonSafe(row.source_episode_ids_json, []),
    targetPath: row.target_path,
    diffOrContent: row.diff_or_content,
    evalScore: parseJsonSafe(row.eval_score_json, null),
    status: row.status,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

const DEFAULT_MAX_EVENTS = parseInt(process.env.CODEX_WEB_MAX_EVENTS || "10000", 10) || 10_000;
const MAX_ARCHIVED_STRING_CHARS = 2048;
const PRUNE_EVERY_N_APPENDS = 500;

const LARGE_STRING_FIELDS = new Set([
  "delta",
  "aggregatedOutput",
  "output",
  "stdout",
  "stderr",
  "diff",
  "patch",
  "rawOutput",
]);

export function compactEventPayloadForStorage(kind, payload) {
  if (payload === null || payload === undefined || typeof payload !== "object") {
    return payload;
  }
  const isDeltaKind =
    kind === "item/commandExecution/outputDelta" ||
    kind === "command/exec/outputDelta" ||
    kind === "process/outputDelta" ||
    kind === "item/fileChange/outputDelta";
  const limit = isDeltaKind ? 512 : MAX_ARCHIVED_STRING_CHARS;

  const visit = (node, depth) => {
    if (node === null || node === undefined || depth > 6) return node;
    if (typeof node === "string") {
      if (node.length <= limit) return node;
      return `${node.slice(0, limit)}...[truncated ${node.length - limit} chars]`;
    }
    if (Array.isArray(node)) {
      return node.map((item) => visit(item, depth + 1));
    }
    if (typeof node === "object") {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        if (typeof v === "string" && LARGE_STRING_FIELDS.has(k) && v.length > limit) {
          out[k] = `${v.slice(0, limit)}...[truncated ${v.length - limit} chars]`;
        } else if (typeof v === "string" && v.length > MAX_ARCHIVED_STRING_CHARS * 2) {
          out[k] = `${v.slice(0, MAX_ARCHIVED_STRING_CHARS * 2)}...[truncated ${v.length - MAX_ARCHIVED_STRING_CHARS * 2} chars]`;
        } else if (v && typeof v === "object") {
          out[k] = visit(v, depth + 1);
        } else {
          out[k] = v;
        }
      }
      return out;
    }
    return node;
  };

  return visit(payload, 0);
}

export class GatewayStore {
  constructor(dbPath = resolveDefaultDbPath(), { maxEvents = DEFAULT_MAX_EVENTS } = {}) {
    this.dbPath = dbPath;
    this.maxEvents = Math.max(100, Number(maxEvents) || DEFAULT_MAX_EVENTS);
    this.appendsSincePrune = 0;
    this.stmtCache = new Map();
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.runMigrations();
    this.ensureIncrementalAutoVacuum();
    this.pruneEventsKeepLatest(this.maxEvents);
  }

  prepareCached(sql) {
    let stmt = this.stmtCache.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      if (this.stmtCache.size >= 128) {
        const oldestKey = this.stmtCache.keys().next().value;
        if (oldestKey !== undefined) {
          this.stmtCache.delete(oldestKey);
        }
      }
      this.stmtCache.set(sql, stmt);
    }
    return stmt;
  }

  ensureIncrementalAutoVacuum() {
    if (this.dbPath === ":memory:") return;
    try {
      const row = this.db.prepare("PRAGMA auto_vacuum").get();
      const currentMode = Number(row?.auto_vacuum ?? 0);
      if (currentMode !== 2) {
        this.db.exec("PRAGMA auto_vacuum = INCREMENTAL;");
        this.db.exec("VACUUM;");
        this.db.exec("PRAGMA journal_mode = WAL;");
      }
    } catch {
      // Ignore busy/locked vacuum on startup; next clean restart will apply it.
    }
  }

  runMigrations() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
    `);
    const appliedRows = this.db.prepare("SELECT version FROM schema_migrations").all();
    const applied = new Set(appliedRows.map((row) => Number(row.version)));
    const insertMigration = this.db.prepare(
      "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
    );
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.exec(migration.sql);
        insertMigration.run(migration.version, migration.name, Date.now());
        this.db.exec("COMMIT");
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    }
  }

  close() {
    this.stmtCache.clear();
    this.db.close();
  }

  getJournalMode() {
    const row = this.prepareCached("PRAGMA journal_mode").get();
    return row ? String(row.journal_mode) : "unknown";
  }

  getStats() {
    const latestSeqRow = this.prepareCached("SELECT COALESCE(MAX(seq), 0) AS latest FROM events").get();
    const eventsCountRow = this.prepareCached("SELECT COUNT(*) AS count FROM events").get();
    const activeRunsRow = this.prepareCached(
      "SELECT COUNT(*) AS count FROM runs WHERE status IN ('queued', 'running')",
    )
      .get();
    const pendingQueueRow = this.prepareCached(
      "SELECT COUNT(*) AS count FROM queued_submissions WHERE status = 'pending'",
    )
      .get();
    const pendingApprovalsRow = this.prepareCached(
      "SELECT COUNT(*) AS count FROM pending_approvals WHERE status = 'pending'",
    )
      .get();
    return {
      dbPath: this.dbPath,
      journalMode: this.getJournalMode(),
      latestSeq: Number(latestSeqRow?.latest ?? 0),
      eventCount: Number(eventsCountRow?.count ?? 0),
      activeRuns: Number(activeRunsRow?.count ?? 0),
      pendingQueueCount: Number(pendingQueueRow?.count ?? 0),
      pendingApprovalsCount: Number(pendingApprovalsRow?.count ?? 0),
    };
  }

  appendEvent({ threadId = null, runId = null, source = "upstream", kind, payload = null, createdAt = Date.now() }) {
    const storedPayload = compactEventPayloadForStorage(kind, payload);
    const stmt = this.prepareCached(`
      INSERT INTO events (thread_id, run_id, source, kind, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      threadId,
      runId,
      source,
      kind,
      JSON.stringify(storedPayload ?? null),
      createdAt,
    );
    this.appendsSincePrune += 1;
    if (this.appendsSincePrune >= PRUNE_EVERY_N_APPENDS) {
      this.appendsSincePrune = 0;
      this.pruneEventsKeepLatest(this.maxEvents);
    }
    return {
      seq: Number(result.lastInsertRowid),
      threadId,
      runId,
      source,
      kind,
      payload: storedPayload,
      createdAt,
    };
  }

  getLatestSeq() {
    const row = this.prepareCached("SELECT COALESCE(MAX(seq), 0) AS latest FROM events").get();
    return Number(row?.latest ?? 0);
  }

  listEventsAfter({ afterSeq = 0, threadId = null, limit = 500 } = {}) {
    const clampedLimit = Math.max(1, Math.min(Number(limit) || 500, 2000));
    if (threadId) {
      const rows = this.prepareCached(
          `SELECT seq, thread_id, run_id, source, kind, payload_json, created_at
           FROM events
           WHERE seq > ? AND (thread_id = ? OR thread_id IS NULL)
           ORDER BY seq ASC
           LIMIT ?`,
        )
        .all(Number(afterSeq) || 0, threadId, clampedLimit);
      return rows.map(mapEventRow);
    }
    const rows = this.prepareCached(
        `SELECT seq, thread_id, run_id, source, kind, payload_json, created_at
         FROM events
         WHERE seq > ?
         ORDER BY seq ASC
         LIMIT ?`,
      )
      .all(Number(afterSeq) || 0, clampedLimit);
    return rows.map(mapEventRow);
  }

  listEventsByRun(runId, limit = 2000) {
    const clampedLimit = Math.max(1, Math.min(Number(limit) || 2000, 5000));
    const rows = this.prepareCached(
        `SELECT seq, thread_id, run_id, source, kind, payload_json, created_at
         FROM events
         WHERE run_id = ?
         ORDER BY seq ASC
         LIMIT ?`,
      )
      .all(runId, clampedLimit);
    return rows.map(mapEventRow);
  }

  pruneEventsKeepLatest(maxRows = 50_000) {
    const keep = Math.max(100, Number(maxRows) || 50_000);
    const cutoffRow = this.prepareCached(
      "SELECT seq FROM events ORDER BY seq DESC LIMIT 1 OFFSET ?",
    )
      .get(keep - 1);
    if (!cutoffRow) return 0;
    const res = this.prepareCached("DELETE FROM events WHERE seq < ?").run(Number(cutoffRow.seq));
    const removed = Number(res.changes ?? 0);
    if (removed > 0 && this.dbPath !== ":memory:") {
      try {
        this.db.exec("PRAGMA incremental_vacuum(200);");
        this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } catch {
        // ignore busy checkpoint
      }
    }
    return removed;
  }

  createRun({ threadId, turnId = null, triggerId = null, status = "running", budget = null, startedAt = Date.now() }) {
    const runId = randomUUID();
    this.prepareCached(
        `INSERT INTO runs (run_id, thread_id, turn_id, trigger_id, status, budget_json, usage_json, started_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(runId, threadId, turnId, triggerId, status, budget ? JSON.stringify(budget) : null, startedAt);
    return this.getRun(runId);
  }

  getRun(runId) {
    const row = this.prepareCached("SELECT * FROM runs WHERE run_id = ?").get(runId);
    return row ? mapRunRow(row) : null;
  }

  getActiveRunForThread(threadId) {
    const row = this.prepareCached(
        `SELECT * FROM runs
         WHERE thread_id = ? AND status IN ('queued', 'running')
         ORDER BY started_at DESC
         LIMIT 1`,
      )
      .get(threadId);
    return row ? mapRunRow(row) : null;
  }

  updateRun(runId, patch) {
    const current = this.getRun(runId);
    if (!current) return null;
    const nextTurnId = patch.turnId !== undefined ? patch.turnId : current.turnId;
    const nextStatus = patch.status !== undefined ? patch.status : current.status;
    const nextUsage = patch.usage !== undefined ? patch.usage : current.usage;
    const nextEndedAt = patch.endedAt !== undefined ? patch.endedAt : current.endedAt;
    const nextExitReason = patch.exitReason !== undefined ? patch.exitReason : current.exitReason;
    this.prepareCached(
        `UPDATE runs
         SET turn_id = ?, status = ?, usage_json = ?, ended_at = ?, exit_reason = ?
         WHERE run_id = ?`,
      )
      .run(
        nextTurnId,
        nextStatus,
        nextUsage ? JSON.stringify(nextUsage) : null,
        nextEndedAt,
        nextExitReason,
        runId,
      );
    return this.getRun(runId);
  }

  enqueueSubmission({ threadId, idempotencyKey, payload, mode = "queue" }) {
    const key = idempotencyKey || randomUUID();
    const existing = this.prepareCached(
      "SELECT * FROM queued_submissions WHERE idempotency_key = ?",
    )
      .get(key);
    if (existing) {
      return { record: mapQueueRow(existing), deduplicated: true };
    }
    const now = Date.now();
    const id = randomUUID();
    const maxPosRow = this.prepareCached(
      "SELECT COALESCE(MAX(position), -1) AS max_pos FROM queued_submissions WHERE thread_id = ?",
    )
      .get(threadId);
    const nextPos = Number(maxPosRow?.max_pos ?? -1) + 1;
    const normalizedMode = mode === "steer" ? "steer" : "queue";
    this.prepareCached(
        `INSERT INTO queued_submissions
          (id, thread_id, idempotency_key, payload_json, mode, position, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(id, threadId, key, JSON.stringify(payload ?? {}), normalizedMode, nextPos, now, now);
    const created = this.prepareCached("SELECT * FROM queued_submissions WHERE id = ?").get(id);
    return { record: mapQueueRow(created), deduplicated: false };
  }

  listQueuedSubmissions({ threadId = null, includeDone = false } = {}) {
    const clauses = [];
    const args = [];
    if (threadId) {
      clauses.push("thread_id = ?");
      args.push(threadId);
    }
    if (!includeDone) {
      clauses.push("status IN ('pending', 'dispatching')");
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.prepareCached(
      `SELECT * FROM queued_submissions ${where} ORDER BY position ASC, created_at ASC`,
    )
      .all(...args);
    return rows.map(mapQueueRow);
  }

  claimNextQueuedSubmission(threadId) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.prepareCached(
          `SELECT * FROM queued_submissions
           WHERE thread_id = ? AND status = 'pending'
           ORDER BY position ASC, created_at ASC
           LIMIT 1`,
        )
        .get(threadId);
      if (!row) {
        this.db.exec("COMMIT");
        return null;
      }
      const now = Date.now();
      this.prepareCached(
        "UPDATE queued_submissions SET status = 'dispatching', updated_at = ? WHERE id = ?",
      )
        .run(now, row.id);
      const updated = this.prepareCached("SELECT * FROM queued_submissions WHERE id = ?").get(row.id);
      this.db.exec("COMMIT");
      return mapQueueRow(updated);
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  markQueuedSubmission(id, status, errorMessage = null) {
    const now = Date.now();
    this.prepareCached(
        "UPDATE queued_submissions SET status = ?, error_message = ?, updated_at = ? WHERE id = ?",
      )
      .run(status, errorMessage, now, id);
    const row = this.prepareCached("SELECT * FROM queued_submissions WHERE id = ?").get(id);
    return row ? mapQueueRow(row) : null;
  }

  removeQueuedSubmission(id) {
    const res = this.prepareCached(
        "UPDATE queued_submissions SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending'",
      )
      .run(Date.now(), id);
    return Number(res.changes ?? 0) > 0;
  }

  recordPendingApproval({
    rawRequestId,
    threadId = null,
    runId = null,
    method,
    params = null,
    policyDecision = null,
    expiresAt = null,
  }) {
    const requestId = String(rawRequestId);
    const now = Date.now();
    this.prepareCached(
        `INSERT OR REPLACE INTO pending_approvals
          (request_id, raw_request_id_json, thread_id, run_id, method, params_json, policy_decision, status, resolution_json, resolved_by, created_at, resolved_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, NULL, ?)`,
      )
      .run(
        requestId,
        JSON.stringify(rawRequestId),
        threadId,
        runId,
        method,
        JSON.stringify(params ?? null),
        policyDecision,
        now,
        expiresAt,
      );
    return this.getApproval(requestId);
  }

  getApproval(requestId) {
    const row = this.prepareCached("SELECT * FROM pending_approvals WHERE request_id = ?")
      .get(String(requestId));
    return row ? mapApprovalRow(row) : null;
  }

  listPendingApprovals({ threadId = null } = {}) {
    if (threadId) {
      const rows = this.prepareCached(
          "SELECT * FROM pending_approvals WHERE status = 'pending' AND thread_id = ? ORDER BY created_at ASC",
        )
        .all(threadId);
      return rows.map(mapApprovalRow);
    }
    const rows = this.prepareCached(
      "SELECT * FROM pending_approvals WHERE status = 'pending' ORDER BY created_at ASC",
    )
      .all();
    return rows.map(mapApprovalRow);
  }

  listApprovalsByRun(runId) {
    const rows = this.prepareCached(
      "SELECT * FROM pending_approvals WHERE run_id = ? ORDER BY created_at ASC",
    )
      .all(runId);
    return rows.map(mapApprovalRow);
  }

  listRecentApprovals({ limit = 200 } = {}) {
    const clamped = Math.max(1, Math.min(Number(limit) || 200, 1000));
    const rows = this.prepareCached(
      "SELECT * FROM pending_approvals ORDER BY created_at DESC LIMIT ?",
    )
      .all(clamped);
    return rows.map(mapApprovalRow);
  }

  /**
   * Atomic single-winner approval lock: only the first caller flips `pending` -> `resolved`.
   */
  resolveApprovalAtomic(requestId, resolution, resolvedBy = "client") {
    const key = String(requestId);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db
        .prepare("SELECT * FROM pending_approvals WHERE request_id = ?")
        .get(key);
      if (!existing || existing.status !== "pending") {
        this.db.exec("COMMIT");
        return { won: false, record: existing ? mapApprovalRow(existing) : null };
      }
      const now = Date.now();
      this.db
        .prepare(
          `UPDATE pending_approvals
           SET status = 'resolved', resolution_json = ?, resolved_by = ?, resolved_at = ?
           WHERE request_id = ? AND status = 'pending'`,
        )
        .run(JSON.stringify(resolution ?? null), resolvedBy, now, key);
      const updated = this.db
        .prepare("SELECT * FROM pending_approvals WHERE request_id = ?")
        .get(key);
      this.db.exec("COMMIT");
      return { won: true, record: mapApprovalRow(updated) };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  markApprovalExternallyResolved(requestId) {
    const key = String(requestId);
    this.db
      .prepare(
        `UPDATE pending_approvals
         SET status = 'resolved', resolved_by = COALESCE(resolved_by, 'upstream'), resolved_at = COALESCE(resolved_at, ?)
         WHERE request_id = ? AND status = 'pending'`,
      )
      .run(Date.now(), key);
    return this.getApproval(key);
  }

  // --- Triggers (P7) ---

  createTrigger({
    triggerId = randomUUID(),
    name,
    kind,
    spec,
    threadStrategy = "new_thread",
    targetThreadId = null,
    cwd = null,
    promptTemplate,
    sandboxProfile = "read-only",
    budget = { maxWallClockMs: 300_000, maxTotalTokens: 120_000, maxTurns: 10 },
    enabled = true,
    nextRunAt = null,
  }) {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO triggers
          (trigger_id, name, kind, spec_json, thread_strategy, target_thread_id, cwd, prompt_template, sandbox_profile, budget_json, enabled, last_run_at, next_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      )
      .run(
        triggerId,
        name,
        kind,
        JSON.stringify(spec ?? {}),
        threadStrategy,
        targetThreadId,
        cwd,
        promptTemplate,
        sandboxProfile,
        JSON.stringify(budget ?? {}),
        enabled ? 1 : 0,
        nextRunAt,
        now,
        now,
      );
    return this.getTrigger(triggerId);
  }

  getTrigger(triggerId) {
    const row = this.db.prepare("SELECT * FROM triggers WHERE trigger_id = ?").get(triggerId);
    return row ? mapTriggerRow(row) : null;
  }

  listTriggers({ enabledOnly = false } = {}) {
    const rows = enabledOnly
      ? this.db.prepare("SELECT * FROM triggers WHERE enabled = 1 ORDER BY created_at ASC").all()
      : this.db.prepare("SELECT * FROM triggers ORDER BY created_at ASC").all();
    return rows.map(mapTriggerRow);
  }

  updateTrigger(triggerId, patch) {
    const current = this.getTrigger(triggerId);
    if (!current) return null;
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE triggers
         SET name = ?, spec_json = ?, thread_strategy = ?, target_thread_id = ?, cwd = ?,
             prompt_template = ?, sandbox_profile = ?, budget_json = ?, enabled = ?,
             last_run_at = ?, next_run_at = ?, updated_at = ?
         WHERE trigger_id = ?`,
      )
      .run(
        patch.name !== undefined ? patch.name : current.name,
        JSON.stringify(patch.spec !== undefined ? patch.spec : current.spec),
        patch.threadStrategy !== undefined ? patch.threadStrategy : current.threadStrategy,
        patch.targetThreadId !== undefined ? patch.targetThreadId : current.targetThreadId,
        patch.cwd !== undefined ? patch.cwd : current.cwd,
        patch.promptTemplate !== undefined ? patch.promptTemplate : current.promptTemplate,
        patch.sandboxProfile !== undefined ? patch.sandboxProfile : current.sandboxProfile,
        JSON.stringify(patch.budget !== undefined ? patch.budget : current.budget),
        (patch.enabled !== undefined ? patch.enabled : current.enabled) ? 1 : 0,
        patch.lastRunAt !== undefined ? patch.lastRunAt : current.lastRunAt,
        patch.nextRunAt !== undefined ? patch.nextRunAt : current.nextRunAt,
        now,
        triggerId,
      );
    return this.getTrigger(triggerId);
  }

  deleteTrigger(triggerId) {
    const res = this.db.prepare("DELETE FROM triggers WHERE trigger_id = ?").run(triggerId);
    return Number(res.changes ?? 0) > 0;
  }

  // --- Policy Rules (P7) ---

  upsertPolicyRule({
    ruleId = randomUUID(),
    name,
    scope = "all",
    method = "*",
    cwdPrefix = null,
    commandRegex = null,
    action = "ask",
    priority = 100,
    enabled = true,
  }) {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO policy_rules
          (rule_id, name, scope, method, cwd_prefix, command_regex, action, priority, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT created_at FROM policy_rules WHERE rule_id = ?), ?), ?)`,
      )
      .run(
        ruleId,
        name,
        scope,
        method,
        cwdPrefix,
        commandRegex,
        action,
        priority,
        enabled ? 1 : 0,
        ruleId,
        now,
        now,
      );
    const row = this.db.prepare("SELECT * FROM policy_rules WHERE rule_id = ?").get(ruleId);
    return row ? mapPolicyRuleRow(row) : null;
  }

  listPolicyRules({ enabledOnly = false } = {}) {
    const rows = enabledOnly
      ? this.db
          .prepare("SELECT * FROM policy_rules WHERE enabled = 1 ORDER BY priority ASC, created_at ASC")
          .all()
      : this.db
          .prepare("SELECT * FROM policy_rules ORDER BY priority ASC, created_at ASC")
          .all();
    return rows.map(mapPolicyRuleRow);
  }

  deletePolicyRule(ruleId) {
    const res = this.db.prepare("DELETE FROM policy_rules WHERE rule_id = ?").run(ruleId);
    return Number(res.changes ?? 0) > 0;
  }

  // --- Episodes & Evolution Candidates (P7 MCP seam + P8 foundation) ---

  recordEpisode({
    episodeId = randomUUID(),
    runId,
    threadId,
    cwd = null,
    intentSummary,
    toolCount = 0,
    retryCount = 0,
    approvalCount = 0,
    compacted = false,
    diffFilesCount = 0,
    outcome = "unknown",
    frictionTags = [],
    evidenceGaps = [],
    createdAt = Date.now(),
  }) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO episodes
            (episode_id, run_id, thread_id, cwd, intent_summary, tool_count, retry_count, approval_count, compacted, diff_files_count, outcome, friction_tags_json, evidence_gaps_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          episodeId,
          runId,
          threadId,
          cwd,
          intentSummary,
          toolCount,
          retryCount,
          approvalCount,
          compacted ? 1 : 0,
          diffFilesCount,
          outcome,
          JSON.stringify(frictionTags),
          JSON.stringify(evidenceGaps),
          createdAt,
        );
      this.db.prepare("DELETE FROM episodes_fts WHERE episode_id = ?").run(episodeId);
      this.db
        .prepare(
          "INSERT INTO episodes_fts (episode_id, intent_summary, friction_tags, cwd) VALUES (?, ?, ?, ?)",
        )
        .run(episodeId, intentSummary, frictionTags.join(" "), cwd || "");
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    const row = this.db.prepare("SELECT * FROM episodes WHERE episode_id = ?").get(episodeId);
    return row ? mapEpisodeRow(row) : null;
  }

  searchEpisodes({ query = "", cwd = null, limit = 20 } = {}) {
    const clamped = Math.max(1, Math.min(Number(limit) || 20, 100));
    const trimmed = String(query || "").trim();
    if (!trimmed) {
      const rows = cwd
        ? this.db
            .prepare("SELECT * FROM episodes WHERE cwd = ? ORDER BY created_at DESC LIMIT ?")
            .all(cwd, clamped)
        : this.db
            .prepare("SELECT * FROM episodes ORDER BY created_at DESC LIMIT ?")
            .all(clamped);
      return rows.map(mapEpisodeRow);
    }
    // Sanitize FTS5 query into safe quoted tokens so user punctuation never throws syntax errors
    const safeTokens = trimmed
      .split(/\s+/)
      .filter(Boolean)
      .map((tok) => `"${tok.replace(/"/g, '""')}"`);
    const ftsQuery = safeTokens.join(" ");
    const rows = cwd
      ? this.db
          .prepare(
            `SELECT e.* FROM episodes e
             JOIN episodes_fts f ON e.episode_id = f.episode_id
             WHERE episodes_fts MATCH ? AND e.cwd = ?
             ORDER BY e.created_at DESC
             LIMIT ?`,
          )
          .all(ftsQuery, cwd, clamped)
      : this.db
          .prepare(
            `SELECT e.* FROM episodes e
             JOIN episodes_fts f ON e.episode_id = f.episode_id
             WHERE episodes_fts MATCH ?
             ORDER BY e.created_at DESC
             LIMIT ?`,
          )
          .all(ftsQuery, clamped);
    return rows.map(mapEpisodeRow);
  }

  createEvolutionCandidate({
    candidateId = randomUUID(),
    kind,
    sourceEpisodeIds = [],
    targetPath,
    diffOrContent,
    evalScore = null,
  }) {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO evolution_candidates
          (candidate_id, kind, source_episode_ids_json, target_path, diff_or_content, eval_score_json, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
      )
      .run(
        candidateId,
        kind,
        JSON.stringify(sourceEpisodeIds),
        targetPath,
        diffOrContent,
        evalScore ? JSON.stringify(evalScore) : null,
        now,
        now,
      );
    const row = this.db
      .prepare("SELECT * FROM evolution_candidates WHERE candidate_id = ?")
      .get(candidateId);
    return row ? mapCandidateRow(row) : null;
  }

  listEvolutionCandidates({ status = null } = {}) {
    const rows = status
      ? this.db
          .prepare("SELECT * FROM evolution_candidates WHERE status = ? ORDER BY created_at DESC")
          .all(status)
      : this.db
          .prepare("SELECT * FROM evolution_candidates ORDER BY created_at DESC")
          .all();
    return rows.map(mapCandidateRow);
  }

  getEvolutionCandidate(candidateId) {
    const row = this.db
      .prepare("SELECT * FROM evolution_candidates WHERE candidate_id = ?")
      .get(candidateId);
    return row ? mapCandidateRow(row) : null;
  }

  updateEvolutionCandidate(candidateId, patch) {
    const current = this.getEvolutionCandidate(candidateId);
    if (!current) return null;
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE evolution_candidates
         SET status = ?, eval_score_json = ?, diff_or_content = ?, updated_at = ?
         WHERE candidate_id = ?`,
      )
      .run(
        patch.status !== undefined ? patch.status : current.status,
        patch.evalScore !== undefined
          ? patch.evalScore
            ? JSON.stringify(patch.evalScore)
            : null
          : current.evalScore
            ? JSON.stringify(current.evalScore)
            : null,
        patch.diffOrContent !== undefined ? patch.diffOrContent : current.diffOrContent,
        now,
        candidateId,
      );
    return this.getEvolutionCandidate(candidateId);
  }

  // --- Channels & Session Routing (P9) ---

  upsertChannel({ channelId = randomUUID(), name, kind, config = {}, enabled = true }) {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO channels
          (channel_id, name, kind, config_json, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, COALESCE((SELECT created_at FROM channels WHERE channel_id = ?), ?), ?)`,
      )
      .run(
        channelId,
        name,
        kind,
        JSON.stringify(config ?? {}),
        enabled ? 1 : 0,
        channelId,
        now,
        now,
      );
    return this.getChannel(channelId);
  }

  getChannel(channelId) {
    const row = this.db.prepare("SELECT * FROM channels WHERE channel_id = ?").get(channelId);
    return row ? mapChannelRow(row) : null;
  }

  listChannels({ enabledOnly = false } = {}) {
    const rows = enabledOnly
      ? this.db.prepare("SELECT * FROM channels WHERE enabled = 1 ORDER BY created_at ASC").all()
      : this.db.prepare("SELECT * FROM channels ORDER BY created_at ASC").all();
    return rows.map(mapChannelRow);
  }

  deleteChannel(channelId) {
    const res = this.db.prepare("DELETE FROM channels WHERE channel_id = ?").run(channelId);
    return Number(res.changes ?? 0) > 0;
  }

  getChannelRoute(sessionKey) {
    const row = this.db
      .prepare("SELECT * FROM channel_routes WHERE session_key = ?")
      .get(sessionKey);
    return row ? mapChannelRouteRow(row) : null;
  }

  upsertChannelRoute({ sessionKey, channelId, threadId }) {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO channel_routes
          (session_key, channel_id, thread_id, created_at, updated_at)
         VALUES (?, ?, ?, COALESCE((SELECT created_at FROM channel_routes WHERE session_key = ?), ?), ?)`,
      )
      .run(sessionKey, channelId, threadId, sessionKey, now, now);
    return this.getChannelRoute(sessionKey);
  }

  createCheckpoint({
    checkpointId = `ckpt-${randomUUID()}`,
    threadId,
    turnId = null,
    repoRoot,
    cwd,
    treeSha,
    headSha = null,
    branch = null,
    kind = "pre_turn",
    label = null,
    isShadow = false,
    refName = null,
  }) {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO turn_checkpoints
          (checkpoint_id, thread_id, turn_id, repo_root, cwd, tree_sha, head_sha, branch, kind, label, is_shadow, ref_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        checkpointId,
        threadId,
        turnId,
        repoRoot,
        cwd,
        treeSha,
        headSha,
        branch,
        kind,
        label,
        isShadow ? 1 : 0,
        refName,
        now,
      );
    return this.getCheckpoint(checkpointId);
  }

  bindCheckpointTurn(checkpointId, turnId) {
    this.db
      .prepare("UPDATE turn_checkpoints SET turn_id = ? WHERE checkpoint_id = ?")
      .run(turnId, checkpointId);
    return this.getCheckpoint(checkpointId);
  }

  getCheckpoint(checkpointId) {
    const row = this.db
      .prepare("SELECT * FROM turn_checkpoints WHERE checkpoint_id = ?")
      .get(checkpointId);
    return row ? mapCheckpointRow(row) : null;
  }

  getLatestPostTurnCheckpoint(threadId, turnId) {
    if (!threadId || !turnId) return null;
    const row = this.db
      .prepare(
        "SELECT * FROM turn_checkpoints WHERE thread_id = ? AND turn_id = ? AND kind = 'post_turn' ORDER BY created_at DESC LIMIT 1",
      )
      .get(threadId, turnId);
    return row ? mapCheckpointRow(row) : null;
  }

  deleteCheckpoint(checkpointId) {
    if (!checkpointId) return false;
    const res = this.db
      .prepare("DELETE FROM turn_checkpoints WHERE checkpoint_id = ?")
      .run(checkpointId);
    return Number(res.changes ?? 0) > 0;
  }

  listCheckpoints({ threadId = null, limit = 100 } = {}) {
    const clamped = Math.max(1, Math.min(Number(limit) || 100, 500));
    const rows = threadId
      ? this.db
          .prepare(
            "SELECT * FROM turn_checkpoints WHERE thread_id = ? ORDER BY created_at DESC LIMIT ?",
          )
          .all(threadId, clamped)
      : this.db
          .prepare("SELECT * FROM turn_checkpoints ORDER BY created_at DESC LIMIT ?")
          .all(clamped);
    return rows.map(mapCheckpointRow);
  }

  listRecentRuns({ limit = 500 } = {}) {
    const clamped = Math.max(1, Math.min(Number(limit) || 500, 2000));
    const rows = this.prepareCached("SELECT * FROM runs ORDER BY started_at DESC LIMIT ?")
      .all(clamped);
    return rows.map(mapRunRow);
  }

  listRuns({ triggerId = null, threadId = null, status = null, limit = 100 } = {}) {
    const clamped = Math.max(1, Math.min(Number(limit) || 100, 500));
    const clauses = [];
    const values = [];
    if (triggerId) {
      clauses.push("trigger_id = ?");
      values.push(triggerId);
    }
    if (threadId) {
      clauses.push("thread_id = ?");
      values.push(threadId);
    }
    if (status) {
      clauses.push("status = ?");
      values.push(status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.prepareCached(`SELECT * FROM runs ${where} ORDER BY started_at DESC LIMIT ?`)
      .all(...values, clamped);
    return rows.map(mapRunRow);
  }

  listEventsLatest({ limit = 100, threadId = null, source = null, kind = null } = {}) {
    const clamped = Math.max(1, Math.min(Number(limit) || 100, 500));
    const clauses = [];
    const values = [];
    if (threadId) {
      clauses.push("thread_id = ?");
      values.push(threadId);
    }
    if (source) {
      clauses.push("source = ?");
      values.push(source);
    }
    if (kind) {
      clauses.push("kind = ?");
      values.push(kind);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.prepareCached(`SELECT * FROM events ${where} ORDER BY seq DESC LIMIT ?`)
      .all(...values, clamped);
    return rows.map(mapEventRow);
  }

  upsertThreadCwd(threadId, cwd, updatedAt = Date.now()) {
    if (typeof threadId !== "string" || !threadId || typeof cwd !== "string" || !cwd.trim()) {
      return;
    }
    this.prepareCached(
        `INSERT INTO thread_context (thread_id, cwd, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           cwd = excluded.cwd,
           updated_at = excluded.updated_at`,
      )
      .run(threadId, cwd.trim(), updatedAt);
  }

  getThreadCwd(threadId) {
    if (typeof threadId !== "string" || !threadId) return null;
    const row = this.prepareCached("SELECT cwd FROM thread_context WHERE thread_id = ?")
      .get(threadId);
    return row ? String(row.cwd) : null;
  }

  loadThreadCwds(limit = 5000) {
    const clamped = Math.max(1, Math.min(Number(limit) || 5000, 20000));
    const rows = this.prepareCached(
      "SELECT thread_id, cwd FROM thread_context ORDER BY updated_at DESC LIMIT ?",
    )
      .all(clamped);
    const map = new Map();
    for (const row of rows) {
      map.set(String(row.thread_id), String(row.cwd));
    }
    return map;
  }

  getSetting(key, fallback = null) {
    if (typeof key !== "string" || !key) return fallback;
    const row = this.prepareCached("SELECT value_json FROM gateway_settings WHERE key = ?")
      .get(key);
    if (!row) return fallback;
    try {
      return JSON.parse(String(row.value_json));
    } catch {
      return fallback;
    }
  }

  setSetting(key, value, updatedAt = Date.now()) {
    if (typeof key !== "string" || !key) {
      throw new Error("Setting key must be a non-empty string");
    }
    this.prepareCached(
        `INSERT INTO gateway_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), updatedAt);
  }

  deleteSetting(key) {
    if (typeof key !== "string" || !key) return false;
    const info = this.prepareCached("DELETE FROM gateway_settings WHERE key = ?").run(key);
    return Number(info?.changes ?? 0) > 0;
  }

  /** Settings whose key starts with `prefix` (literal and case-sensitive), ordered by key; unparsable rows are skipped. */
  listSettingsByPrefix(prefix) {
    if (typeof prefix !== "string" || !prefix) return [];
    const pattern = `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = this.prepareCached(
      "SELECT key, value_json, updated_at FROM gateway_settings WHERE key LIKE ? ESCAPE '\\' ORDER BY key",
    ).all(pattern);
    const out = [];
    for (const row of rows) {
      const key = String(row.key);
      // SQLite LIKE ignores ASCII case; keep the prefix match exact.
      if (!key.startsWith(prefix)) continue;
      try {
        out.push({ key, value: JSON.parse(String(row.value_json)), updatedAt: Number(row.updated_at) });
      } catch {
        // skip rows that are not valid JSON
      }
    }
    return out;
  }
}
