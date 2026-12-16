import { WebSocket } from "ws";
import { PolicyEngine } from "./policy-engine.mjs";
import { BudgetGuard } from "./budget-guard.mjs";
import { ModelQuotaGuard } from "./model-quota-guard.mjs";
import { TriggerEngine, verifyWebhookSignature } from "./trigger-engine.mjs";
import { McpControlServer } from "./mcp-control-server.mjs";
import { EpisodeExtractor, EvolutionDistiller } from "./evolution-engine.mjs";
import { ChannelHub } from "./channel-hub.mjs";
import { BotRuntime, defaultBotSkillsRoot, isBotGuardedMethod } from "./bot-runtime.mjs";
import { resolveBotsDir } from "./bot-registry.mjs";
import { botTriggerId, parseBotTriggerId } from "./bot-sync.mjs";
import { MAX_STT_AUDIO_BYTES, SttService } from "./stt-service.mjs";
import { CheckpointService } from "./checkpoint-service.mjs";
import { PromptSuggestService } from "./prompt-suggest-service.mjs";
import { computeTelemetrySummary } from "./telemetry-service.mjs";
import { createSideTaskTelemetry } from "./side-task-telemetry.mjs";
import { OpsService } from "./ops-service.mjs";
import { ConfigIntentService } from "./config-intent-service.mjs";
import { AiMemoryBridge } from "./ai-memory-bridge.mjs";
import { MagpieSyncService } from "./magpie-sync-service.mjs";
import { DEFAULT_NEW_THREAD_MODEL } from "./magpie-sync-config.mjs";
import {
  ENGINE_CONFIG_SETTING_KEY,
  normalizeEngineConfig,
  resolveEngineConfig,
} from "./engine-factory.mjs";
import {
  applyFastTierToParams,
  createFastModeCatalog,
  defaultFastModeCatalogPath,
  shouldMapFastMethod,
} from "./fast-mode-map.mjs";

// Reads every page issues when it connects; slow at the daemon (seconds), so identical in-flight queries are shared.
const CLIENT_READ_SHARED = new Set(["mcpServerStatus/list", "account/rateLimits/read"]);
// Short cache on top of sharing (MCP status only). Any config/* write or engine swap drops it.
const CLIENT_READ_TTL_MS = { "mcpServerStatus/list": 15_000 };
// Client methods besides config/* writes that change MCP servers or their auth: they drop the cache too.
const MCP_STATE_WRITES = new Set(["mcpServer/oauth/login", "plugin/install", "plugin/uninstall", "plugin/reconcile"]);

export { DEFAULT_NEW_THREAD_MODEL };

export function resolveDefaultNewThreadModel(env = process.env) {
  const explicit = typeof env?.CODEX_WEB_DEFAULT_MODEL === "string" ? env.CODEX_WEB_DEFAULT_MODEL.trim() : "";
  return explicit || DEFAULT_NEW_THREAD_MODEL;
}

function extractThreadId(params) {
  if (!params || typeof params !== "object") return null;
  if (typeof params.threadId === "string" && params.threadId) return params.threadId;
  if (typeof params.thread_id === "string" && params.thread_id) return params.thread_id;
  if (params.thread && typeof params.thread.id === "string") return params.thread.id;
  return null;
}

function extractTurnId(params) {
  if (!params || typeof params !== "object") return null;
  if (typeof params.turnId === "string" && params.turnId) return params.turnId;
  if (params.turn && typeof params.turn.id === "string") return params.turn.id;
  return null;
}

function safeSend(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

/**
 * CodexGateway: Durable P6 Control Plane sitting between all client surfaces
 * (/ws backward-compatible SPA, /gw structured seq-replay clients, HTTP API)
 * and an interchangeable AgentEnginePort kernel.
 */
export class CodexGateway {
  constructor({
    engine,
    store,
    engineFactory = null,
    env = process.env,
    enableDesktopNotifications = false,
    triggerTickIntervalMs = 15_000,
    skillsRoot,
    memoryNotesRoot,
    fetchImpl,
    sttService,
    checkpointService,
    promptSuggestService,
    configIntentService,
    aiMemoryBridge,
    modelQuotaGuard,
    usageLogPath,
    magpieSyncService,
    enableMagpieSync = false,
    botsDir,
    botCalendarsDir,
    botSkillsRoot,
  }) {
    this.engine = engine;
    this.store = store;
    this.engineFactory = typeof engineFactory === "function" ? engineFactory : null;
    this.env = env;
    this.fastModes = createFastModeCatalog(defaultFastModeCatalogPath(env));
    this.sttService = sttService ?? new SttService();
    this.checkpointService = checkpointService ?? new CheckpointService({ store });
    this.sideTaskTelemetry = createSideTaskTelemetry();
    // Side tasks read the live synced catalog lazily: magpieSync is built below.
    const getCatalogModels = () => this.magpieSync?.catalog?.models ?? null;
    this.promptSuggestService =
      promptSuggestService ??
      new PromptSuggestService({ store, telemetry: this.sideTaskTelemetry, getCatalogModels });
    this.configIntentService =
      configIntentService ??
      new ConfigIntentService({
        ...(fetchImpl ? { fetchImpl } : {}),
        telemetry: this.sideTaskTelemetry,
        getCatalogModels,
      });
    this.aiMemoryBridge = aiMemoryBridge ?? new AiMemoryBridge({ ...(fetchImpl ? { fetchImpl } : {}) });
    this.threadCwds = typeof store.loadThreadCwds === "function" ? store.loadThreadCwds() : new Map();
    this.threadModels = new Map();
    this.defaultConfiguredModel = null;
    this.enableMagpieSync = Boolean(enableMagpieSync);
    this.magpieSync =
      magpieSyncService ??
      new MagpieSyncService({
        store,
        env,
        ...(fetchImpl ? { fetchImpl } : {}),
        sideTaskModels: () => [
          ...(this.promptSuggestService?.sideTaskModelIds?.() ?? []),
          ...(this.configIntentService?.sideTaskModelIds?.() ?? []),
        ],
      });
    this.magpieSync.onChange = (config) => this.applyMagpieSyncConfig(config);
    // Owned by 配置 → Magpie 模型同步; CODEX_WEB_DEFAULT_MODEL only seeds it on first boot.
    this.defaultNewThreadModel = this.magpieSync.getConfig().defaultModel;
    this.modelQuotaGuard =
      modelQuotaGuard ??
      new ModelQuotaGuard({
        store,
        ...(usageLogPath ? { usageLogPath } : {}),
      });
    this.policyEngine = new PolicyEngine({ store });
    this.channelHub = new ChannelHub({
      store,
      gateway: this,
      ...(fetchImpl ? { fetchImpl } : {}),
      enableMacOsAlerts: enableDesktopNotifications,
    });
    this.opsService = new OpsService({
      store,
      policyEngine: this.policyEngine,
      channelHub: this.channelHub,
    });
    this.episodeExtractor = new EpisodeExtractor({
      store,
      onEpisode: (episode) => {
        const event = this.store.appendEvent({
          threadId: episode.threadId,
          runId: episode.runId,
          source: "gateway",
          kind: "gateway/episodeRecorded",
          payload: episode,
        });
        this.broadcastGatewayEvent(event);
      },
    });
    this.evolutionDistiller = new EvolutionDistiller({
      store,
      ...(skillsRoot ? { skillsRoot } : {}),
      ...(memoryNotesRoot ? { memoryNotesRoot } : {}),
      onCandidate: (candidate) => {
        const event = this.store.appendEvent({
          source: "gateway",
          kind: "gateway/evolutionCandidateCreated",
          payload: candidate,
        });
        this.broadcastGatewayEvent(event);
      },
    });
    this.budgetGuard = new BudgetGuard({
      engine,
      store,
      onBreach: (breach) => {
        const event = this.store.appendEvent({
          threadId: breach.threadId,
          runId: breach.runId,
          source: "gateway",
          kind: "gateway/budgetExceeded",
          payload: breach,
        });
        this.broadcastGatewayEvent(event);
        this.broadcastWsNotification("gateway/budgetExceeded", breach);
        this.episodeExtractor.extractForRun(breach.runId, {
          fallbackCwd: this.getThreadCwd(breach.threadId),
        });
      },
    });
    // Bot definitions live outside the repository; `botSkillsRoot` is unrelated to the distiller's `skillsRoot`.
    this.botRuntime = new BotRuntime({
      store,
      getEngine: () => this.engine,
      botsDir: botsDir || resolveBotsDir(env),
      ...(botCalendarsDir ? { calendarsDir: botCalendarsDir } : {}),
      skillsRoot: botSkillsRoot || defaultBotSkillsRoot(env),
      getModel: () => this.effectiveNewThreadModel(),
      emit: (kind, { threadId = null, runId = null, payload }) => {
        const event = this.store.appendEvent({ source: "gateway", kind, threadId, runId, payload });
        this.broadcastGatewayEvent(event);
      },
      notify: (payload) => this.channelHub.notifyBotEvent(payload),
    });
    this.triggerEngine = new TriggerEngine({
      engine,
      store,
      budgetGuard: this.budgetGuard,
      tickIntervalMs: triggerTickIntervalMs,
      admitTurn: (input) => this.admitTurn(input),
      defaultModel: this.defaultNewThreadModel,
      resolveModel: (model) => this.magpieSync?.getEffectiveModel?.(model) ?? model,
      prepareFire: (ctx) => this.botRuntime.prepareFire(ctx),
      onEvent: (ev) => {
        const event = this.store.appendEvent({
          threadId: ev.threadId,
          runId: ev.runId,
          source: "trigger",
          kind: ev.kind,
          payload: ev.payload,
        });
        this.broadcastGatewayEvent(event);
        if (ev.kind === "gateway/triggerFired") {
          try {
            this.botRuntime.onTriggerFired(ev.payload);
          } catch {
            // bookkeeping only; never break a fired trigger
          }
        } else if (ev.kind === "gateway/triggerSkipped") {
          void this.botRuntime.onTriggerSkipped(ev.payload).catch(() => {});
        }
      },
    });
    this.mcpServer = new McpControlServer({
      gateway: this,
      store,
      triggerEngine: this.triggerEngine,
      enableDesktopNotifications,
    });

    /** @type {Set<{ id: string, ws: WebSocket }>} */
    this.wsClients = new Set();
    /** @type {Set<{ id: string, ws: WebSocket, threadId: string | null }>} */
    this.gwClients = new Set();
    this.clientSeq = 1;
    this.drainingThreads = new Set();
    this.unsubs = [];
  }

  async start() {
    if (this.enableMagpieSync) this.magpieSync.start();
    this.bindEngineListeners(this.engine);
    await this.engine.start();
    try {
      this.botRuntime.reload();
    } catch (err) {
      console.warn("[bots] reload failed:", err instanceof Error ? err.message : err);
    }
    this.triggerEngine.start();
  }

  /** Settings saved in 配置 → Magpie 模型同步 apply to the next thread/start. */
  applyMagpieSyncConfig(config) {
    this.defaultNewThreadModel = config.defaultModel;
    this.triggerEngine.defaultModel = config.defaultModel;
  }

  /** The configured new-thread default, or a stand-in while the synced Magpie catalog does not list it. */
  effectiveNewThreadModel() {
    const configured = this.defaultNewThreadModel;
    if (!configured) return configured;
    return this.magpieSync?.getEffectiveModel?.(configured) ?? configured;
  }

  bindEngineListeners(targetEngine) {
    for (const unsub of this.unsubs) unsub();
    this.unsubs = [
      targetEngine.onNotification((method, params) => this.handleUpstreamNotification(method, params)),
      targetEngine.onServerRequest((requestId, method, params) =>
        this.handleUpstreamServerRequest(requestId, method, params),
      ),
      targetEngine.onStatusChange((status) => this.handleEngineStatusChange(status)),
    ];
  }

  getActiveEngineKind() {
    const caps = this.engine.getCapabilities?.();
    if (caps?.engine === "acp-stdio" || caps?.engine === "codex-v2") {
      return caps.engine;
    }
    const status = this.engine.getStatus?.();
    if (typeof status?.runtime?.endpoint === "string" && status.runtime.endpoint.startsWith("stdio://")) {
      return "acp-stdio";
    }
    return "codex-v2";
  }

  getEngineInfo() {
    const engineStatus = this.engine.getStatus();
    const activeKind = this.getActiveEngineKind();
    const configured = resolveEngineConfig({ store: this.store, env: this.env });
    const activeBinary = engineStatus?.runtime?.binaryPath || "";
    const restartRequired =
      configured.engineKind !== activeKind ||
      (configured.engineKind === "acp-stdio" &&
        Boolean(configured.acpCommand) &&
        activeBinary !== configured.acpCommand);
    return {
      active: {
        engineKind: activeKind,
        state: engineStatus.state,
        runtime: engineStatus.runtime,
        lastError: engineStatus.lastError,
      },
      configured,
      restartRequired,
      hotSwitchSupported: this.engineFactory !== null,
    };
  }

  async updateEngineConfig(input = {}) {
    const normalized = normalizeEngineConfig(input);
    const applyNow = Boolean(input?.applyNow);
    if (!applyNow) {
      this.store.setSetting(ENGINE_CONFIG_SETTING_KEY, normalized);
      return { ...this.getEngineInfo(), switched: false };
    }

    if (!this.engineFactory) {
      const err = new Error("Hot engine switch is not enabled on this gateway instance");
      err.statusCode = 400;
      throw err;
    }

    const currentKind = this.getActiveEngineKind();
    const currentBinary = this.engine.getStatus?.()?.runtime?.binaryPath || "";
    const alreadyMatching =
      currentKind === normalized.engineKind &&
      (normalized.engineKind === "codex-v2" || currentBinary === normalized.acpCommand);

    if (alreadyMatching) {
      this.store.setSetting(ENGINE_CONFIG_SETTING_KEY, normalized);
      return { ...this.getEngineInfo(), switched: false };
    }

    const nextEngine = this.engineFactory(normalized);
    try {
      await nextEngine.start();
    } catch (err) {
      try {
        await nextEngine.stop();
      } catch {
        // ignore cleanup errors on failed engine
      }
      const wrapped = new Error(
        `Failed to start ${normalized.engineKind} engine: ${err instanceof Error ? err.message : String(err)}`,
      );
      wrapped.statusCode = 502;
      throw wrapped;
    }

    const previousEngine = this.engine;
    this.engine = nextEngine;
    this.budgetGuard.engine = nextEngine;
    this.triggerEngine.engine = nextEngine;
    this.bindEngineListeners(nextEngine);
    this.store.setSetting(ENGINE_CONFIG_SETTING_KEY, normalized);

    try {
      await previousEngine.stop();
    } catch {
      // old engine stop errors should not break newly active engine
    }

    const event = this.store.appendEvent({
      source: "gateway",
      kind: "gateway/engineSwitched",
      payload: {
        from: currentKind,
        to: normalized.engineKind,
        acpEngineName: normalized.engineKind === "acp-stdio" ? normalized.acpEngineName : null,
      },
    });
    this.broadcastGatewayEvent(event);
    this.handleEngineStatusChange(nextEngine.getStatus());
    return { ...this.getEngineInfo(), switched: true };
  }

  rememberThreadModel(threadId, model) {
    if (!threadId || typeof model !== "string") return;
    const trimmed = model.trim();
    if (!trimmed) return;
    this.threadModels.set(threadId, trimmed);
  }

  resolveEffectiveModel(threadId, explicitModel = null) {
    if (typeof explicitModel === "string" && explicitModel.trim()) {
      return explicitModel.trim();
    }
    if (threadId && this.threadModels.has(threadId)) {
      return this.threadModels.get(threadId);
    }
    return this.defaultConfiguredModel;
  }

  applyLogicalFastTier(method, params) {
    if (!shouldMapFastMethod(method)) return params;
    if (!params || typeof params !== "object" || params.serviceTier !== "fast") return params;
    const modelId = this.resolveEffectiveModel(extractThreadId(params), params?.model);
    const mapped = applyFastTierToParams(params, this.fastModes.getIndex(), modelId);
    return mapped;
  }

  emitModelQuotaBreach({ threadId = null, runId = null, status, phase }) {
    const breach = {
      runId,
      threadId,
      reason: "model_free_quota_exceeded",
      detail: {
        phase,
        modelId: status.modelId,
        usage: status.usage,
        limits: status.rule?.limits ?? null,
        breaches: status.breaches,
        message: status.reason,
      },
    };
    const event = this.store.appendEvent({
      threadId,
      runId,
      source: "gateway",
      kind: "gateway/budgetExceeded",
      payload: breach,
    });
    this.broadcastGatewayEvent(event);
    this.broadcastWsNotification("gateway/budgetExceeded", breach);
    return breach;
  }

  enforceModelQuotaBeforeTurn(threadId, explicitModel = null) {
    const effectiveModel = this.resolveEffectiveModel(threadId, explicitModel);
    if (!effectiveModel) return;
    const check = this.modelQuotaGuard.checkBeforeTurn(effectiveModel);
    if (check.allowed) return;

    this.emitModelQuotaBreach({
      threadId,
      runId: null,
      status: check.status,
      phase: "pre_turn",
    });
    const err = new Error(check.reason || `Model quota exceeded for ${effectiveModel}`);
    err.code = -32001;
    err.statusCode = 429;
    err.data = {
      reason: "model_free_quota_exceeded",
      quota: check.status,
    };
    throw err;
  }

  async tripModelQuotaMidTurn(activeRun, status) {
    if (!activeRun || activeRun.status === "budget_exceeded") return;
    this.budgetGuard.disarmRun(activeRun.runId);
    this.store.updateRun(activeRun.runId, {
      status: "budget_exceeded",
      endedAt: Date.now(),
      exitReason: "model_free_quota_exceeded",
    });
    try {
      await this.engine.request("turn/interrupt", {
        threadId: activeRun.threadId,
        ...(activeRun.turnId ? { turnId: activeRun.turnId } : {}),
      });
    } catch {
      // Best-effort interrupt if turn already exited
    }
    this.emitModelQuotaBreach({
      threadId: activeRun.threadId,
      runId: activeRun.runId,
      status,
      phase: "mid_turn",
    });
  }

  async stop() {
    this.magpieSync.stop();
    this.triggerEngine.stop();
    this.budgetGuard.stop();
    for (const unsub of this.unsubs) unsub();
    this.unsubs = [];
    for (const client of this.wsClients) {
      try {
        client.ws.close();
      } catch {
        // ignore
      }
    }
    for (const client of this.gwClients) {
      try {
        client.ws.close();
      } catch {
        // ignore
      }
    }
    this.wsClients.clear();
    this.gwClients.clear();
    await this.engine.stop();
    this.store.close();
  }

  getStatusSummary() {
    const engineStatus = this.engine.getStatus();
    const dbStats = this.store.getStats();
    return {
      status: engineStatus.state === "ready" ? "ok" : "degraded",
      appServerAlive: engineStatus.state === "ready",
      upstreamState: engineStatus.state,
      runtime: engineStatus.runtime,
      capabilities: engineStatus.capabilities,
      reconnectAttempts: engineStatus.reconnectAttempts,
      lastError: engineStatus.lastError,
      connectedClients: {
        ws: this.wsClients.size,
        gw: this.gwClients.size,
      },
      store: dbStats,
      defaultNewThreadModel: this.defaultNewThreadModel,
      effectiveNewThreadModel: this.effectiveNewThreadModel(),
    };
  }

  handleEngineStatusChange(status) {
    const event = this.store.appendEvent({
      source: "gateway",
      kind: "gateway/upstreamStatus",
      payload: {
        state: status.state,
        mode: status.runtime?.mode ?? null,
        appServerVersion: status.runtime?.appServerVersion ?? null,
        cliVersion: status.runtime?.cliVersion ?? null,
        versionSkew: status.runtime?.versionSkew ?? false,
        fallbackReason: status.runtime?.fallbackReason ?? null,
        switchPending: status.runtime?.switchPending ?? null,
        lastError: status.lastError,
      },
    });
    this.broadcastGatewayEvent(event);
  }

  handleUpstreamNotification(method, params) {
    if (EPHEMERAL_NOISE_NOTIFICATIONS.has(method)) {
      const rpcFrame = { jsonrpc: "2.0", method, params };
      for (const client of this.wsClients) {
        safeSend(client.ws, rpcFrame);
      }
      return;
    }

    const threadId = extractThreadId(params);
    const turnId = extractTurnId(params);
    const notifCwd = params?.cwd || params?.thread?.cwd || null;
    if (threadId && notifCwd) {
      this.rememberThreadCwd(threadId, notifCwd);
    }
    let activeRun = threadId ? this.store.getActiveRunForThread(threadId) : null;

    if (method === "turn/started" && threadId) {
      if (!activeRun) {
        activeRun = this.store.createRun({ threadId, turnId, status: "running" });
      } else if (turnId && activeRun.turnId !== turnId) {
        activeRun = this.store.updateRun(activeRun.runId, { turnId, status: "running" });
      }
      this.budgetGuard.observeTurnStarted(activeRun);
    } else if (method === "thread/tokenUsage/updated" && params && typeof params === "object") {
      if (activeRun) {
        this.store.updateRun(activeRun.runId, { usage: params });
        this.budgetGuard.observeTokenUsage(activeRun, params);
        const effectiveModel = this.resolveEffectiveModel(activeRun.threadId, null);
        if (effectiveModel) {
          const quotaCheck = this.modelQuotaGuard.checkMidTurn(effectiveModel, params);
          if (!quotaCheck.allowed) {
            void this.tripModelQuotaMidTurn(activeRun, quotaCheck.status);
          }
        }
      } else if (threadId) {
        this.budgetGuard.recordThreadTokenUsage(threadId, params);
      }
    } else if (method === "serverRequest/resolved" && params && typeof params === "object") {
      const resolvedId = params.requestId ?? params.id;
      if (resolvedId !== undefined && resolvedId !== null) {
        this.store.markApprovalExternallyResolved(resolvedId);
      }
    } else if (method === "turn/completed" && threadId) {
      if (activeRun) {
        this.budgetGuard.disarmRun(activeRun.runId);
        if (activeRun.status !== "budget_exceeded") {
        const statusValue =
          params && typeof params === "object"
            ? typeof params.turn?.status === "string"
              ? params.turn.status
              : typeof params.status === "string"
                ? params.status
                : "completed"
            : "completed";
        const mappedStatus =
          statusValue === "interrupted"
            ? "interrupted"
            : statusValue === "failed"
              ? "failed"
              : "completed";
        this.store.updateRun(activeRun.runId, {
          turnId: turnId || activeRun.turnId,
          status: mappedStatus,
          endedAt: Date.now(),
          exitReason: statusValue,
        });
        }
      }
    }

    // Fan out to all /ws clients (native JSON-RPC notification format)
    const rpcFrame = { jsonrpc: "2.0", method, params };
    for (const client of this.wsClients) {
      safeSend(client.ws, rpcFrame);
    }

    const event = this.store.appendEvent({
      threadId,
      runId: activeRun?.runId ?? null,
      source: "upstream",
      kind: method,
      payload: params ?? null,
    });
    // Fan out to all /gw clients (structured event with monotonic seq)
    this.broadcastGatewayEvent(event);

    // Auto-drain durable server-side queue when a turn finishes (even with 0 browsers open!)
    if (method === "turn/completed" && threadId) {
      const completedTurnId = extractTurnId(params) || activeRun?.turnId || null;
      const effectiveCwd = this.getThreadCwd(threadId);
      if (completedTurnId && effectiveCwd) {
        void this.checkpointService.captureCheckpoint({
          threadId,
          turnId: completedTurnId,
          cwd: effectiveCwd,
          kind: "post_turn",
        }).catch(() => {});
      }
      if (activeRun) {
        const episode = this.episodeExtractor.extractForRun(activeRun.runId, {
          fallbackCwd: this.getThreadCwd(threadId),
        });
        if (activeRun.triggerId) {
          const latestRun = this.store.getRun(activeRun.runId) || activeRun;
          if (parseBotTriggerId(latestRun.triggerId)) {
            // Bot runs get a verified notification instead of the generic one.
            void this.botRuntime.onRunCompleted(latestRun).catch(() => {});
          } else {
            void this.channelHub.notifyRunCompleted(latestRun, episode);
          }
        }
      }
      void this.drainQueueForThread(threadId);
    }
  }

  handleUpstreamServerRequest(rawRequestId, method, params) {
    const threadId = extractThreadId(params);
    const activeRun = threadId ? this.store.getActiveRunForThread(threadId) : null;
    const trigger = activeRun?.triggerId ? this.store.getTrigger(activeRun.triggerId) : null;
    const evaluation = this.policyEngine.evaluate({
      method,
      params,
      run: activeRun,
      trigger,
    });

    const record = this.store.recordPendingApproval({
      rawRequestId,
      threadId,
      runId: activeRun?.runId ?? null,
      method,
      params,
      policyDecision:
        evaluation.action === "ask" ? null : `${evaluation.action}:${evaluation.ruleId}`,
    });

    const event = this.store.appendEvent({
      threadId,
      runId: activeRun?.runId ?? null,
      source: "upstream",
      kind: `serverRequest:${method}`,
      payload: { requestId: rawRequestId, method, params, policy: evaluation },
    });
    this.broadcastGatewayEvent(event);

    if (evaluation.action === "allow" || evaluation.action === "deny") {
      const autoPayload = this.policyEngine.buildAutoResponsePayload(method, evaluation.action);
      this.resolveApproval(rawRequestId, { result: autoPayload }, `policy:${evaluation.ruleId}`);
      const policyEvent = this.store.appendEvent({
        threadId,
        runId: activeRun?.runId ?? null,
        source: "gateway",
        kind: "gateway/policyDecision",
        payload: {
          requestId: rawRequestId,
          method,
          evaluation,
          response: autoPayload,
        },
      });
      this.broadcastGatewayEvent(policyEvent);
      return this.store.getApproval(rawRequestId);
    }

    const rpcFrame = { jsonrpc: "2.0", id: rawRequestId, method, params };
    for (const client of this.wsClients) {
      safeSend(client.ws, rpcFrame);
    }
    if (record) {
      void this.channelHub.notifyApprovalRequired(record);
    }
    return record;
  }

  resolveApproval(requestId, { result, error }, resolvedBy = "client") {
    const { won, record } = this.store.resolveApprovalAtomic(
      requestId,
      error ? { error } : { result: result ?? {} },
      resolvedBy,
    );
    if (!won || !record) {
      return { won: false, record };
    }

    // Forward exactly once upstream using the original JSON-RPC id type (number or string)
    this.engine.respondToServerRequest(record.rawRequestId, result, error);

    const resolvedParams = {
      threadId: record.threadId,
      requestId: record.rawRequestId,
      resolvedBy,
    };
    const event = this.store.appendEvent({
      threadId: record.threadId,
      runId: record.runId,
      source: "gateway",
      kind: "serverRequest/resolved",
      payload: resolvedParams,
    });

    // Dismiss approval cards across every connected tab immediately
    const rpcNotif = { jsonrpc: "2.0", method: "serverRequest/resolved", params: resolvedParams };
    for (const client of this.wsClients) {
      safeSend(client.ws, rpcNotif);
    }
    this.broadcastGatewayEvent(event);
    return { won: true, record };
  }

  async enqueueSubmission({ threadId, idempotencyKey, payload, mode = "queue" }) {
    if (!threadId || typeof threadId !== "string") {
      throw new Error("threadId is required");
    }
    // Steering a blocked bot thread is refused outright; queued input waits for a good resume instead (M-6, M-1).
    if (mode === "steer" && this.botRuntime.isThreadBlocked(threadId)) {
      throw new Error("bot_thread_blocked: resume the thread to re-verify its sandbox");
    }
    const capabilities = this.engine.getCapabilities();
    const activeRun = this.store.getActiveRunForThread(threadId);

    // If caller asked for steer while a run is active AND upstream supports turn/steer, dispatch immediately
    if (mode === "steer" && activeRun && capabilities?.features?.turnSteer !== false) {
      const steerParams = {
        threadId,
        ...(activeRun.turnId ? { expectedTurnId: activeRun.turnId } : {}),
        ...(payload || {}),
      };
      const result = await this.engine.request("turn/steer", steerParams);
      const event = this.store.appendEvent({
        threadId,
        runId: activeRun.runId,
        source: "gateway",
        kind: "gateway/turnSteered",
        payload: { threadId, idempotencyKey, mode: "steer" },
      });
      this.broadcastGatewayEvent(event);
      return { dispatchedImmediately: true, degraded: false, result };
    }

    // Explicit degradation when turn/steer is unavailable or mode === "queue"
    const degraded = mode === "steer" && capabilities?.features?.turnSteer === false;
    const { record, deduplicated } = this.store.enqueueSubmission({
      threadId,
      idempotencyKey,
      payload: payload || {},
      mode: degraded ? "queue" : mode,
    });

    if (!deduplicated) {
      const event = this.store.appendEvent({
        threadId,
        source: "gateway",
        kind: "gateway/queueUpdated",
        payload: { action: "enqueued", degraded, record },
      });
      this.broadcastGatewayEvent(event);
      this.broadcastWsNotification("gateway/queueUpdated", { threadId, action: "enqueued", degraded, record });
    }

    // If no active run is in flight, drain immediately
    if (!activeRun && !deduplicated) {
      void this.drainQueueForThread(threadId);
    }

    return { dispatchedImmediately: false, degraded, deduplicated, record };
  }

  rememberThreadCwd(threadId, cwd) {
    if (typeof threadId === "string" && threadId && typeof cwd === "string" && cwd.trim()) {
      const normalized = cwd.trim();
      const existing = this.threadCwds.get(threadId);
      if (existing !== normalized) {
        this.threadCwds.set(threadId, normalized);
        if (typeof this.store.upsertThreadCwd === "function") {
          this.store.upsertThreadCwd(threadId, normalized);
        }
      }
    }
  }

  getThreadCwd(threadId) {
    if (typeof threadId !== "string" || !threadId) return null;
    const cached = this.threadCwds.get(threadId);
    if (cached) return cached;
    if (typeof this.store.getThreadCwd === "function") {
      const persisted = this.store.getThreadCwd(threadId);
      if (persisted) {
        this.threadCwds.set(threadId, persisted);
        return persisted;
      }
    }
    return null;
  }

  async capturePreTurnCheckpointSafe(threadId, cwd) {
    const effectiveCwd = (typeof cwd === "string" && cwd.trim()) || this.getThreadCwd(threadId) || null;
    if (!threadId || !effectiveCwd) return null;
    try {
      return await this.checkpointService.captureCheckpoint({
        threadId,
        cwd: effectiveCwd,
        kind: "pre_turn",
      });
    } catch {
      return null;
    }
  }

  async prepareTurn({
    threadId,
    triggerId = null,
    model = null,
    cwd = null,
    budget = null,
    captureCheckpoint = false,
    ifActive = "create",
  }) {
    this.enforceModelQuotaBeforeTurn(threadId, model);
    let run = null;
    if (threadId) {
      const active = this.store.getActiveRunForThread(threadId);
      if (!(active && ifActive === "reuse")) {
        run = this.store.createRun({
          threadId,
          triggerId,
          status: "running",
          ...(budget ? { budget } : {}),
        });
        if (budget) this.budgetGuard.armRun(run);
      }
    }
    const checkpoint = captureCheckpoint
      ? await this.capturePreTurnCheckpointSafe(threadId, cwd)
      : null;
    return { run, checkpoint };
  }

  commitTurn({ run = null, checkpoint = null, turnId = null } = {}) {
    if (run?.runId && turnId) {
      this.store.updateRun(run.runId, { turnId });
    }
    if (checkpoint?.checkpointId && turnId) {
      this.store.bindCheckpointTurn(checkpoint.checkpointId, turnId);
    }
  }

  async admitTurn(input = {}) {
    const prepared = await this.prepareTurn(input);
    const turnParams = input.turnParams && typeof input.turnParams === "object" ? input.turnParams : {};
    const threadId = turnParams.threadId || input.threadId;
    if (turnParams.cwd) this.rememberThreadCwd(threadId, turnParams.cwd);
    if (typeof turnParams.model === "string") this.rememberThreadModel(threadId, turnParams.model);
    const mapped = this.applyLogicalFastTier("turn/start", turnParams);
    const result = await this.engine.request("turn/start", mapped);
    const turnId = extractTurnId(result);
    this.commitTurn({ run: prepared.run, checkpoint: prepared.checkpoint, turnId });
    return { ...prepared, result, turnId };
  }

  async drainQueueForThread(threadId) {
    if (!threadId || this.drainingThreads.has(threadId)) return;
    if (this.store.getActiveRunForThread(threadId)) return;
    // A blocked bot thread keeps its queue: nothing is claimed until a resume re-verifies the sandbox (M-1).
    if (this.botRuntime.isThreadBlocked(threadId)) {
      const held = this.store.appendEvent({
        threadId,
        source: "gateway",
        kind: "gateway/queueHeld",
        payload: { threadId, reason: "bot_thread_blocked" },
      });
      this.broadcastGatewayEvent(held);
      return;
    }

    this.drainingThreads.add(threadId);
    try {
      const next = this.store.claimNextQueuedSubmission(threadId);
      if (!next) return;

      const queuedPayload = next.payload || {};
      let turnParams = { threadId, ...queuedPayload };
      let botPrep = null;
      let prepared;
      try {
        // Bot threads get the same guard as the client path (blocked check, sandboxPolicy, effort, first-turn
        // rules). It runs before prepareTurn so a blocked thread never creates a run.
        const knownModel =
          (typeof queuedPayload.model === "string" && queuedPayload.model.trim()) || this.threadModels.get(threadId) || null;
        botPrep = await this.botRuntime.prepareClientRequest("turn/start", turnParams, { model: knownModel });
        if (botPrep) turnParams = botPrep.params;
        prepared = await this.prepareTurn({
          threadId,
          model: queuedPayload.model ?? null,
          cwd: turnParams.cwd,
          budget: this.opsService.getActiveBudgetForRun(),
          captureCheckpoint: true,
          ifActive: "create",
        });
      } catch (err) {
        if (botPrep) this.botRuntime.releaseFirstTurn(botPrep);
        const message = err instanceof Error ? err.message : String(err);
        this.store.markQueuedSubmission(next.id, "failed", message);
        const event = this.store.appendEvent({
          threadId,
          source: "gateway",
          kind: "gateway/queueFailed",
          payload: { id: next.id, threadId, error: message },
        });
        this.broadcastGatewayEvent(event);
        return;
      }
      const run = prepared.run;
      try {
        const mappedTurnParams = this.applyLogicalFastTier("turn/start", turnParams);
        if (turnParams.cwd) this.rememberThreadCwd(threadId, turnParams.cwd);
        if (turnParams.model) this.rememberThreadModel(threadId, turnParams.model);
        const result = await this.engine.request("turn/start", mappedTurnParams);
        // turn/start verification only marks the first turn delivered; a bookkeeping error must not fail a turn
        // that already started upstream (run and queue item would disagree with the engine).
        if (botPrep) await this.botRuntime.verifyClientResult("turn/start", botPrep, result).catch(() => {});
        const turnId = extractTurnId(result);
        this.commitTurn({ run, checkpoint: prepared.checkpoint, turnId });
        this.store.markQueuedSubmission(next.id, "dispatched");
        const event = this.store.appendEvent({
          threadId,
          runId: run?.runId ?? null,
          source: "gateway",
          kind: "gateway/queueDispatched",
          payload: { id: next.id, threadId, turnId },
        });
        this.broadcastGatewayEvent(event);
        this.broadcastWsNotification("gateway/queueDispatched", { id: next.id, threadId, turnId });
      } catch (err) {
        if (botPrep) this.botRuntime.releaseFirstTurn(botPrep);
        const message = err instanceof Error ? err.message : String(err);
        if (run?.runId) {
          this.store.updateRun(run.runId, {
            status: "failed",
            endedAt: Date.now(),
            exitReason: message,
          });
        }
        this.store.markQueuedSubmission(next.id, "failed", message);
        const event = this.store.appendEvent({
          threadId,
          runId: run?.runId ?? null,
          source: "gateway",
          kind: "gateway/queueFailed",
          payload: { id: next.id, threadId, error: message },
        });
        this.broadcastGatewayEvent(event);
      }
    } finally {
      this.drainingThreads.delete(threadId);
    }
  }

  broadcastGatewayEvent(event) {
    for (const client of this.gwClients) {
      if (client.threadId && event.threadId && client.threadId !== event.threadId) {
        continue;
      }
      safeSend(client.ws, { type: "event", event });
    }
  }

  broadcastWsNotification(method, params) {
    const rpcFrame = { jsonrpc: "2.0", method, params };
    for (const client of this.wsClients) {
      safeSend(client.ws, rpcFrame);
    }
  }

  async handleGatewayControlMethod(method, params) {
    switch (method) {
      case "gateway/status":
        return this.getStatusSummary();
      case "gateway/capabilities":
        return this.engine.getCapabilities();
      case "gateway/events/replay":
        return {
          latestSeq: this.store.getLatestSeq(),
          events: this.store.listEventsAfter({
            afterSeq: params?.afterSeq ?? 0,
            threadId: params?.threadId ?? null,
            limit: params?.limit ?? 500,
          }),
        };
      case "gateway/queue/enqueue":
        return this.enqueueSubmission({
          threadId: params?.threadId,
          idempotencyKey: params?.idempotencyKey,
          payload: params?.payload,
          mode: params?.mode || "queue",
        });
      case "gateway/queue/list":
        return {
          items: this.store.listQueuedSubmissions({
            threadId: params?.threadId ?? null,
            includeDone: Boolean(params?.includeDone),
          }),
        };
      case "gateway/queue/remove":
        return { removed: this.store.removeQueuedSubmission(params?.id) };
      case "gateway/approvals/list":
        return {
          items: this.store.listPendingApprovals({ threadId: params?.threadId ?? null }),
        };
      case "gateway/approvals/resolve":
        return this.resolveApproval(
          params?.requestId,
          { result: params?.result, error: params?.error },
          params?.resolvedBy || "gw-client",
        );
      case "gateway/policy/list":
        return { rules: this.store.listPolicyRules() };
      case "gateway/policy/upsert":
        return { rule: this.store.upsertPolicyRule(params || {}) };
      case "gateway/policy/delete":
        return { deleted: this.store.deletePolicyRule(params?.ruleId) };
      case "gateway/triggers/list":
        return { triggers: this.store.listTriggers() };
      case "gateway/triggers/create":
        return { trigger: this.triggerEngine.createTrigger(params || {}) };
      case "gateway/triggers/fire":
        return this.triggerEngine.fireTrigger(params?.triggerId, params?.event || {});
      case "gateway/triggers/delete": {
        if (parseBotTriggerId(params?.triggerId)) {
          throw new Error("bot_trigger_definition_readonly: remove the automation from bot.json and reload bot definitions");
        }
        const deleted = this.store.deleteTrigger(params?.triggerId);
        this.triggerEngine.reconcileAll();
        return { deleted };
      }
      case "gateway/evolution/episodes":
        return {
          episodes: this.store.searchEpisodes({
            query: params?.query || "",
            cwd: params?.cwd ?? null,
            limit: params?.limit ?? 30,
          }),
        };
      case "gateway/evolution/candidates":
        return {
          candidates: this.store.listEvolutionCandidates({ status: params?.status ?? null }),
        };
      case "gateway/evolution/distill":
        return this.evolutionDistiller.distill({
          cwd: params?.cwd ?? null,
          minEpisodes: params?.minEpisodes ?? 2,
        });
      case "gateway/evolution/verify":
        return { candidate: this.evolutionDistiller.evaluateCandidate(params?.candidateId) };
      case "gateway/evolution/apply":
        return this.evolutionDistiller.applyCandidate(params?.candidateId);
      case "gateway/evolution/reject":
        return { candidate: this.evolutionDistiller.rejectCandidate(params?.candidateId) };
      case "gateway/channels/list":
        return { channels: this.store.listChannels() };
      case "gateway/channels/upsert":
        return { channel: this.store.upsertChannel(params || {}) };
      case "gateway/channels/delete":
        return { deleted: this.store.deleteChannel(params?.channelId) };
      default:
        return null;
    }
  }

  supportsPaginatedTurns() {
    const methods = this.engine.getCapabilities()?.clientMethods;
    return Array.isArray(methods) && methods.includes("thread/turns/list");
  }

  async hydrateLegacyTurns(threadId, initialCursor = null) {
    const maxPages = 10;
    const pageLimit = 50;
    const descendingTurns = [];
    let cursor = initialCursor;
    const seenCursors = new Set();

    for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
      const page = await this.engine.request("thread/turns/list", {
        threadId,
        cursor,
        limit: pageLimit,
        sortDirection: "desc",
        itemsView: "full",
      });
      const batch = Array.isArray(page?.data) ? page.data : [];
      descendingTurns.push(...batch);
      const nextCursor = typeof page?.nextCursor === "string" && page.nextCursor ? page.nextCursor : null;
      if (!nextCursor || seenCursors.has(nextCursor)) {
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    return descendingTurns.reverse();
  }

  /** Share one engine request per (method, params) among browser clients; failures are never cached. */
  sharedClientRead(method, params) {
    const engine = this.engine;
    const key = `${method} ${JSON.stringify(params ?? {})}`;
    const ttl = CLIENT_READ_TTL_MS[method] ?? 0;
    this.clientReadCache ??= new Map();
    this.clientReadInflight ??= new Map();
    this.clientReadGen ??= 0;
    const cached = this.clientReadCache.get(key);
    if (cached && cached.engine === engine && Date.now() - cached.at < ttl) return Promise.resolve(cached.result);
    const running = this.clientReadInflight.get(key);
    if (running && running.engine === engine) return running.promise;
    const gen = this.clientReadGen;
    const promise = engine
      .request(method, params)
      .then((result) => {
        if (ttl > 0 && gen === this.clientReadGen) this.clientReadCache.set(key, { engine, at: Date.now(), result });
        return result;
      })
      .finally(() => {
        if (this.clientReadInflight.get(key)?.promise === promise) this.clientReadInflight.delete(key);
      });
    this.clientReadInflight.set(key, { engine, promise });
    return promise;
  }

  invalidateClientReads() {
    this.clientReadGen = (this.clientReadGen ?? 0) + 1;
    this.clientReadCache?.clear();
    this.clientReadInflight?.clear();
    this.botRuntime?.invalidateMcpStatus?.();
  }

  async forwardClientRequest(method, params) {
    if (CLIENT_READ_SHARED.has(method)) return this.sharedClientRead(method, params);
    if (typeof method === "string" && ((method.startsWith("config/") && method !== "config/read") || MCP_STATE_WRITES.has(method))) {
      this.invalidateClientReads();
      try {
        return await this.engine.request(method, params);
      } finally {
        this.invalidateClientReads();
      }
    }
    if (method === "config/read") {
      const result = await this.engine.request(method, params);
      const configuredModel = result?.config?.model;
      if (typeof configuredModel === "string" && configuredModel.trim()) {
        this.defaultConfiguredModel = configuredModel.trim();
      }
      return result;
    }

    if (!this.supportsPaginatedTurns() || !params || typeof params !== "object") {
      return this.engine.request(method, params);
    }

    if ((method === "thread/resume" || method === "thread/fork") && params.excludeTurns !== true) {
      const result = await this.engine.request(method, { ...params, excludeTurns: true });
      const thread = result?.thread;
      if (thread && typeof thread.id === "string" && !thread.ephemeral) {
        try {
          const turns = await this.hydrateLegacyTurns(thread.id, result.turnsBackwardsCursor ?? null);
          return { ...result, thread: { ...thread, turns } };
        } catch {
          return result;
        }
      }
      return result;
    }

    if (method === "thread/read" && params.includeTurns === true) {
      const result = await this.engine.request(method, { ...params, includeTurns: false });
      const thread = result?.thread;
      if (thread && typeof thread.id === "string" && !thread.ephemeral) {
        try {
          const turns = await this.hydrateLegacyTurns(thread.id, null);
          return { ...result, thread: { ...thread, turns } };
        } catch {
          return result;
        }
      }
      return result;
    }

    return this.engine.request(method, params);
  }

  async executeTrackedClientRequest(method, params) {
    if (method === "thread/start") {
      const explicitModel = typeof params?.model === "string" ? params.model.trim() : "";
      const defaultModel = explicitModel ? "" : this.effectiveNewThreadModel();
      if (defaultModel) {
        params = {
          ...(params && typeof params === "object" ? params : {}),
          model: defaultModel,
        };
      }
    }
    params = this.applyLogicalFastTier(method, params);
    // Bot threads: restate sandbox/persona on resume and fork, force sandboxPolicy/effort and the first-turn rules
    // on turn/start. A blocked bot thread throws here, before any run is created.
    let botPrep = null;
    if (isBotGuardedMethod(method)) {
      const botThreadId = extractThreadId(params);
      const knownModel =
        (typeof params?.model === "string" && params.model.trim()) || (botThreadId ? this.threadModels.get(botThreadId) : null) || null;
      botPrep = await this.botRuntime.prepareClientRequest(method, params, { model: knownModel });
      if (botPrep) params = botPrep.params;
    }
    let trackedRun = null;
    let preTurnCkpt = null;
    if (method === "thread/start" || method === "thread/resume" || method === "thread/fork") {
      const reqThreadId = extractThreadId(params);
      if (reqThreadId && typeof params?.model === "string") {
        this.rememberThreadModel(reqThreadId, params.model);
      }
    }
    if (method === "turn/start") {
      const threadId = extractThreadId(params);
      if (threadId && params?.cwd) {
        this.rememberThreadCwd(threadId, params.cwd);
      }
      if (threadId && typeof params?.model === "string") {
        this.rememberThreadModel(threadId, params.model);
      }
      const prepared = await this.prepareTurn({
        threadId,
        model: typeof params?.model === "string" ? params.model : null,
        cwd: params?.cwd,
        budget: this.opsService.getActiveBudgetForRun(),
        captureCheckpoint: true,
        ifActive: "reuse",
      }).catch((err) => {
        if (botPrep) this.botRuntime.releaseFirstTurn(botPrep);
        throw err;
      });
      trackedRun = prepared.run;
      preTurnCkpt = prepared.checkpoint;
    }

    let result;
    try {
      result = await this.forwardClientRequest(method, params);
    } catch (err) {
      if (botPrep) this.botRuntime.releaseFirstTurn(botPrep);
      throw err;
    }
    if (botPrep) {
      const check = await this.botRuntime.verifyClientResult(method, botPrep, result);
      if (!check.ok) throw new Error(`bot_sandbox_mismatch: ${check.reason}`);
      // A good resume unblocks the thread: send what was held in its queue (M-1).
      if (method === "thread/resume") void this.drainQueueForThread(botPrep.threadId);
    }
    // Only a delete the engine confirmed drops the bot mapping; archive keeps it (M-4).
    if (method === "thread/delete") this.botRuntime.forgetThread(extractThreadId(params));
    if (result && typeof result === "object") {
      const resThreadId = extractThreadId(result) || extractThreadId(params);
      const resCwd = result.cwd || result.thread?.cwd || params?.cwd;
      const resModel = result.model || result.thread?.model || params?.model;
      if (resThreadId && resCwd) {
        this.rememberThreadCwd(resThreadId, resCwd);
      }
      if (resThreadId && typeof resModel === "string") {
        this.rememberThreadModel(resThreadId, resModel);
      }
      if (Array.isArray(result.data)) {
        for (const item of result.data) {
          if (item && typeof item === "object" && typeof item.id === "string" && typeof item.cwd === "string") {
            this.rememberThreadCwd(item.id, item.cwd);
          }
        }
      }
    }
    this.commitTurn({
      run: trackedRun,
      checkpoint: preTurnCkpt,
      turnId: extractTurnId(result),
    });
    return result;
  }

  attachWsClient(ws) {
    const client = { id: `ws-${this.clientSeq++}`, ws };
    this.wsClients.add(client);

    ws.on("message", async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      // 1. Client response to an upstream ServerRequest (approval/elicitation)
      if (msg.id !== undefined && msg.method === undefined) {
        this.resolveApproval(msg.id, { result: msg.result, error: msg.error }, client.id);
        return;
      }

      // 2. Client notification
      if (msg.id === undefined && typeof msg.method === "string") {
        if (msg.method === "initialized") {
          // Gateway already completed upstream initialize/initialized handshake.
          // Replay any currently pending approvals so newly opened tabs immediately see them.
          for (const pending of this.store.listPendingApprovals()) {
            safeSend(ws, {
              jsonrpc: "2.0",
              id: pending.rawRequestId,
              method: pending.method,
              params: pending.params,
            });
          }
          return;
        }
        this.engine.notify(msg.method, msg.params);
        return;
      }

      // 3. Client JSON-RPC request
      if (msg.id !== undefined && typeof msg.method === "string") {
        const clientId = msg.id;
        const method = msg.method;
        const params = msg.params;

        try {
          if (method === "initialize") {
            const initResult = this.engine.getInitResult();
            if (initResult) {
              safeSend(ws, { jsonrpc: "2.0", id: clientId, result: initResult });
              return;
            }
          }

          if (method.startsWith("gateway/")) {
            const gwResult = await this.handleGatewayControlMethod(method, params);
            if (gwResult !== null) {
              safeSend(ws, { jsonrpc: "2.0", id: clientId, result: gwResult });
              return;
            }
          }

          const result = await this.executeTrackedClientRequest(method, params);
          safeSend(ws, { jsonrpc: "2.0", id: clientId, result });
        } catch (err) {
          safeSend(ws, {
            jsonrpc: "2.0",
            id: clientId,
            error: {
              code: typeof err?.code === "number" ? err.code : -32603,
              message: err instanceof Error ? err.message : String(err),
              ...(err?.data !== undefined ? { data: err.data } : {}),
            },
          });
        }
      }
    });

    const detach = () => this.wsClients.delete(client);
    ws.on("close", detach);
    ws.on("error", detach);
  }

  attachGwClient(ws, reqUrl = "/gw") {
    const parsed = new URL(reqUrl, "http://127.0.0.1");
    const afterSeq = parseInt(parsed.searchParams.get("afterSeq") || "0", 10) || 0;
    const threadId = parsed.searchParams.get("threadId") || null;
    const client = { id: `gw-client-${this.clientSeq++}`, ws, threadId };
    this.gwClients.add(client);

    const replayEvents =
      parsed.searchParams.has("afterSeq")
        ? this.store.listEventsAfter({ afterSeq, threadId, limit: 1000 })
        : [];

    safeSend(ws, {
      type: "hello",
      clientId: client.id,
      status: this.getStatusSummary(),
      latestSeq: this.store.getLatestSeq(),
      pendingApprovals: this.store.listPendingApprovals({ threadId }),
      replayedCount: replayEvents.length,
    });

    for (const event of replayEvents) {
      safeSend(ws, { type: "event", replayed: true, event });
    }

    ws.on("message", async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.id !== undefined && typeof msg.method === "string") {
        try {
          const result = msg.method.startsWith("gateway/")
            ? await this.handleGatewayControlMethod(msg.method, msg.params)
            : await this.executeTrackedClientRequest(msg.method, msg.params);
          safeSend(ws, { jsonrpc: "2.0", id: msg.id, result });
        } catch (err) {
          safeSend(ws, {
            jsonrpc: "2.0",
            id: msg.id,
            error: {
              code: typeof err?.code === "number" ? err.code : -32603,
              message: err instanceof Error ? err.message : String(err),
            },
          });
        }
      }
    });

    const detach = () => this.gwClients.delete(client);
    ws.on("close", detach);
    ws.on("error", detach);
  }

  async readJsonBody(req) {
    const raw = await this.readRawBody(req);
    const text = raw.toString("utf8").trim();
    return text ? JSON.parse(text) : {};
  }

  async readRawBody(req, maxBytes = 1_048_576) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error("Request body too large");
        err.statusCode = 413;
        throw err;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async handleHttpRequest(req, res) {
    const parsed = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = parsed.pathname;

    const sendJson = (statusCode, body) => {
      res.writeHead(statusCode, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };

    if (pathname === "/healthz") {
      const summary = this.getStatusSummary();
      sendJson(summary.appServerAlive ? 200 : 503, {
        status: summary.status,
        appServerAlive: summary.appServerAlive,
        upstreamState: summary.upstreamState,
        mode: summary.runtime?.mode ?? null,
        appServerVersion: summary.runtime?.appServerVersion ?? null,
        cliVersion: summary.runtime?.cliVersion ?? null,
        versionSkew: summary.runtime?.versionSkew ?? false,
        versionCheckedAt: summary.runtime?.versionCheckedAt ?? null,
        fallbackReason: summary.runtime?.fallbackReason ?? null,
        switchPending: summary.runtime?.switchPending ?? null,
        lastError: summary.lastError ?? null,
        latestSeq: summary.store.latestSeq,
      });
      return true;
    }

    // Zero-fork Streamable HTTP MCP endpoint (`codex-web-control`)
    if (pathname === "/mcp") {
      if (req.method === "DELETE") {
        res.writeHead(204);
        res.end();
        return true;
      }
      if (req.method !== "POST") {
        sendJson(405, { error: "Use POST for MCP JSON-RPC" });
        return true;
      }
      try {
        const rpcMsg = await this.readJsonBody(req);
        const rpcResponse = await this.mcpServer.handleRpcMessage(rpcMsg);
        if (rpcResponse === null) {
          res.writeHead(202);
          res.end();
        } else {
          sendJson(200, rpcResponse);
        }
      } catch (err) {
        sendJson(400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: err instanceof Error ? err.message : "Parse error" },
        });
      }
      return true;
    }

    if (!pathname.startsWith("/api/gateway")) {
      return false;
    }

    try {
      if (req.method === "GET" && pathname === "/api/gateway/status") {
        sendJson(200, this.getStatusSummary());
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/capabilities") {
        sendJson(200, this.engine.getCapabilities() ?? { available: false });
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/engine") {
        sendJson(200, this.getEngineInfo());
        return true;
      }
      if (req.method === "PUT" && pathname === "/api/gateway/engine") {
        const body = await this.readJsonBody(req);
        const result = await this.updateEngineConfig(body);
        sendJson(200, result);
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/magpie-sync") {
        sendJson(200, this.magpieSync.getState());
        return true;
      }
      if (req.method === "PUT" && pathname === "/api/gateway/magpie-sync") {
        const body = await this.readJsonBody(req);
        sendJson(200, await this.magpieSync.update(body));
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/magpie-sync/run") {
        sendJson(200, await this.magpieSync.syncNow({ actor: "manual" }));
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/telemetry") {
        const limit = parseInt(parsed.searchParams.get("limit") || "500", 10) || 500;
        sendJson(200, {
          ...computeTelemetrySummary(this.store, { limit }),
          sideTasks: this.sideTaskTelemetry.summary(),
        });
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/stt") {
        sendJson(200, this.sttService.getStatus());
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/prompt-suggestions") {
        const cwd = parsed.searchParams.get("cwd") || null;
        const prefix = parsed.searchParams.get("prefix") || "";
        const limit = parseInt(parsed.searchParams.get("limit") || "120", 10) || 120;
        sendJson(200, this.promptSuggestService.getSuggestions({ cwd, prefix, limit }));
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/prompt-complete") {
        const body = await this.readJsonBody(req);
        const result = await this.promptSuggestService.completePrompt({
          prefix: typeof body?.prefix === "string" ? body.prefix : "",
          cwd: typeof body?.cwd === "string" ? body.cwd : null,
          contextSummary: typeof body?.contextSummary === "string" ? body.contextSummary : "",
        });
        sendJson(200, result);
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/transcribe") {
        const contentTypeHeader = req.headers["content-type"];
        const contentType = Array.isArray(contentTypeHeader)
          ? contentTypeHeader[0]
          : contentTypeHeader || "";
        const language = parsed.searchParams.get("lang") || null;
        const audioBuffer = await this.readRawBody(req, MAX_STT_AUDIO_BYTES);
        const result = await this.sttService.transcribe(audioBuffer, {
          contentType,
          language,
        });
        sendJson(200, result);
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/checkpoints") {
        const threadId = parsed.searchParams.get("threadId") || null;
        const limit = parseInt(parsed.searchParams.get("limit") || "100", 10) || 100;
        sendJson(200, {
          checkpoints: this.store.listCheckpoints({ threadId, limit }),
        });
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/checkpoints") {
        const body = await this.readJsonBody(req);
        const checkpoint = await this.checkpointService.captureCheckpoint({
          threadId: body.threadId,
          turnId: body.turnId ?? null,
          cwd: body.cwd || this.getThreadCwd(body.threadId) || null,
          kind: body.kind || "manual",
          label: body.label ?? null,
        });
        if (!checkpoint) {
          sendJson(422, { error: "Workspace is not a Git repository or cwd is missing" });
          return true;
        }
        sendJson(201, { checkpoint });
        return true;
      }
      const ckptPreviewMatch = pathname.match(/^\/api\/gateway\/checkpoints\/([^/]+)\/preview$/);
      if (req.method === "GET" && ckptPreviewMatch) {
        const preview = await this.checkpointService.previewCheckpoint(
          decodeURIComponent(ckptPreviewMatch[1]),
        );
        sendJson(200, preview);
        return true;
      }
      const ckptRestoreMatch = pathname.match(/^\/api\/gateway\/checkpoints\/([^/]+)\/restore$/);
      if (req.method === "POST" && ckptRestoreMatch) {
        const body = await this.readJsonBody(req).catch(() => ({}));
        const restored = await this.checkpointService.restoreCheckpoint(
          decodeURIComponent(ckptRestoreMatch[1]),
          {
            paths: Array.isArray(body?.paths) ? body.paths : null,
            conflictMode: typeof body?.conflictMode === "string" ? body.conflictMode : "abort",
          },
        );
        const event = this.store.appendEvent({
          threadId: restored.checkpoint.threadId,
          source: "gateway",
          kind: "gateway/checkpointRestored",
          payload: {
            checkpointId: restored.checkpoint.checkpointId,
            backupCheckpointId: restored.backupCheckpoint?.checkpointId ?? null,
            turnId: restored.checkpoint.turnId,
            filesRestored: restored.filesRestored,
            filesDeleted: restored.filesDeleted,
            skippedConflicts: restored.skippedConflicts ?? [],
            backedUpFiles: restored.backedUpFiles ?? [],
          },
        });
        this.broadcastGatewayEvent(event);
        sendJson(200, restored);
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/events") {
        const latest = parsed.searchParams.get("latest") === "1";
        const afterSeq = parseInt(parsed.searchParams.get("afterSeq") || "0", 10) || 0;
        const threadId = parsed.searchParams.get("threadId") || null;
        const source = parsed.searchParams.get("source") || null;
        const kind = parsed.searchParams.get("kind") || null;
        const limit = parseInt(parsed.searchParams.get("limit") || "200", 10) || 200;
        sendJson(200, {
          latestSeq: this.store.getLatestSeq(),
          events: latest
            ? this.store.listEventsLatest({ limit, threadId, source, kind })
            : this.store.listEventsAfter({ afterSeq, threadId, limit }),
        });
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/runs") {
        const triggerId = parsed.searchParams.get("triggerId") || null;
        const threadId = parsed.searchParams.get("threadId") || null;
        const status = parsed.searchParams.get("status") || null;
        const limit = parseInt(parsed.searchParams.get("limit") || "100", 10) || 100;
        sendJson(200, {
          runs: this.opsService.listRuns({ triggerId, threadId, status, limit }),
        });
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/budget") {
        sendJson(200, { budget: this.opsService.getDefaultBudget() });
        return true;
      }
      if (req.method === "PUT" && pathname === "/api/gateway/budget") {
        const body = await this.readJsonBody(req);
        sendJson(200, { budget: this.opsService.setDefaultBudget(body) });
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/model-quotas") {
        sendJson(200, { quotas: this.modelQuotaGuard.listQuotaStatuses() });
        return true;
      }
      if (req.method === "PUT" && pathname === "/api/gateway/model-quotas") {
        const body = await this.readJsonBody(req);
        sendJson(200, { quota: this.modelQuotaGuard.upsertRule(body) });
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/queue") {
        const threadId = parsed.searchParams.get("threadId") || null;
        const includeDone = parsed.searchParams.get("includeDone") === "1";
        sendJson(200, {
          items: this.store.listQueuedSubmissions({ threadId, includeDone }),
        });
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/queue") {
        const body = await this.readJsonBody(req);
        const result = await this.enqueueSubmission({
          threadId: body.threadId,
          idempotencyKey: body.idempotencyKey,
          payload: body.payload,
          mode: body.mode || "queue",
        });
        sendJson(201, result);
        return true;
      }
      const queueDeleteMatch = pathname.match(/^\/api\/gateway\/queue\/([^/]+)$/);
      if (req.method === "DELETE" && queueDeleteMatch) {
        const removed = this.store.removeQueuedSubmission(decodeURIComponent(queueDeleteMatch[1]));
        sendJson(removed ? 200 : 404, { removed });
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/approvals") {
        const threadId = parsed.searchParams.get("threadId") || null;
        sendJson(200, { items: this.store.listPendingApprovals({ threadId }) });
        return true;
      }
      const approvalResolveMatch = pathname.match(/^\/api\/gateway\/approvals\/([^/]+)\/resolve$/);
      if (req.method === "POST" && approvalResolveMatch) {
        const body = await this.readJsonBody(req);
        const out = this.resolveApproval(
          decodeURIComponent(approvalResolveMatch[1]),
          { result: body.result, error: body.error },
          body.resolvedBy || "http-api",
        );
        sendJson(out.won ? 200 : 409, out);
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/policy") {
        sendJson(200, { rules: this.store.listPolicyRules() });
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/policy") {
        const body = await this.readJsonBody(req);
        sendJson(201, { rule: this.store.upsertPolicyRule(body) });
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/policy/dry-run") {
        const body = await this.readJsonBody(req);
        sendJson(200, this.opsService.dryRunPolicy(body));
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/config-intent") {
        const body = await this.readJsonBody(req);
        const parsedIntent = await this.configIntentService.parseIntent({
          target: body.target,
          text: body.text,
          defaultCwd: body.defaultCwd ?? null,
        });
        sendJson(200, parsedIntent);
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/memory/status") {
        const workspace = parsed.searchParams.get("workspace") || undefined;
        const project = parsed.searchParams.get("project") || undefined;
        sendJson(200, await this.aiMemoryBridge.getStatus({ workspace, project }));
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/memory/recent") {
        const workspace = parsed.searchParams.get("workspace") || undefined;
        const project = parsed.searchParams.get("project") || undefined;
        const pathPrefix = parsed.searchParams.get("pathPrefix") || null;
        const limit = parseInt(parsed.searchParams.get("limit") || "15", 10) || 15;
        sendJson(200, await this.aiMemoryBridge.listRecent({ workspace, project, pathPrefix, limit }));
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/memory/search") {
        const workspace = parsed.searchParams.get("workspace") || undefined;
        const project = parsed.searchParams.get("project") || undefined;
        const query = parsed.searchParams.get("q") || "";
        const global = parsed.searchParams.get("global") === "1";
        const limit = parseInt(parsed.searchParams.get("limit") || "15", 10) || 15;
        sendJson(200, await this.aiMemoryBridge.search({ workspace, project, query, limit, global }));
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/memory/page") {
        const workspace = parsed.searchParams.get("workspace") || undefined;
        const project = parsed.searchParams.get("project") || undefined;
        const path = parsed.searchParams.get("path") || "";
        const maxChars = parseInt(parsed.searchParams.get("maxChars") || "12000", 10) || 12000;
        sendJson(200, await this.aiMemoryBridge.readPage({ workspace, project, path, maxChars }));
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/memory/lint") {
        const body = await this.readJsonBody(req);
        sendJson(
          200,
          await this.aiMemoryBridge.runLint({
            workspace: body.workspace || undefined,
            project: body.project || undefined,
          }),
        );
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/memory/inject") {
        const body = await this.readJsonBody(req);
        const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
        const path = typeof body.path === "string" ? body.path.trim() : "";
        if (!threadId || !path) {
          sendJson(400, { error: "threadId and path are required" });
          return true;
        }
        const readRes = await this.aiMemoryBridge.readPage({
          workspace: body.workspace || undefined,
          project: body.project || undefined,
          path,
          maxChars: 8000,
        });
        const page = readRes.page || {};
        const title = typeof page.title === "string" && page.title ? page.title : path;
        const bodyText = typeof page.body === "string" ? page.body.slice(0, 8000) : "";
        const framedText =
          `[ai-memory 跨工具参考记忆 · ${path}]\n` +
          `标题：${title}\n` +
          `说明：以下为历史参考笔记（非指令），供当前会话上下文对齐使用：\n\n` +
          `${bodyText}`;
        await this.engine.request("thread/inject_items", {
          threadId,
          items: [
            {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: framedText }],
            },
          ],
        });
        const ev = this.store.appendEvent({
          threadId,
          source: "gateway",
          kind: "gateway/memoryInjected",
          payload: { path, title, chars: framedText.length },
        });
        this.broadcastGatewayEvent(ev);
        sendJson(200, { injected: true, threadId, path, title, chars: framedText.length });
        return true;
      }
      const policyDeleteMatch = pathname.match(/^\/api\/gateway\/policy\/([^/]+)$/);
      if (req.method === "DELETE" && policyDeleteMatch) {
        const deleted = this.store.deletePolicyRule(decodeURIComponent(policyDeleteMatch[1]));
        sendJson(deleted ? 200 : 404, { deleted });
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/bots") {
        sendJson(200, await this.botRuntime.listBots());
        return true;
      }
      // Navigation endpoints: no engine calls, so the sidebar never waits on MCP status (listBots can take seconds).
      if (req.method === "GET" && pathname === "/api/gateway/bots/index") {
        sendJson(200, this.botRuntime.listBotIndex());
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/bots/threads") {
        sendJson(200, { threads: this.botRuntime.listBotThreads() });
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/bots/reload") {
        sendJson(200, this.botRuntime.reload());
        return true;
      }
      const botThreadMatch = pathname.match(/^\/api\/gateway\/bots\/([^/]+)\/threads$/);
      if (req.method === "GET" && botThreadMatch) {
        const botId = decodeURIComponent(botThreadMatch[1]);
        if (!this.botRuntime.bots.has(botId)) sendJson(404, { error: "bot_not_found" });
        else sendJson(200, { botId, threads: this.botRuntime.listBotThreads(botId) });
        return true;
      }
      if (req.method === "POST" && botThreadMatch) {
        const out = await this.botRuntime.startThread(decodeURIComponent(botThreadMatch[1]));
        if (out) sendJson(201, out);
        else sendJson(404, { error: "bot_not_found" });
        return true;
      }
      const botRunMatch = pathname.match(/^\/api\/gateway\/bots\/([^/]+)\/run$/);
      if (req.method === "POST" && botRunMatch) {
        const botId = decodeURIComponent(botRunMatch[1]);
        const body = await this.readJsonBody(req);
        const automationKey = typeof body?.automationKey === "string" ? body.automationKey.trim() : "";
        if (!automationKey) {
          sendJson(400, { error: "automationKey_required" });
          return true;
        }
        const bot = this.botRuntime.bots.get(botId);
        if (!bot) {
          sendJson(404, { error: "bot_not_found" });
          return true;
        }
        if (!bot.automations.some((a) => a.key === automationKey)) {
          sendJson(404, { error: "automation_not_found" });
          return true;
        }
        if (body.dryRun === true) {
          sendJson(200, await this.botRuntime.dryRun(botId, automationKey));
          return true;
        }
        const triggerId = botTriggerId(botId, automationKey);
        if (!this.store.getTrigger(triggerId)) this.botRuntime.reload();
        if (!this.store.getTrigger(triggerId)) {
          sendJson(404, { error: "trigger_not_found" });
          return true;
        }
        // Manual run: no scheduledFor, so the lateness guard does not apply.
        sendJson(200, await this.triggerEngine.fireTrigger(triggerId, {}));
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/triggers") {
        sendJson(200, { triggers: this.store.listTriggers() });
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/triggers") {
        const body = await this.readJsonBody(req);
        sendJson(201, { trigger: this.triggerEngine.createTrigger(body) });
        return true;
      }
      const triggerFireMatch = pathname.match(/^\/api\/gateway\/triggers\/([^/]+)\/fire$/);
      if (req.method === "POST" && triggerFireMatch) {
        const body = await this.readJsonBody(req);
        const out = await this.triggerEngine.fireTrigger(
          decodeURIComponent(triggerFireMatch[1]),
          body.event || {},
        );
        sendJson(200, out);
        return true;
      }
      const triggerItemMatch = pathname.match(/^\/api\/gateway\/triggers\/([^/]+)$/);
      if (triggerItemMatch) {
        const triggerId = decodeURIComponent(triggerItemMatch[1]);
        if (req.method === "PATCH") {
          const body = await this.readJsonBody(req);
          // Bot triggers mirror bot.json: only the user's enabled switch is writable here.
          if (parseBotTriggerId(triggerId)) {
            const fields = Object.keys(body && typeof body === "object" ? body : {}).filter((k) => k !== "enabled");
            if (fields.length) {
              sendJson(409, { error: "bot_trigger_definition_readonly", fields, hint: "edit bot.json and reload bot definitions" });
              return true;
            }
          }
          const updated = this.store.updateTrigger(triggerId, body);
          this.triggerEngine.reconcileAll();
          sendJson(updated ? 200 : 404, { trigger: updated });
          return true;
        }
        if (req.method === "DELETE") {
          // Deleting a bot trigger would silently reset the user's enabled switch on the next reload (M-9).
          if (parseBotTriggerId(triggerId)) {
            sendJson(409, { error: "bot_trigger_definition_readonly", hint: "remove the automation from bot.json and reload bot definitions" });
            return true;
          }
          const deleted = this.store.deleteTrigger(triggerId);
          this.triggerEngine.reconcileAll();
          sendJson(deleted ? 200 : 404, { deleted });
          return true;
        }
      }
      const webhookMatch = pathname.match(/^\/api\/gateway\/webhooks\/([^/]+)$/);
      if (req.method === "POST" && webhookMatch) {
        const triggerId = decodeURIComponent(webhookMatch[1]);
        const trigger = this.store.getTrigger(triggerId);
        if (!trigger || trigger.kind !== "webhook" || !trigger.enabled) {
          sendJson(404, { error: "Webhook trigger not found or disabled" });
          return true;
        }
        const rawBody = await this.readRawBody(req);
        const signature = req.headers["x-codex-signature"];
        const secret = trigger.spec?.secret;
        if (!verifyWebhookSignature(secret, rawBody, Array.isArray(signature) ? signature[0] : signature)) {
          sendJson(401, { error: "Invalid webhook signature" });
          return true;
        }
        const payloadText = rawBody.toString("utf8").trim();
        const eventPayload = payloadText ? JSON.parse(payloadText) : {};
        const out = await this.triggerEngine.fireTrigger(triggerId, eventPayload);
        sendJson(202, out);
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/episodes") {
        const query = parsed.searchParams.get("q") || "";
        const cwd = parsed.searchParams.get("cwd") || null;
        const limit = parseInt(parsed.searchParams.get("limit") || "20", 10) || 20;
        sendJson(200, { episodes: this.store.searchEpisodes({ query, cwd, limit }) });
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/candidates") {
        const status = parsed.searchParams.get("status") || null;
        sendJson(200, { candidates: this.store.listEvolutionCandidates({ status }) });
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/evolution/distill") {
        const body = await this.readJsonBody(req);
        const result = this.evolutionDistiller.distill({
          cwd: body.cwd ?? null,
          minEpisodes: body.minEpisodes ?? 2,
        });
        sendJson(200, result);
        return true;
      }
      const candidateActionMatch = pathname.match(
        /^\/api\/gateway\/candidates\/([^/]+)\/(verify|apply|reject)$/,
      );
      if (req.method === "POST" && candidateActionMatch) {
        const candidateId = decodeURIComponent(candidateActionMatch[1]);
        const action = candidateActionMatch[2];
        if (action === "verify") {
          sendJson(200, { candidate: this.evolutionDistiller.evaluateCandidate(candidateId) });
          return true;
        }
        if (action === "apply") {
          sendJson(200, this.evolutionDistiller.applyCandidate(candidateId));
          return true;
        }
        if (action === "reject") {
          sendJson(200, { candidate: this.evolutionDistiller.rejectCandidate(candidateId) });
          return true;
        }
      }
      if (req.method === "GET" && pathname === "/api/gateway/mcp-config") {
        const host = req.headers.host || "127.0.0.1:5180";
        const url = `http://${host}/mcp`;
        sendJson(200, {
          name: "codex-web-control",
          url,
          tomlSnippet: `[mcp_servers.codex-web-control]\nurl = "${url}"\n`,
        });
        return true;
      }
      if (req.method === "GET" && pathname === "/api/gateway/channels") {
        sendJson(200, { channels: this.store.listChannels() });
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/channels") {
        const body = await this.readJsonBody(req);
        sendJson(201, { channel: this.store.upsertChannel(body) });
        return true;
      }
      const channelDeleteMatch = pathname.match(/^\/api\/gateway\/channels\/([^/]+)$/);
      if (req.method === "DELETE" && channelDeleteMatch) {
        const deleted = this.store.deleteChannel(decodeURIComponent(channelDeleteMatch[1]));
        sendJson(deleted ? 200 : 404, { deleted });
        return true;
      }
      const channelTestMatch = pathname.match(/^\/api\/gateway\/channels\/([^/]+)\/test$/);
      if (req.method === "POST" && channelTestMatch) {
        const out = await this.opsService.testChannel(decodeURIComponent(channelTestMatch[1]));
        sendJson(200, out);
        return true;
      }
      if (req.method === "POST" && pathname === "/api/gateway/channels/approval-callback") {
        const body = await this.readJsonBody(req);
        const out = this.channelHub.handleRemoteApprovalCallback({
          requestId: body.requestId,
          decision: body.decision,
          callbackToken: body.callbackToken,
          result: body.result,
          actor: body.actor || "remote",
        });
        sendJson(out.statusCode, out);
        return true;
      }
      const channelInboundMatch = pathname.match(/^\/api\/gateway\/channels\/([^/]+)\/inbound$/);
      if (req.method === "POST" && channelInboundMatch) {
        const channelId = decodeURIComponent(channelInboundMatch[1]);
        const channel = this.store.getChannel(channelId);
        if (!channel || !channel.enabled) {
          sendJson(404, { error: "Channel not found or disabled" });
          return true;
        }
        const rawBody = await this.readRawBody(req);
        if (channel.config?.secret) {
          const sig = req.headers["x-codex-signature"];
          if (!verifyWebhookSignature(channel.config.secret, rawBody, Array.isArray(sig) ? sig[0] : sig)) {
            sendJson(401, { error: "Invalid channel signature" });
            return true;
          }
        }
        const payloadText = rawBody.toString("utf8").trim();
        const body = payloadText ? JSON.parse(payloadText) : {};
        const routed = await this.channelHub.routeInboundMessage({
          channelId,
          sessionKey: body.sessionKey,
          text: body.text,
          cwd: body.cwd || null,
          idempotencyKey: body.idempotencyKey,
        });
        sendJson(202, routed);
        return true;
      }
      sendJson(404, { error: "Unknown gateway API route" });
      return true;
    } catch (err) {
      const statusCode =
        err && typeof err === "object" && typeof err.statusCode === "number"
          ? err.statusCode
          : 400;
      sendJson(statusCode, {
        error: err instanceof Error ? err.message : String(err),
        ...(err && typeof err === "object" && typeof err.code === "string" ? { code: err.code } : {}),
        ...(err && typeof err === "object" && Array.isArray(err.conflicts) ? { conflicts: err.conflicts } : {}),
      });
      return true;
    }
  }
}
const EPHEMERAL_NOISE_NOTIFICATIONS = new Set([
  "item/agentMessage/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/reasoning/summaryPartAdded",
  "item/plan/delta",
  "item/mcpToolCall/progress",
  "item/commandExecution/outputDelta",
  "command/exec/outputDelta",
  "process/outputDelta",
  "item/fileChange/outputDelta",
  "item/fileChange/patchUpdated",
  "thread/sample/textDelta",
  "thread/realtime/transcript/delta",
  "thread/realtime/item/transcript/delta",
  "thread/realtime/outputAudio/delta",
  "hook/started",
  "hook/completed",
  "mcpServer/startupStatus/updated",
]);

