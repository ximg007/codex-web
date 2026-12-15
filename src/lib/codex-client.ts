/**
 * Codex app-server WebSocket client.
 *
 * Speaks JSON-RPC 2.0 over WebSocket to `codex app-server --listen ws://`.
 * Supports request/response, server notifications, and server requests
 * (approval prompts sent from the agent to the UI).
 */

import type {
  AskForApproval,
  ClientRequestEnvelope,
  ClientResponseEnvelope,
  ConfigReadResponse,
  FuzzyFileSearchResponse,
  GetAccountRateLimitsResponse,
  GetConversationSummaryResponse,
  GitDiffToRemoteResponse,
  InitializeResponse,
  ListMcpServerStatusResponse,
  ModelListResponse,
  RequestId,
  ReviewStartResponse,
  ReviewTarget,
  SandboxMode,
  SandboxPolicy,
  ServerMessage,
  ServerNotificationEnvelope,
  ServerRequestEnvelope,
  SkillsConfigWriteParams,
  SkillsListResponse,
  SortDirection,
  ThreadForkResponse,
  ThreadGoalClearResponse,
  ThreadGoalGetResponse,
  ThreadGoalMutationOrigin,
  ThreadGoalSetResponse,
  ThreadGoalStatus,
  ThreadListParams,
  ThreadListResponse,
  ThreadReadResponse,
  ThreadResumeParams,
  ThreadResumeResponse,
  ThreadRevertResponse,
  ThreadSectionCreateResponse,
  ThreadSectionListResponse,
  ThreadStartParams,
  ThreadStartResponse,
  ThreadTurnsListResponse,
  TurnItemsView,
  TurnStartResponse,
  TurnSteerResponse,
  UserInput,
} from "./types";
import { detectAndDecodeBytesToUtf8 } from "./text-encoding";
import type { HooksListParams } from "@/lib/protocol/generated/v2/HooksListParams";
import type { HooksListResponse } from "@/lib/protocol/generated/v2/HooksListResponse";
import type { PluginListParams } from "@/lib/protocol/generated/v2/PluginListParams";
import type { PluginListResponse } from "@/lib/protocol/generated/v2/PluginListResponse";
import type { PluginInstalledResponse } from "@/lib/protocol/generated/v2/PluginInstalledResponse";
import type { GetAccountTokenUsageResponse } from "@/lib/protocol/generated/v2/GetAccountTokenUsageResponse";
import type { ExperimentalFeatureListParams } from "@/lib/protocol/generated/v2/ExperimentalFeatureListParams";
import type { ExperimentalFeatureListResponse } from "@/lib/protocol/generated/v2/ExperimentalFeatureListResponse";
import type { ExperimentalFeatureEnablementSetResponse } from "@/lib/protocol/generated/v2/ExperimentalFeatureEnablementSetResponse";

type NotificationHandler = (method: string, params: unknown) => void;
type ServerRequestHandler = (method: string, id: RequestId, params: unknown) => void;
type StatusHandler = (state: ConnectionState) => void;
type InitHandler = (info: InitializeResponse | null, initialized: boolean) => void;

export type ConnectionState = "connecting" | "open" | "closed" | "error" | "reconnecting";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

const REQUEST_TIMEOUT_MS = 30_000;
const CONNECTING_TIMEOUT_MS = 8_000;
const LIVENESS_PROBE_TIMEOUT_MS = 4_000;

const OPT_OUT_NOTIFICATIONS = [
  "rawResponseItem/completed",
  "rawResponse/completed",
  "hook/started",
  "hook/completed",
];

export class CodexClient {
  private ws: WebSocket | null = null;
  private url: string;
  private nextId = 1;
  private pending = new Map<RequestId, PendingRequest>();
  private notifHandlers = new Set<NotificationHandler>();
  private serverReqHandlers = new Set<ServerRequestHandler>();
  private statusHandlers = new Set<StatusHandler>();
  private initHandlers = new Set<InitHandler>();
  private state: ConnectionState = "closed";
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private intentionalDisconnect = false;
  private initInfo: InitializeResponse | null = null;
  private handshakePromise: Promise<InitializeResponse> | null = null;

  constructor(url: string) {
    this.url = url;
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  get reconnectAttemptCount(): number {
    return this.reconnectAttempt;
  }

  private connectPromise: Promise<void> | null = null;

  connect(): Promise<void> {
    // Already open
    if (this.state === "open") {
      return Promise.resolve();
    }

    // Connection in progress; wait on the same promise
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.intentionalDisconnect = false;
    this.setState("connecting");
    this.ws = new WebSocket(this.url);

    this.connectPromise = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.ws?.close();
        this.ws = null;
        this.setState("error");
        this.connectPromise = null;
        reject(new Error("Connection timed out"));
      }, CONNECTING_TIMEOUT_MS);

      this.ws!.onopen = () => {
        clearTimeout(timeout);
        this.reconnectAttempt = 0;
        this.setState("open");
        this.connectPromise = null;
        // Run initialize handshake on every successful connect/reconnect.
        this.runHandshake().catch(() => {
          // Handshake failures are surfaced via initialized=false and will
          // trigger a reconnect through the onclose handler if the socket drops.
        });
        resolve();
      };

      this.ws!.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          this.handleMessage(ev.data);
        } else if (ev.data instanceof ArrayBuffer) {
          this.handleMessage(detectAndDecodeBytesToUtf8(ev.data).text);
        } else if (typeof Blob !== "undefined" && ev.data instanceof Blob) {
          void ev.data.arrayBuffer().then((buf) => {
            this.handleMessage(detectAndDecodeBytesToUtf8(buf).text);
          });
        }
      };

      this.ws!.onerror = () => {
        clearTimeout(timeout);
        this.setState("error");
        this.connectPromise = null;
        reject(new Error("WebSocket connection failed"));
      };

      this.ws!.onclose = () => {
        clearTimeout(timeout);
        this.setState("closed");
        if (this.initInfo !== null) {
          this.initInfo = null;
          this.setInitialized(false);
        }
        this.failAllPending(new Error("WebSocket closed"));
        this.connectPromise = null;
        if (!this.intentionalDisconnect) {
          this.scheduleReconnect();
        }
      };
    });

    return this.connectPromise;
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.setState("reconnecting");
    const delay = Math.min(1000 * 2 ** this.reconnectAttempt + Math.random() * 500, 10_000);
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch(() => {});
    }, delay);
  }

  private async runHandshake(): Promise<InitializeResponse> {
    if (this.handshakePromise) return this.handshakePromise;

    this.handshakePromise = (async () => {
      try {
        const info = await this.request<InitializeResponse>("initialize", {
          clientInfo: { name: "codex-web", version: "0.1.0" },
          capabilities: {
            experimentalApi: true,
            requestAttestation: false,
            optOutNotificationMethods: OPT_OUT_NOTIFICATIONS,
          },
        });
        this.notify("initialized", {});
        this.initInfo = info;
        this.setInitialized(true);
        return info;
      } catch (e) {
        this.initInfo = null;
        this.setInitialized(false);
        throw e;
      } finally {
        this.handshakePromise = null;
      }
    })();

    return this.handshakePromise;
  }

  private setInitialized(initialized: boolean) {
    this.initHandlers.forEach((h) => h(this.initInfo, initialized));
  }

  private setState(s: ConnectionState) {
    this.state = s;
    this.statusHandlers.forEach((h) => h(s));
  }

  private handleMessage(data: string) {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }

    // Response to our request
    if ("id" in msg && !("method" in msg)) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timeout);
      const resp = msg as ClientResponseEnvelope;
      if (resp.error) {
        pending.reject(new Error(resp.error.message));
      } else {
        pending.resolve(resp.result);
      }
      return;
    }

    // Server notification (no id) or server request (has id + method)
    if ("method" in msg) {
      if ("id" in msg) {
        // Server request - needs a response
        const sr = msg as ServerRequestEnvelope;
        this.serverReqHandlers.forEach((h) => h(sr.method, sr.id, sr.params));
      } else {
        // Server notification
        const sn = msg as ServerNotificationEnvelope;
        this.notifHandlers.forEach((h) => h(sn.method, sn.params));
      }
    }
  }

  request<T = unknown>(
    method: string,
    params: unknown = {},
    timeoutMs: number = REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.state !== "open") {
        reject(new Error("Not connected"));
        return;
      }

      const id: RequestId = this.nextId++;
      const req: ClientRequestEnvelope = {
        jsonrpc: "2.0",
        method,
        id,
        params,
      };

      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Request timed out: ${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timeout });
      this.ws.send(JSON.stringify(req));
    });
  }

  async verifyAliveOrReconnect(): Promise<boolean> {
    if (this.intentionalDisconnect) return false;
    if (!this.ws || this.state !== "open") {
      this.connect().catch(() => {});
      return false;
    }
    try {
      await this.request("thread/loaded/list", {}, LIVENESS_PROBE_TIMEOUT_MS);
      return true;
    } catch {
      if (this.ws && !this.intentionalDisconnect) {
        try {
          this.ws.close();
        } catch {
          // Ignore close errors on stale socket
        }
      }
      return false;
    }
  }

  respondToServer(id: RequestId, result: unknown): void {
    if (!this.ws || this.state !== "open") return;
    this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }

  notify(method: string, params: unknown = {}): void {
    if (!this.ws || this.state !== "open") return;
    this.ws.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  onNotification(handler: NotificationHandler): () => void {
    this.notifHandlers.add(handler);
    return () => this.notifHandlers.delete(handler);
  }

  onServerRequest(handler: ServerRequestHandler): () => void {
    this.serverReqHandlers.add(handler);
    return () => this.serverReqHandlers.delete(handler);
  }

  onStatus(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  onInitialized(handler: InitHandler): () => void {
    this.initHandlers.add(handler);
    // Emit current state immediately
    handler(this.initInfo, this.isInitialized);
    return () => this.initHandlers.delete(handler);
  }

  get isInitialized(): boolean {
    return this.initInfo !== null;
  }

  disconnect() {
    this.intentionalDisconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.connectPromise = null;
    this.handshakePromise = null;
    this.initInfo = null;
    this.setInitialized(false);
    this.failAllPending(new Error("Disconnected"));
    this.setState("closed");
  }

  private failAllPending(error: Error) {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timeout);
      p.reject(error);
      this.pending.delete(id);
    }
  }

  // ── Typed API helpers ────────────────────────────────────────────

  async initialize(): Promise<InitializeResponse> {
    if (this.initInfo) return this.initInfo;
    return this.runHandshake();
  }

  async startThread(params?: {
    cwd?: string;
    model?: string | null;
    modelProvider?: string | null;
    approvalPolicy?: AskForApproval | null;
    sandbox?: SandboxMode | null;
  }): Promise<ThreadStartResponse> {
    const payload: Partial<ThreadStartParams> = {
      cwd: params?.cwd ?? null,
      model: params?.model ?? null,
      modelProvider: params?.modelProvider ?? null,
      approvalPolicy: params?.approvalPolicy ?? null,
      sandbox: params?.sandbox ?? null,
    };
    return this.request<ThreadStartResponse>("thread/start", payload);
  }

  async resumeThread(
    threadId: string,
    overrides?: Omit<ThreadResumeParams, "threadId">,
  ): Promise<ThreadResumeResponse> {
    return this.request<ThreadResumeResponse>("thread/resume", {
      threadId,
      ...overrides,
      excludeTurns: overrides?.excludeTurns ?? true,
    });
  }

  async forkThread(threadId: string, lastTurnId?: string | null): Promise<ThreadForkResponse> {
    return this.request<ThreadForkResponse>("thread/fork", {
      threadId,
      lastTurnId: lastTurnId ?? null,
      excludeTurns: true,
    });
  }

  async listThreads(
    limit = 30,
    cursor?: string | null,
    options?: Partial<Pick<ThreadListParams, "archived" | "searchTerm" | "sortKey" | "sortDirection">>,
  ): Promise<ThreadListResponse> {
    return this.request<ThreadListResponse>("thread/list", {
      limit,
      cursor: cursor ?? null,
      ...options,
    });
  }

  async readThread(threadId: string, includeTurns = false): Promise<ThreadReadResponse> {
    return this.request<ThreadReadResponse>("thread/read", {
      threadId,
      includeTurns,
    });
  }

  /** 列出当前加载在引擎内存中的会话 id（thread/loaded/list）。 */
  async listLoadedThreads(
    cursor?: string | null,
    limit?: number | null,
  ): Promise<{ data: string[]; nextCursor: string | null }> {
    return this.request<{ data: string[]; nextCursor: string | null }>("thread/loaded/list", {
      cursor: cursor ?? null,
      limit: limit ?? null,
    });
  }

  async startTurn(
    threadId: string,
    text: string,
    options?: {
      model?: string | null;
      effort?: string | null;
      serviceTier?: string | null;
      approvalPolicy?: AskForApproval | null;
      sandboxPolicy?: SandboxPolicy | null;
      cwd?: string | null;
      clientUserMessageId?: string | null;
      input?: UserInput[];
    },
  ): Promise<TurnStartResponse> {
    const input: UserInput[] = options?.input ?? [{ type: "text", text, text_elements: [] }];
    return this.request<TurnStartResponse>("turn/start", {
      threadId,
      input,
      ...(options?.model !== undefined ? { model: options.model } : {}),
      ...(options?.effort !== undefined ? { effort: options.effort } : {}),
      ...(options?.serviceTier !== undefined ? { serviceTier: options.serviceTier } : {}),
      ...(options?.approvalPolicy !== undefined ? { approvalPolicy: options.approvalPolicy } : {}),
      ...(options?.sandboxPolicy !== undefined ? { sandboxPolicy: options.sandboxPolicy } : {}),
      ...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options?.clientUserMessageId !== undefined
        ? { clientUserMessageId: options.clientUserMessageId }
        : {}),
    });
  }

  async steerTurn(
    threadId: string,
    expectedTurnId: string,
    text: string,
    clientUserMessageId?: string | null,
    inputOverride?: UserInput[],
  ): Promise<TurnSteerResponse> {
    return this.request<TurnSteerResponse>("turn/steer", {
      threadId,
      expectedTurnId,
      input: inputOverride ?? [{ type: "text", text, text_elements: [] }],
      ...(clientUserMessageId ? { clientUserMessageId } : {}),
    });
  }

  async interruptTurn(threadId: string, turnId: string): Promise<void> {
    await this.request("turn/interrupt", { threadId, turnId });
  }

  async compactThread(threadId: string): Promise<void> {
    await this.request("thread/compact/start", { threadId });
  }

  async archiveThread(threadId: string): Promise<void> {
    await this.request("thread/archive", { threadId });
  }

  async unarchiveThread(threadId: string): Promise<void> {
    await this.request("thread/unarchive", { threadId });
  }

  async setThreadName(threadId: string, name: string): Promise<void> {
    await this.request("thread/name/set", { threadId, name });
  }

  async unsubscribeThread(threadId: string): Promise<void> {
    await this.request("thread/unsubscribe", { threadId });
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.unsubscribeThread(threadId).catch(() => {});
    await this.request("thread/delete", { threadId });
  }

  async revertThread(threadId: string, beforeTurnId: string): Promise<ThreadRevertResponse> {
    return this.request<ThreadRevertResponse>("thread/revert", {
      threadId,
      beforeTurnId,
    });
  }

  async startReview(
    threadId: string,
    target: ReviewTarget = { type: "uncommittedChanges" },
  ): Promise<ReviewStartResponse> {
    return this.request<ReviewStartResponse>("review/start", {
      threadId,
      target,
    });
  }

  async listModels(includeHidden = false): Promise<ModelListResponse> {
    return this.request<ModelListResponse>("model/list", { includeHidden });
  }

  async listSkills(cwds?: string[], forceReload = false): Promise<SkillsListResponse> {
    return this.request<SkillsListResponse>("skills/list", {
      ...(cwds && cwds.length > 0 ? { cwds } : {}),
      forceReload,
    });
  }

  async writeSkillConfig(params: SkillsConfigWriteParams): Promise<unknown> {
    return this.request("skills/config/write", params);
  }

  async listMcpServers(threadId?: string | null): Promise<ListMcpServerStatusResponse> {
    return this.request<ListMcpServerStatusResponse>("mcpServerStatus/list", {
      ...(threadId ? { threadId } : {}),
    });
  }

  async reloadMcpServers(): Promise<unknown> {
    return this.request("config/mcpServer/reload", undefined);
  }

  async listHooks(params: HooksListParams = {}): Promise<HooksListResponse> {
    return this.request<HooksListResponse>("hooks/list", params);
  }

  async listInstalledPlugins(): Promise<PluginInstalledResponse> {
    return this.request<PluginInstalledResponse>("plugin/installed", {});
  }

  async listPlugins(params: PluginListParams = {}): Promise<PluginListResponse> {
    return this.request<PluginListResponse>("plugin/list", params);
  }

  async fuzzyFileSearch(
    query: string,
    roots: string[],
    cancellationToken: string | null = null,
  ): Promise<FuzzyFileSearchResponse> {
    return this.request<FuzzyFileSearchResponse>("fuzzyFileSearch", {
      query,
      roots,
      cancellationToken,
    });
  }

  async createDirectory(path: string, recursive = true): Promise<unknown> {
    return this.request("fs/createDirectory", { path, recursive });
  }

  async writeFile(
    path: string,
    dataBase64: string,
    onSendProgress?: (ratio: number) => void,
  ): Promise<unknown> {
    const pending = this.request("fs/writeFile", { path, dataBase64 });
    const ws = this.ws;
    if (!onSendProgress || !ws) return pending;
    // fs/writeFile 是单次请求、无服务端进度；用 bufferedAmount 近似“已发出”比例
    const total = ws.bufferedAmount;
    if (total <= 0) {
      onSendProgress(1);
      return pending;
    }
    const timer = setInterval(() => {
      onSendProgress(Math.min(1, Math.max(0, 1 - ws.bufferedAmount / total)));
      if (ws.bufferedAmount === 0) clearInterval(timer);
    }, 100);
    try {
      return await pending;
    } finally {
      clearInterval(timer);
    }
  }

  async removeFile(path: string, recursive = false): Promise<unknown> {
    return this.request("fs/remove", { path, recursive });
  }

  async getThreadGoal(threadId: string): Promise<ThreadGoalGetResponse> {
    return this.request<ThreadGoalGetResponse>("thread/goal/get", { threadId });
  }

  async setThreadGoal(
    threadId: string,
    params: {
      origin?: ThreadGoalMutationOrigin | null;
      objective?: string | null;
      status?: ThreadGoalStatus | null;
      tokenBudget?: number | null;
    },
  ): Promise<ThreadGoalSetResponse> {
    return this.request<ThreadGoalSetResponse>("thread/goal/set", {
      threadId,
      origin: params.origin ?? "user",
      ...params,
    });
  }

  async clearThreadGoal(threadId: string): Promise<ThreadGoalClearResponse> {
    return this.request<ThreadGoalClearResponse>("thread/goal/clear", { threadId });
  }

  async listThreadSections(limit = 50, cursor: string | null = null): Promise<ThreadSectionListResponse> {
    return this.request<ThreadSectionListResponse>("threadSection/list", { limit, cursor });
  }

  async createThreadSection(name: string): Promise<ThreadSectionCreateResponse> {
    return this.request<ThreadSectionCreateResponse>("threadSection/create", { name });
  }

  async renameThreadSection(sectionId: string, name: string): Promise<unknown> {
    return this.request("threadSection/update", { sectionId, name });
  }

  async deleteThreadSection(sectionId: string): Promise<unknown> {
    return this.request("threadSection/delete", { sectionId });
  }

  async moveThreadToSection(
    threadId: string,
    sectionId: string | null,
    beforeThreadId: string | null = null,
  ): Promise<unknown> {
    return this.request("thread/section/move", { threadId, sectionId, beforeThreadId });
  }

  async runThreadShellCommand(
    threadId: string,
    command: string,
    timeoutMs: number | null = null,
  ): Promise<unknown> {
    return this.request("thread/shellCommand", { threadId, command, timeoutMs });
  }

  async listThreadTurns(
    threadId: string,
    options: {
      cursor?: string | null;
      limit?: number | null;
      sortDirection?: SortDirection | null;
      itemsView?: TurnItemsView | null;
    } = {},
  ): Promise<ThreadTurnsListResponse> {
    return this.request<ThreadTurnsListResponse>("thread/turns/list", {
      threadId,
      cursor: options.cursor ?? null,
      limit: options.limit ?? 20,
      sortDirection: options.sortDirection ?? "desc",
      itemsView: options.itemsView ?? "full",
    });
  }

  async gitDiffToRemote(cwd: string): Promise<GitDiffToRemoteResponse> {
    return this.request<GitDiffToRemoteResponse>("gitDiffToRemote", { cwd });
  }

  async getConversationSummary(conversationId: string): Promise<GetConversationSummaryResponse> {
    return this.request<GetConversationSummaryResponse>("getConversationSummary", {
      conversationId,
    });
  }

  async readAccountRateLimits(): Promise<GetAccountRateLimitsResponse> {
    return this.request<GetAccountRateLimitsResponse>("account/rateLimits/read", {});
  }

  async readAccountUsage(threadId?: string | null): Promise<GetAccountTokenUsageResponse> {
    return this.request<GetAccountTokenUsageResponse>(
      "account/usage/read",
      threadId ? { threadId } : {},
    );
  }

  async listExperimentalFeatures(
    options: ExperimentalFeatureListParams = {},
  ): Promise<ExperimentalFeatureListResponse> {
    return this.request<ExperimentalFeatureListResponse>("experimentalFeature/list", {
      cursor: options.cursor ?? null,
      limit: options.limit ?? 100,
      threadId: options.threadId ?? null,
    });
  }

  async setExperimentalFeatureEnablement(
    enablement: Record<string, boolean>,
  ): Promise<ExperimentalFeatureEnablementSetResponse> {
    return this.request<ExperimentalFeatureEnablementSetResponse>(
      "experimentalFeature/enablement/set",
      { enablement },
    );
  }

  async readConfig(): Promise<ConfigReadResponse> {
    return this.request<ConfigReadResponse>("config/read", {});
  }

  async writeConfigValue(
    keyPath: string,
    value: unknown,
    mergeStrategy?: string,
    filePath?: string | null,
    expectedVersion?: string | null,
  ): Promise<unknown> {
    return this.request("config/value/write", {
      keyPath,
      value,
      mergeStrategy: mergeStrategy ?? "replace",
      filePath: filePath ?? null,
      expectedVersion: expectedVersion ?? null,
    });
  }

  async writeConfigBatch(edits: { keyPath: string; value: unknown; mergeStrategy?: string }[]): Promise<unknown> {
    return this.request("config/batchWrite", { edits });
  }

  async getGatewayStatus(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>("gateway/status", {});
  }

  async getGatewayCapabilities(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>("gateway/capabilities", {});
  }

  async listGatewayQueue(threadId: string): Promise<{
    items: Array<{
      id: string;
      threadId: string;
      idempotencyKey: string;
      payload: { input?: UserInput[]; displayText?: string };
      mode: "queue" | "steer";
      status: string;
      createdAt: number;
    }>;
  }> {
    return this.request("gateway/queue/list", { threadId });
  }

  async enqueueGatewaySubmission(params: {
    threadId: string;
    idempotencyKey: string;
    payload: { input: UserInput[]; displayText?: string };
    mode?: "queue" | "steer";
  }): Promise<{
    dispatchedImmediately: boolean;
    degraded: boolean;
    deduplicated?: boolean;
    record?: { id: string; createdAt: number };
  }> {
    return this.request("gateway/queue/enqueue", params);
  }

  async removeGatewayQueueItem(id: string): Promise<{ removed: boolean }> {
    return this.request("gateway/queue/remove", { id });
  }
}
