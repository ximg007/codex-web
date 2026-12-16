export type UpstreamMode = "managed-daemon" | "spawned-fallback";

export interface UpstreamRuntimeInfo {
  mode: UpstreamMode;
  endpoint: string;
  binaryPath: string;
  cliVersion: string | null;
  appServerVersion: string | null;
  versionSkew: boolean;
  socketPath: string | null;
  /** 为什么没有挂到托管守护进程（仅回退模式）。 */
  fallbackReason?: string | null;
  /** 守护进程已恢复、但因有进行中的工作而暂缓切回时的说明。 */
  switchPending?: string | null;
  /** 最近一次实时探测版本的时间（ms）。 */
  versionCheckedAt?: number | null;
}

export interface CapabilityDegradation {
  feature: string;
  preferredMethod: string;
  available: boolean;
  fallbackBehavior: string;
}

export interface CapabilityManifest {
  engine: "codex-v2" | "acp-stdio";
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
  onServerRequest(
    handler: (requestId: string | number, method: string, params: unknown) => void,
  ): () => void;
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

export interface RunRecord {
  runId: string;
  threadId: string;
  turnId: string | null;
  triggerId: string | null;
  status: "queued" | "running" | "completed" | "interrupted" | "failed" | "budget_exceeded";
  budget: Record<string, unknown> | null;
  usage: Record<string, unknown> | null;
  startedAt: number;
  endedAt: number | null;
  exitReason: string | null;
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

export interface ContractEvaluationResult {
  ok: boolean;
  binaryPath: string;
  version: string | null;
  missingRequiredClientMethods: string[];
  missingRequiredNotifications: string[];
  missingRequiredServerRequests: string[];
  schemaInvariantFailures: string[];
  missingOptionalMethods: string[];
  counts: {
    clientMethods: number;
    serverNotifications: number;
    serverRequests: number;
  };
}
