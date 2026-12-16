import type { TurnCheckpoint } from "@/lib/checkpoints";
import type { MagpieGroupEntry, MagpieModelEntry } from "@/lib/magpie-models.generated";

export interface GatewayStatusResponse {
  status: string;
  appServerAlive: boolean;
  upstreamState: string;
  runtime?: {
    mode?: string | null;
    endpoint?: string | null;
    cliVersion?: string | null;
    appServerVersion?: string | null;
    versionSkew?: boolean;
  } | null;
  connectedClients?: { ws: number; gw: number };
  store?: {
    dbPath?: string;
    journalMode?: string;
    latestSeq?: number;
    eventCount?: number;
    activeRuns?: number;
    pendingQueueCount?: number;
    pendingApprovalsCount?: number;
  };
  defaultNewThreadModel?: string;
}

export interface GatewayCapabilitiesResponse {
  engine?: string;
  appServerVersion?: string | null;
  cliVersion?: string | null;
  clientMethods?: string[];
  serverNotifications?: string[];
  serverRequests?: string[];
  features?: Record<string, boolean>;
  degradations?: Array<{
    feature: string;
    preferredMethod: string;
    available: boolean;
    fallbackBehavior: string;
  }>;
}

export type EngineKind = "codex-v2" | "acp-stdio";

export interface GatewayEngineInfo {
  active: {
    engineKind: EngineKind;
    state: string;
    runtime?: {
      mode?: string | null;
      endpoint?: string | null;
      binaryPath?: string | null;
      cliVersion?: string | null;
      appServerVersion?: string | null;
      versionSkew?: boolean;
    } | null;
    lastError?: string | null;
  };
  configured: {
    engineKind: EngineKind;
    acpCommand: string;
    acpArgs: string[];
    acpEngineName: string;
    source: "default" | "env" | "store";
  };
  restartRequired: boolean;
  hotSwitchSupported: boolean;
  switched?: boolean;
}

export interface EngineConfigUpdatePayload {
  engineKind: EngineKind;
  acpCommand?: string;
  acpArgs?: string | string[];
  acpEngineName?: string;
  applyNow?: boolean;
}

export interface GatewayTelemetryResponse {
  generatedAt: number;
  runs: {
    total: number;
    completed: number;
    failed: number;
    interrupted: number;
    successRate: number | null;
  };
  tokens: {
    totalInputTokens: number;
    totalCachedInputTokens: number;
    totalOutputTokens: number;
    totalReasoningTokens: number;
    cacheHitRate: number | null;
  };
  episodes: {
    total: number;
    totalToolCalls: number;
    totalRetries: number;
    compactedEpisodes: number;
    retryRate: number | null;
    compactionRate: number | null;
    topFrictionTags: Array<{ tag: string; count: number }>;
  };
  approvals: {
    total: number;
    declinedCount: number;
    policyResolvedCount: number;
    declineRate: number | null;
  };
  evolution: {
    draft: number;
    verified: number;
    applied: number;
    rejected: number;
  };
}

export interface PolicyRuleRecord {
  ruleId: string;
  name: string;
  scope: "all" | "headless" | "interactive";
  method: string;
  cwdPrefix: string | null;
  commandRegex: string | null;
  action: "allow" | "deny" | "ask";
  priority: number;
  enabled: boolean;
  createdAt?: number;
}

export interface PolicyDryRunResult {
  input: {
    method: string;
    command: string;
    cwd: string;
    isHeadless: boolean;
    sandboxProfile: string;
  };
  decision: {
    action: "allow" | "deny" | "ask";
    ruleId: string;
    ruleName: string;
    reason: string;
  };
}

export interface DefaultBudgetConfig {
  enabled: boolean;
  maxTotalTokens: number | null;
  maxTurns: number | null;
  maxWallClockMs: number | null;
}

export interface GatewayEventItem {
  seq: number;
  threadId: string | null;
  runId: string | null;
  source: string;
  kind: string;
  payload: unknown;
  createdAt: number;
}

export interface GatewayRunRecord {
  runId: string;
  threadId: string;
  turnId: string | null;
  triggerId: string | null;
  status: string;
  startedAt: number;
  endedAt: number | null;
  exitReason: string | null;
}

export interface TriggerRecord {
  triggerId: string;
  name: string;
  kind: "cron" | "fs_watch" | "webhook";
  spec: Record<string, unknown>;
  promptTemplate: string;
  cwd: string | null;
  sandboxProfile: string;
  enabled: boolean;
  lastFiredAt?: number | null;
  createdAt?: number;
}

export interface ChannelRecord {
  channelId: string;
  name: string;
  kind: "macos" | "webhook" | "telegram" | "feishu";
  config: Record<string, unknown>;
  enabled: boolean;
  createdAt?: number;
}

export interface PendingApprovalItem {
  requestId: string;
  rawRequestId: string | number;
  threadId: string | null;
  runId: string | null;
  method: string;
  params: unknown;
  status: string;
  createdAt: number;
}

export interface QueuedSubmissionItem {
  id: string;
  threadId: string;
  idempotencyKey?: string | null;
  status: string;
  position: number;
  payload: Record<string, unknown>;
  createdAt: number;
  dispatchedAt?: number | null;
}

async function requestJson<T>(
  url: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: unknown;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const { method = "GET", body, signal } = options;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const resp = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
  const text = await resp.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }
  if (!resp.ok) {
    const errMsg =
      parsed && typeof parsed === "object" && "error" in parsed && typeof (parsed as { error?: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : `HTTP ${resp.status}`;
    throw new Error(errMsg);
  }
  return parsed as T;
}

export function fetchGatewayStatus(signal?: AbortSignal) {
  return requestJson<GatewayStatusResponse>("/api/gateway/status", { signal });
}

export function fetchGatewayCapabilities(signal?: AbortSignal) {
  return requestJson<GatewayCapabilitiesResponse>("/api/gateway/capabilities", { signal });
}

export function fetchGatewayEngine(signal?: AbortSignal) {
  return requestJson<GatewayEngineInfo>("/api/gateway/engine", { signal });
}

export function updateGatewayEngine(payload: EngineConfigUpdatePayload) {
  return requestJson<GatewayEngineInfo>("/api/gateway/engine", {
    method: "PUT",
    body: payload,
  });
}

export interface MagpieSyncConfig {
  version: number;
  enabled: boolean;
  /** Empty = auto-detect from ~/.config/magpie/gateway.json. */
  gatewayUrl: string;
  /** 0 = manual only. */
  intervalMinutes: number;
  defaultModel: string;
}

export interface MagpieSyncCatalog {
  models: MagpieModelEntry[];
  groups: MagpieGroupEntry[];
  syncedAt: number | null;
  added: string[];
  removed: string[];
}

export interface MagpieSyncLogEntry {
  at: number;
  kind: "migrate" | "config" | "sync" | "side_task";
  actor?: string;
  from?: string;
  changes?: { field: string; from: unknown; to: unknown }[];
  modelCount?: number;
  initial?: boolean;
  added?: string[];
  removed?: string[];
  /** side_task: default Tab completion / config intent models the catalog no longer lists. */
  missing?: string[];
  error?: string;
}

export interface MagpieSyncState {
  config: MagpieSyncConfig;
  defaults: MagpieSyncConfig;
  /** Address actually used (configured or auto-detected); "" when none. */
  gatewayUrl: string;
  catalog: MagpieSyncCatalog | null;
  status: {
    syncing: boolean;
    lastError: string | null;
    lastSyncAt: number | null;
    modelCount: number;
    defaultModelMissing: boolean;
    /** Model new threads actually get: the default, or a stand-in while the catalog does not list it. */
    effectiveDefaultModel?: string;
  };
  log: MagpieSyncLogEntry[];
}

export type MagpieSyncUpdatePayload = Partial<Omit<MagpieSyncConfig, "version">>;

export function fetchMagpieSync(signal?: AbortSignal) {
  return requestJson<MagpieSyncState>("/api/gateway/magpie-sync", { signal });
}

export function updateMagpieSync(payload: MagpieSyncUpdatePayload) {
  return requestJson<MagpieSyncState>("/api/gateway/magpie-sync", { method: "PUT", body: payload });
}

export function runMagpieSync() {
  return requestJson<MagpieSyncState>("/api/gateway/magpie-sync/run", { method: "POST" });
}

export function fetchGatewayTelemetry(signal?: AbortSignal) {
  return requestJson<GatewayTelemetryResponse>("/api/gateway/telemetry", { signal });
}

export function fetchPolicyRules(signal?: AbortSignal) {
  return requestJson<{ rules: PolicyRuleRecord[] }>("/api/gateway/policy", { signal });
}

export function upsertPolicyRule(rule: Partial<PolicyRuleRecord>) {
  return requestJson<{ rule: PolicyRuleRecord }>("/api/gateway/policy", { method: "POST", body: rule });
}

export function deletePolicyRule(ruleId: string) {
  return requestJson<{ deleted: boolean }>(`/api/gateway/policy/${encodeURIComponent(ruleId)}`, {
    method: "DELETE",
  });
}

export function dryRunPolicyRule(input: {
  method: string;
  command: string;
  cwd: string;
  isHeadless: boolean;
  sandboxProfile?: string;
}) {
  return requestJson<PolicyDryRunResult>("/api/gateway/policy/dry-run", {
    method: "POST",
    body: input,
  });
}

export function fetchDefaultBudget(signal?: AbortSignal) {
  return requestJson<{ budget: DefaultBudgetConfig }>("/api/gateway/budget", { signal });
}

export function updateDefaultBudget(budget: Partial<DefaultBudgetConfig>) {
  return requestJson<{ budget: DefaultBudgetConfig }>("/api/gateway/budget", {
    method: "PUT",
    body: budget,
  });
}

export function fetchLatestEvents(
  opts: { limit?: number; source?: string; threadId?: string } = {},
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({ latest: "1", limit: String(opts.limit ?? 80) });
  if (opts.source) params.set("source", opts.source);
  if (opts.threadId) params.set("threadId", opts.threadId);
  return requestJson<{ latestSeq: number; events: GatewayEventItem[] }>(
    `/api/gateway/events?${params.toString()}`,
    { signal },
  );
}

export function fetchTriggers(signal?: AbortSignal) {
  return requestJson<{ triggers: TriggerRecord[] }>("/api/gateway/triggers", { signal });
}

export function createTrigger(input: {
  name: string;
  kind: "cron" | "fs_watch" | "webhook";
  spec: Record<string, unknown>;
  promptTemplate: string;
  cwd?: string | null;
  sandboxProfile?: string;
  enabled?: boolean;
}) {
  return requestJson<{ trigger: TriggerRecord }>("/api/gateway/triggers", {
    method: "POST",
    body: input,
  });
}

export function updateTrigger(triggerId: string, patch: Partial<TriggerRecord>) {
  return requestJson<{ trigger: TriggerRecord }>(`/api/gateway/triggers/${encodeURIComponent(triggerId)}`, {
    method: "PATCH",
    body: patch,
  });
}

export function deleteTrigger(triggerId: string) {
  return requestJson<{ deleted: boolean }>(`/api/gateway/triggers/${encodeURIComponent(triggerId)}`, {
    method: "DELETE",
  });
}

export function fireTrigger(triggerId: string, event: Record<string, unknown> = {}) {
  return requestJson<Record<string, unknown>>(`/api/gateway/triggers/${encodeURIComponent(triggerId)}/fire`, {
    method: "POST",
    body: { event },
  });
}

export function fetchRuns(
  opts: { triggerId?: string; threadId?: string; status?: string; limit?: number } = {},
  signal?: AbortSignal,
) {
  const params = new URLSearchParams();
  if (opts.triggerId) params.set("triggerId", opts.triggerId);
  if (opts.threadId) params.set("threadId", opts.threadId);
  if (opts.status) params.set("status", opts.status);
  if (opts.limit) params.set("limit", String(opts.limit));
  const qs = params.toString();
  return requestJson<{ runs: GatewayRunRecord[] }>(`/api/gateway/runs${qs ? `?${qs}` : ""}`, { signal });
}

export function fetchChannels(signal?: AbortSignal) {
  return requestJson<{ channels: ChannelRecord[] }>("/api/gateway/channels", { signal });
}

export function upsertChannel(input: {
  channelId?: string;
  name: string;
  kind: "macos" | "webhook" | "telegram" | "feishu";
  config: Record<string, unknown>;
  enabled?: boolean;
}) {
  return requestJson<{ channel: ChannelRecord }>("/api/gateway/channels", {
    method: "POST",
    body: input,
  });
}

export function deleteChannel(channelId: string) {
  return requestJson<{ deleted: boolean }>(`/api/gateway/channels/${encodeURIComponent(channelId)}`, {
    method: "DELETE",
  });
}

export function testChannel(channelId: string) {
  return requestJson<{ channel: ChannelRecord; result: Record<string, unknown> }>(
    `/api/gateway/channels/${encodeURIComponent(channelId)}/test`,
    { method: "POST", body: {} },
  );
}

export function fetchPendingApprovals(signal?: AbortSignal) {
  return requestJson<{ items: PendingApprovalItem[] }>("/api/gateway/approvals", { signal });
}

export function resolvePendingApproval(requestId: string, decision: "accept" | "decline") {
  return requestJson<{ won: boolean }>(`/api/gateway/approvals/${encodeURIComponent(requestId)}/resolve`, {
    method: "POST",
    body: { result: { decision }, resolvedBy: "web-automation-ui" },
  });
}

export function fetchQueueItems(includeDone = false, signal?: AbortSignal) {
  return requestJson<{ items: QueuedSubmissionItem[] }>(
    `/api/gateway/queue${includeDone ? "?includeDone=1" : ""}`,
    { signal },
  );
}

export function deleteQueueItem(id: string) {
  return requestJson<{ removed: boolean }>(`/api/gateway/queue/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function fetchAllCheckpoints(limit = 50, signal?: AbortSignal) {
  return requestJson<{ checkpoints: TurnCheckpoint[] }>(
    `/api/gateway/checkpoints?limit=${encodeURIComponent(String(limit))}`,
    { signal },
  );
}

export interface ConfigIntentResult<T = Record<string, unknown>> {
  source: "llm" | "rules";
  summary: string;
  config: T;
}

export function parseConfigIntent<T = Record<string, unknown>>(input: {
  target: "policy" | "trigger" | "channel";
  text: string;
  defaultCwd?: string;
}) {
  return requestJson<ConfigIntentResult<T>>("/api/gateway/config-intent", {
    method: "POST",
    body: input,
  });
}

export interface MemoryHit {
  id?: string;
  path: string;
  title?: string;
  snippet?: string;
  workspace?: string;
  project?: string;
}

export interface MemoryStatusResponse {
  available: boolean;
  workspace?: string;
  project?: string;
  error?: string;
  pages_latest?: number;
  sessions?: number;
  observations?: number;
  [key: string]: unknown;
}

export interface MemoryPageContent {
  path: string;
  title?: string;
  body?: string;
  truncated?: boolean;
  total_chars?: number;
}

export function fetchMemoryStatus(signal?: AbortSignal) {
  return requestJson<MemoryStatusResponse>("/api/gateway/memory/status", { signal });
}

export function fetchMemoryRecent(limit = 20, pathPrefix?: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (pathPrefix) params.set("pathPrefix", pathPrefix);
  return requestJson<{ available: boolean; hits: MemoryHit[]; error?: string }>(
    `/api/gateway/memory/recent?${params.toString()}`,
    { signal },
  );
}

export function searchMemoryWiki(query: string, global = false, limit = 20, signal?: AbortSignal) {
  const params = new URLSearchParams({ q: query, limit: String(limit), global: global ? "1" : "0" });
  return requestJson<{ available: boolean; hits: MemoryHit[]; globalScopeHits?: MemoryHit[]; error?: string }>(
    `/api/gateway/memory/search?${params.toString()}`,
    { signal },
  );
}

export function readMemoryPage(path: string, workspace?: string, project?: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ path });
  if (workspace) params.set("workspace", workspace);
  if (project) params.set("project", project);
  return requestJson<{ available: boolean; page: MemoryPageContent }>(
    `/api/gateway/memory/page?${params.toString()}`,
    { signal },
  );
}

export function runMemoryLint() {
  return requestJson<{ available: boolean; report?: Record<string, unknown>; error?: string }>(
    "/api/gateway/memory/lint",
    { method: "POST", body: {} },
  );
}

export function injectMemoryPage(input: {
  threadId: string;
  path: string;
  workspace?: string;
  project?: string;
}) {
  return requestJson<{ injected: boolean; threadId: string; path: string; title: string; chars: number }>(
    "/api/gateway/memory/inject",
    { method: "POST", body: input },
  );
}

// ---- Bots (migrated from Grokbot; definitions live outside the repository) ----

export interface BotDependencies {
  ok: boolean;
  missing: string[];
}

/** Newest verification or skip of one bot automation; null when it never ran or skipped. */
export interface BotLastResult {
  status: "pass" | "fail" | "review" | "skipped";
  reason: string | null;
  at: number;
  runId: string | null;
  threadId: string | null;
  quiet: boolean;
}

export interface BotAutomationSummary {
  key: string;
  name: string;
  cron: string;
  timezone: string;
  guards: Record<string, unknown> | null;
  deliverable: Record<string, unknown> | null;
  triggerId: string;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastResult?: BotLastResult | null;
}

export interface BotSummary {
  id: string;
  name: string;
  cwd: string;
  sandbox: string;
  writableRoots: string[];
  effort: string;
  personaDelivery: string;
  personaChars: number;
  source: { personaSha256: string };
  requires: { paths: string[]; skills: string[]; mcp: string[] };
  budget: Record<string, unknown> | null;
  dependencies: BotDependencies;
  automations: BotAutomationSummary[];
}

export interface BotLoadErrorItem {
  id: string;
  dir: string;
  errors: string[];
}

export interface BotsResponse {
  rootExists: boolean;
  botsDir: string;
  bots: BotSummary[];
  errors: BotLoadErrorItem[];
  calendars: Array<{ market: string; years: string[] }>;
  warnings?: string[];
}

export interface BotReloadResponse {
  rootExists: boolean;
  bots: string[];
  errors: BotLoadErrorItem[];
  sync?: Record<string, unknown> | null;
}

export interface BotThreadResponse {
  threadId: string;
  botId: string;
  path: string;
}

export interface BotIndexAutomation {
  key: string;
  name: string;
  triggerId: string;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastResult: BotLastResult | null;
}

export interface BotIndexEntry {
  id: string;
  name: string;
  automations: BotIndexAutomation[];
}

/** Cheap navigation index (no engine calls on the server). */
export interface BotIndexResponse {
  rootExists: boolean;
  bots: BotIndexEntry[];
  errors: Array<{ id: string; errors: string[] }>;
  threadCounts: Record<string, number>;
}

export interface BotThreadEntry {
  threadId: string;
  botId: string;
  createdAt: number | null;
  blocked: boolean;
}

export interface BotDryRunPlan {
  cwd?: string;
  sandbox?: string;
  approvalPolicy?: string;
  config?: Record<string, unknown> | null;
  effort?: string | null;
  personaDelivery?: string;
  personaChars?: number;
  inputPrefixChars?: number;
  prompt?: string;
  deliverable?: Record<string, unknown> | null;
  budget?: Record<string, unknown> | null;
}

export interface BotDryRunResponse {
  ok: boolean;
  reason?: string;
  triggerId?: string;
  wouldSkip?: boolean;
  skipReason?: string | null;
  skipDetail?: Record<string, unknown> | null;
  plan?: BotDryRunPlan;
}

export interface BotRunResponse {
  skipped?: boolean;
  reason?: string;
  triggerId?: string;
  runId?: string;
  threadId?: string;
  [key: string]: unknown;
}

const botPath = (botId: string) => `/api/gateway/bots/${encodeURIComponent(botId)}`;

export function fetchBots(signal?: AbortSignal) {
  return requestJson<BotsResponse>("/api/gateway/bots", { signal });
}

export function reloadBots() {
  return requestJson<BotReloadResponse>("/api/gateway/bots/reload", { method: "POST" });
}

export function fetchBotIndex(signal?: AbortSignal) {
  return requestJson<BotIndexResponse>("/api/gateway/bots/index", { signal });
}

export function fetchAllBotThreads(signal?: AbortSignal) {
  return requestJson<{ threads: BotThreadEntry[] }>("/api/gateway/bots/threads", { signal });
}

export function fetchBotThreads(botId: string, signal?: AbortSignal) {
  return requestJson<{ botId: string; threads: BotThreadEntry[] }>(`${botPath(botId)}/threads`, { signal });
}

export function startBotThread(botId: string) {
  return requestJson<BotThreadResponse>(`${botPath(botId)}/threads`, { method: "POST" });
}

/** Plan only: guards are evaluated, nothing is started. */
export function dryRunBotAutomation(botId: string, automationKey: string) {
  return requestJson<BotDryRunResponse>(`${botPath(botId)}/run`, { method: "POST", body: { automationKey, dryRun: true } });
}

/** Fires the bot trigger now; dependency and trading-day guards still apply, lateness does not. */
export function runBotAutomation(botId: string, automationKey: string) {
  return requestJson<BotRunResponse>(`${botPath(botId)}/run`, { method: "POST", body: { automationKey } });
}
