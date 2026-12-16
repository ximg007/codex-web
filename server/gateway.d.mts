import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebSocket } from "ws";
import type { AgentEnginePort, GatewayEvent, PendingApprovalRecord } from "./types.d.mts";
import type { GatewayStore } from "./store.d.mts";
import type { PolicyEngine } from "./policy-engine.d.mts";
import type { BudgetGuard } from "./budget-guard.d.mts";
import type { TriggerEngine } from "./trigger-engine.d.mts";
import type { McpControlServer } from "./mcp-control-server.d.mts";
import type { EpisodeExtractor, EvolutionDistiller } from "./evolution-engine.d.mts";
import type { ChannelHub } from "./channel-hub.d.mts";
import type { SttService } from "./stt-service.d.mts";
import type { CheckpointService } from "./checkpoint-service.d.mts";
import type { PromptSuggestService } from "./prompt-suggest-service.d.mts";
import type { OpsService } from "./ops-service.d.mts";
import type { ConfigIntentService } from "./config-intent-service.d.mts";
import type { AiMemoryBridge } from "./ai-memory-bridge.d.mts";
import type { ModelQuotaGuard } from "./model-quota-guard.d.mts";
import type { BotRuntime } from "./bot-runtime.mjs";

export const DEFAULT_NEW_THREAD_MODEL: string;
export function resolveDefaultNewThreadModel(env?: NodeJS.ProcessEnv): string;

export class CodexGateway {
  engine: AgentEnginePort;
  store: GatewayStore;
  sttService: SttService;
  checkpointService: CheckpointService;
  promptSuggestService: PromptSuggestService;
  policyEngine: PolicyEngine;
  episodeExtractor: EpisodeExtractor;
  evolutionDistiller: EvolutionDistiller;
  budgetGuard: BudgetGuard;
  modelQuotaGuard: ModelQuotaGuard;
  defaultConfiguredModel: string | null;
  defaultNewThreadModel: string;
  effectiveNewThreadModel(): string;
  fastModes: { getIndex(): Map<string, unknown> };
  applyLogicalFastTier(method: string, params?: Record<string, unknown> | null): Record<string, unknown> | null | undefined;
  triggerEngine: TriggerEngine;
  mcpServer: McpControlServer;
  channelHub: ChannelHub;
  botRuntime: BotRuntime;
  opsService: OpsService;
  configIntentService: ConfigIntentService;
  aiMemoryBridge: AiMemoryBridge;
  constructor(opts: {
    engine: AgentEnginePort;
    store: GatewayStore;
    engineFactory?: (config: {
      engineKind: "codex-v2" | "acp-stdio";
      acpCommand: string;
      acpArgs: string[];
      acpEngineName: string;
    }) => AgentEnginePort;
    env?: NodeJS.ProcessEnv;
    enableDesktopNotifications?: boolean;
    triggerTickIntervalMs?: number;
    skillsRoot?: string;
    memoryNotesRoot?: string;
    fetchImpl?: typeof globalThis.fetch;
    sttService?: SttService;
    checkpointService?: CheckpointService;
    promptSuggestService?: PromptSuggestService;
    configIntentService?: ConfigIntentService;
    aiMemoryBridge?: AiMemoryBridge;
    modelQuotaGuard?: ModelQuotaGuard;
    usageLogPath?: string;
    botsDir?: string;
    botCalendarsDir?: string;
    botSkillsRoot?: string;
  });
  start(): Promise<void>;
  stop(): Promise<void>;
  getStatusSummary(): Record<string, unknown>;
  getEngineInfo(): Record<string, unknown>;
  updateEngineConfig(input?: Record<string, unknown>): Promise<Record<string, unknown>>;
  executeTrackedClientRequest(method: string, params?: unknown): Promise<unknown>;
  attachWsClient(ws: WebSocket): void;
  attachGwClient(ws: WebSocket, reqUrl?: string): void;
  handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  enqueueSubmission(input: {
    threadId: string;
    idempotencyKey?: string;
    payload?: Record<string, unknown>;
    mode?: "queue" | "steer";
  }): Promise<{
    dispatchedImmediately: boolean;
    degraded: boolean;
    deduplicated?: boolean;
    result?: unknown;
    record?: unknown;
  }>;
  drainQueueForThread(threadId: string): Promise<void>;
  resolveApproval(
    requestId: string | number,
    resolution: { result?: unknown; error?: unknown },
    resolvedBy?: string,
  ): { won: boolean; record: PendingApprovalRecord | null };
  broadcastGatewayEvent(event: GatewayEvent): void;
}
