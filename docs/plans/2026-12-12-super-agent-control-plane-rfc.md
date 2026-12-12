# Super-Agent Control Plane Architecture RFC (P6–P9)

- **Status**: Completed (P6–P9 Implemented & Verified)
- **Date**: 2026-12-12
- **Target Repository**: `/Users/adisonlau/codex-web`
- **Verified Local Baseline**:
  - Local CLI binary: `codex-cli 0.177.1` (`/Users/adisonlau/.nvm/versions/node/v24.22.1/bin/codex`)
  - Managed Daemon binary: `codex-cli 0.177.3` (`/Users/adisonlau/.local/share/codex/packages/app-server-daemon/current/bin/codex`)
  - Managed Daemon control socket: `/Users/adisonlau/.local/share/codex/app-server-control/app-server-control.sock` (WebSocket over Unix Domain Socket: `ws+unix://<socketPath>:/`)
  - Node.js runtime: `v24.22.1` (built-in `node:sqlite` `DatabaseSync` with WAL & FTS5)

---

## 1. Problem Statement & First-Principles Diagnosis

### 1.1 Primary-Source Findings (Verified 2026-12-12)
1. **Stateless Byte-Pipe Backend (`server.mjs`)**: Previously `server.mjs` was a 160-line static server + 1:1 WebSocket byte-pipe. Queues, live stream buffers, and approval state lived solely in browser memory; closing a tab dropped queues, stranded approvals, broke multi-tab consistency, and prevented background autonomy.
2. **Real Version Split (`0.177.1` vs `0.177.3`)**: `codex app-server daemon version` confirmed a managed `0.177.3` daemon already running on the local Unix socket, whereas `server.mjs` and `start.sh` independently spawned an orphaned `0.177.1` CLI child process on `ws://127.0.0.1:8099` without `--ws-auth`.
3. **Direct UI-to-Raw-RPC Coupling**: Browser clients depended directly on 40+ Codex JSON-RPC methods with no server-side anti-corruption layer, capability probing, or upgrade contract gate.

### 1.2 Reference Synthesis (Deep, Not Big)
- **OpenClaw**: Single-authority Gateway control plane, monotonic `seq` event replay, idempotency keys, multi-client fanout, and clean decoupling from execution harnesses. *(Explicit non-goal: re-implementing 20+ IM platform SDKs.)*
- **Deep Agents Harness & Better Harness**: Composable policy/guardrail interception and evidence-bounded `Task Episode` telemetry. *(Explicit non-goal: re-implementing Codex's own agent reasoning loop or sandbox.)*
- **Hermes Agent**: Closed-loop learning (`Episode` → procedural `SKILL.md` distillation), durable scheduled autonomy, and FTS5 cross-session search. *(Explicit non-goal: building a duplicate vector memory DB when `ai-memory` and Codex native stores already exist.)*

### 1.3 Five Irreducible Primitives
1. **Kernel**: Managed `codex app-server daemon` (replaceable, never forked, freely upgradeable).
2. **Control Plane**: `codex-gateway` (single source of truth for events, runs, queues, approvals, and multi-tab sync).
3. **Trigger & Budget Bus**: Cron / `fs/changed` / signed Webhook triggers with hard gateway-enforced token/turn/wall-clock circuit breakers.
4. **Policy & Guardrail Layer**: Deterministic rule evaluation outside the LLM for approval routing and blast-radius limits.
5. **Evolution Loop**: Evidence-backed `Episode` extraction → candidate `SKILL.md` / policy / `ai-memory` proposals with explicit verification/approval before disk write.

---

## 2. Upgrade-Survival Guarantee (How Features Are Mounted)

Updating the agent (`codex update`, `npm i -g @openai/codex`, or `codex app-server daemon update`) replaces **only** the Codex binary package (`node_modules/@openai/codex` and `~/.local/share/codex/packages/app-server-daemon/`). All Super-Agent capabilities are strictly mounted outside the Codex binary via **three update-immune seams**:

| Seam | Storage / Registration Location | Upgrade Resilience | Hosted Capabilities |
|---|---|---|---|
| **A. Sidecar Control Plane** | `/Users/adisonlau/codex-web/server/` + `~/.local/share/codex-web/gateway.db` | Physically isolated from `$CODEX_HOME` and Codex binaries; protected by `AgentEnginePort` + `CapabilityManifest` + `verify:contract` | Managed daemon attachment, WAL event log, multi-tab sync, server-side queue, approval lock, triggers, budget guard |
| **B. Standard MCP & Hooks** | Registered in `~/.local/share/codex/config.toml` & `hooks.json` | Open protocols independent of Codex internal refactors | Gateway local MCP (`codex-web-control`), `ai-memory`, `cua-driver`, deterministic lifecycle hooks |
| **C. Standard `SKILL.md` & Durable Memory** | `~/.local/share/codex/skills/` & `ai-memory` | Pure Markdown & cross-harness durable store; survives upgrades and engine swaps | Distilled workflows, domain playbooks, project learnings |

---

## 3. System Topology & Upstream Resolution

```text
  [Web SPA Tabs]    [CLI / Remote / Webhook]    [Cron / fs.watch Triggers]
         \                     |                           /
          +--------------------+--------------------------+
                               v
  ==========================================================================
  |                  codex-gateway (Control Plane, Sidecar)                |
  |  - /ws          : Backward-compatible multiplexed JSON-RPC + fanout    |
  |  - /gw          : Structured seq-replay & gateway control WebSocket    |
  |  - /api/gateway : Status, capabilities, event replay, queue, approvals |
  |  - Store        : SQLite WAL (~/.local/share/codex-web/gateway.db)     |
  |  - Core         : Run tracker, durable queue drainer, approval mutex   |
  |  - Port         : AgentEnginePort + CapabilityManifest + CodexV2Adapter|
  ==========================================================================
                               |
          Preferred: ws+unix://<managed-daemon-control.sock>:/ (0.177.3+)
          Fallback : managed/CLI binary --listen ws://127.0.0.1:<port>
                     --ws-auth capability-token --ws-token-file <0600 file>
                               v
  ==========================================================================
  |               Codex App-Server Daemon (Upgradeable Kernel)             |
  ==========================================================================
```

### Upstream Resolution Order (`server/daemon-resolver.mjs`)
1. Execute `codex app-server daemon version` (bounded timeout).
2. If `status === "running"` and `socketPath` exists (and `CODEX_GATEWAY_MODE !== "spawn"`):
   - Connect directly via `ws+unix://${socketPath}:/` — eliminates `0.177.1` vs `0.177.3` split and shares state seamlessly with CLI/Desktop sessions.
3. Otherwise (daemon unavailable or explicit `spawn` mode):
   - Prefer `managedCodexPath` if executable, else `codex` in `PATH`.
   - Generate an ephemeral 256-bit random capability token written to a `0600` temp file, spawn `<bin> app-server --listen ws://127.0.0.1:<port> --ws-auth capability-token --ws-token-file <file>`, and connect with `Authorization: Bearer <token>`.
4. On upstream disconnect/restart (e.g., `codex app-server daemon restart` or `daemon update`), `CodexV2Adapter` re-resolves upstream and reconnects with bounded exponential backoff, automatically re-probing `CapabilityManifest`.

---

## 4. Canonical SQLite WAL Schema DDL

Database path: `~/.local/share/codex-web/gateway.db` (overridable via `CODEX_WEB_DB_PATH`).
Pragmas enforced on open:
- `PRAGMA journal_mode = WAL;`
- `PRAGMA synchronous = NORMAL;`
- `PRAGMA foreign_keys = ON;`
- `PRAGMA busy_timeout = 5000;`

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

-- 1. Single-source-of-truth append-only event stream for seq-based replay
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

-- 2. First-class execution runs (interactive turns & autonomous background runs)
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

-- 3. Durable server-side submission queue (survives browser close & reconnects)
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

-- 4. Server-side approval arbitration mutex (prevents multi-tab double-resolve races)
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

-- 5. Autonomous triggers (P7: Cron / fs.watch / signed local webhook)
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

-- 6. Evidence-bounded execution episodes (P8: Closed-loop evolution input)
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

-- 7. Gated evolution candidates (P8: never auto-written without verification/approval)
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
```

---

## 5. Canonical TypeScript Interfaces (`server/types.d.mts`)

```ts
export type UpstreamMode = "managed-daemon" | "spawned-fallback";

export interface UpstreamRuntimeInfo {
  mode: UpstreamMode;
  endpoint: string;
  binaryPath: string;
  cliVersion: string | null;
  appServerVersion: string | null;
  versionSkew: boolean;
  socketPath: string | null;
}

export interface CapabilityDegradation {
  feature: string;
  preferredMethod: string;
  available: boolean;
  fallbackBehavior: string;
}

export interface CapabilityManifest {
  engine: "codex-v2";
  appServerVersion: string | null;
  cliVersion: string | null;
  userAgent: string | null;
  probedAt: number;
  clientMethods: string[];
  serverNotifications: string[];
  serverRequests: string[];
  features: {
    turnSteer: boolean;
    threadInjectItems: boolean;
    threadRevert: boolean;
    threadGoals: boolean;
    threadSections: boolean;
    threadAttachments: boolean;
    dynamicTools: boolean;
    fsWatch: boolean;
    permissionsApproval: boolean;
    mcpElicitation: boolean;
    reviewStart: boolean;
    accountUsage: boolean;
  };
  degradations: CapabilityDegradation[];
}

export interface EngineStatusSnapshot {
  state: "disconnected" | "connecting" | "ready" | "reconnecting" | "error";
  runtime: UpstreamRuntimeInfo | null;
  initResult: Record<string, unknown> | null;
  capabilities: CapabilityManifest | null;
  reconnectAttempts: number;
  lastError: string | null;
}

export interface AgentEnginePort {
  start(): Promise<void>;
  stop(): Promise<void>;
  getStatus(): EngineStatusSnapshot;
  getInitResult(): Record<string, unknown> | null;
  getCapabilities(): CapabilityManifest | null;
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
  notify(method: string, params?: unknown): void;
  respondToServerRequest(
    requestId: string | number,
    result?: unknown,
    error?: { code: number; message: string; data?: unknown },
  ): void;
  onNotification(handler: (method: string, params: unknown) => void): () => void;
  onServerRequest(handler: (requestId: string | number, method: string, params: unknown) => void): () => void;
  onStatusChange(handler: (status: EngineStatusSnapshot) => void): () => void;
}

export interface GatewayEvent {
  seq: number;
  threadId: string | null;
  runId: string | null;
  source: "upstream" | "gateway" | "client" | "trigger";
  kind: string;
  payload: unknown;
  createdAt: number;
}

export interface QueuedSubmissionRecord {
  id: string;
  threadId: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  mode: "queue" | "steer";
  position: number;
  status: "pending" | "dispatching" | "dispatched" | "cancelled" | "failed";
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PendingApprovalRecord {
  requestId: string;
  rawRequestId: string | number;
  threadId: string | null;
  runId: string | null;
  method: string;
  params: unknown;
  policyDecision: string | null;
  status: "pending" | "resolved" | "expired" | "cancelled";
  resolution: unknown | null;
  resolvedBy: string | null;
  createdAt: number;
  resolvedAt: number | null;
  expiresAt: number | null;
}
```

---

## 6. Gateway Endpoints & Wire Protocol

### 6.1 Backward-Compatible `/ws` (Zero-Breakage Frontend Multiplexing)
- Existing `CodexClient` connects to `/ws` without any required change.
- Gateway absorbs client `initialize` / `initialized` and replies immediately with the single shared upstream's cached `InitializeResponse`.
- Client JSON-RPC requests are ID-remapped to the shared upstream connection and responses routed back to the originating tab.
- Upstream notifications are persisted to SQLite WAL (`events`) and fanned out to **all** connected tabs.
- Upstream `ServerRequest` approvals are persisted to `pending_approvals` and broadcast to all tabs. The first client response wins atomically; Gateway forwards it upstream and broadcasts `serverRequest/resolved` to every other tab.
- Gateway also accepts optional `gateway/*` control RPCs over `/ws` and `/gw`:
  - `gateway/status`
  - `gateway/capabilities`
  - `gateway/events/replay` (`{ afterSeq, threadId?, limit? }`)
  - `gateway/queue/enqueue` (`{ threadId, idempotencyKey, payload, mode? }`)
  - `gateway/queue/list` (`{ threadId? }`)
  - `gateway/queue/remove` (`{ id }`)
  - `gateway/approvals/list` (`{ threadId? }`)

### 6.2 Structured `/gw` WebSocket (Seq Replay & Multi-Client Sync)
- Connects via `/gw?afterSeq=<N>&threadId=<optional>`.
- Immediately pushes `gateway/hello` (`status`, `latestSeq`, `pendingApprovals`) followed by any missed `GatewayEvent` frames with `seq > afterSeq`.
- Receives live `{ type: "event", event: GatewayEvent }` frames thereafter and accepts `gateway/*` JSON-RPC control calls.

### 6.3 Local HTTP Control Plane API (Loopback + Origin-Guarded)
- `GET /healthz` — `{ status, upstreamState, mode, appServerVersion, cliVersion, versionSkew, latestSeq }`
- `GET /api/gateway/status` — full `EngineStatusSnapshot` + connected client count + DB stats
- `GET /api/gateway/capabilities` — live `CapabilityManifest`
- `GET /api/gateway/events?afterSeq=0&threadId=&limit=200` — incremental event replay
- `GET /api/gateway/queue?threadId=` / `POST /api/gateway/queue` / `DELETE /api/gateway/queue/:id`
- `GET /api/gateway/approvals?threadId=` / `POST /api/gateway/approvals/:id/resolve`

---

## 7. `npm run verify:contract` Specification (Upgrade Gate)

Run after any `codex` CLI or daemon update (`~2–3s` total):

1. **Binary Discovery**: Inspects both the managed daemon binary (`codex app-server daemon version` → `managedCodexPath`) and the `codex` CLI in `PATH` (deduplicated if identical).
2. **Live Schema Extraction**: Executes `<bin> app-server generate-json-schema --out <tmpDir>` per binary.
3. **Two-Tier Method & Schema Verification**:
   - **Required Core Contract (Fail = Exit 1)**:
     - Client requests (22): `initialize`, `model/list`, `config/read`, `config/value/write`, `config/batchWrite`, `config/mcpServer/reload`, `mcpServerStatus/list`, `skills/list`, `skills/config/write`, `account/rateLimits/read`, `thread/list`, `thread/loaded/list`, `thread/read`, `thread/start`, `thread/resume`, `thread/fork`, `thread/archive`, `thread/unarchive`, `thread/delete`, `thread/name/set`, `turn/start`, `turn/interrupt`.
     - Server notifications (11): `turn/started`, `turn/completed`, `item/started`, `item/completed`, `item/agentMessage/delta`, `item/commandExecution/outputDelta`, `thread/started`, `thread/status/changed`, `thread/tokenUsage/updated`, `serverRequest/resolved`, `error`.
     - Server requests (3): `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/tool/requestUserInput`.
     - Structural schema invariants: `CommandExecutionApprovalDecision` includes `"accept"` and `"decline"`; `FileUpdateChange` includes `path`, `kind`, `diff`.
   - **Optional / Degradable Methods (Missing = Warn + Degradation Matrix Entry, Exit 0)**:
     - `turn/steer`, `thread/inject_items`, `thread/revert`, `thread/compact/start`, `thread/shellCommand`, `thread/goal/get|set|clear`, `threadSection/list|create|update|delete`, `thread/section/move`, `thread/attachment/add|list|remove`, `review/start`, `fs/watch`, `account/usage/read`, `item/permissions/requestApproval`, `mcpServer/elicitation/request`.
4. **Actionable Output**: Prints per-binary pass/warn/fail summary and points directly to `server/codex-v2-adapter.mjs` if a required method/field drifts.

---

## 8. Phased Roadmap & External Verification Gates (P6–P9)

| Phase | Scope | External Verification Gate |
|---|---|---|
| **P6 (Active)** | `codex-gateway` Control Plane: managed daemon `ws+unix://` attachment (fixes `0.177.1` vs `0.177.3` split), `--ws-auth` fallback, SQLite WAL store, `AgentEnginePort` + `CapabilityManifest`, `/ws` multiplexing, multi-tab approval mutex, durable queue auto-drain, `/gw` `seq` replay, `npm run verify:contract` | 1. `npm run verify:contract` green on both `0.177.1` & `0.177.3`; 2. Chaos tests: 0 event loss across full disconnect/reconnect, 0-client queue auto-drain, multi-tab approval mutex single-winner; 3. All existing frontend unit tests + `npm run build` green. |
| **P7** | `PolicyEngine` (deterministic approval/sandbox guardrails), `TriggerEngine` (Cron + `fs/changed` + local signed Webhook), `BudgetGuard` (hard token/turn/wall-clock circuit breaker), and Gateway local MCP server (`codex-web-control`) | 1. Infinite-loop prompt terminated within 2s of hitting `maxTokens`/`maxTurns` with `status='budget_exceeded'`; 2. Headless Cron run completes with 0 browsers open and replays cleanly in Web UI. |
| **P8** | `EpisodeExtractor` + FTS5 search, `EvolutionDistiller` (`SKILL.md` / Policy / `ai-memory` candidates with evidence chains), minimal Evolution Inbox UI | 1. Zero unapproved disk writes to `SKILL.md` or policy; 2. Offline replay across 20+ real episodes demonstrates measurable reduction in tool retries or approval interruptions. |
| **P9** | Remote notification/approval channel adapter (macOS notification + Webhook/IM) + second engine adapter proof (`AgentEnginePort` for ACP / external CLI) | 1. Remote approval resolves pending card and syncs Web UI; 2. Swapping engine adapter reuses queue, triggers, episodes, and UI with zero business-logic edits. |
