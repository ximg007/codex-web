import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { resolveUpstreamTarget } from "./daemon-resolver.mjs";
import {
  buildCapabilityManifest,
  extractSchemaSummaryFromBinary,
} from "./contract-spec.mjs";

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_FRAME_BYTES = 1 << 20;
const OPT_OUT_NOTIFICATIONS = [
  "rawResponseItem/completed",
  "rawResponse/completed",
];
/** 超过这个时长还没收到 turn/completed 的回合视为丢失，不再阻止切回守护进程。 */
const ACTIVE_TURN_STALE_MS = 6 * 60 * 60 * 1000;

function readIntEnv(name, fallback) {
  const parsed = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * CodexV2Adapter implements AgentEnginePort over a single persistent upstream
 * WebSocket connection:
 * - Preferred: managed daemon via `ws+unix://<socketPath>:/`
 * - Fallback : supervised `codex app-server --listen ws://127.0.0.1:<port> --ws-auth capability-token`
 */
export class CodexV2Adapter {
  constructor({
    codexBin = process.env.CODEX_BIN || "codex",
    forcedMode = process.env.CODEX_GATEWAY_MODE || "auto",
    fallbackPort = parseInt(process.env.APP_SERVER_PORT || "18099", 10),
    clientName = "codex-web-gateway",
    clientVersion = "0.2.0",
    probeSchema = true,
    resolveTarget = resolveUpstreamTarget,
    reconnectBaseMs = 1000,
    daemonGraceMs = readIntEnv("CODEX_GATEWAY_DAEMON_GRACE_MS", 15_000),
    upstreamProbeIntervalMs = readIntEnv("CODEX_GATEWAY_UPSTREAM_PROBE_MS", 30_000),
  } = {}) {
    this.codexBin = codexBin;
    this.forcedMode = forcedMode;
    this.fallbackPort = fallbackPort;
    this.clientName = clientName;
    this.clientVersion = clientVersion;
    this.probeSchema = probeSchema;
    this.resolveTarget = resolveTarget;
    this.reconnectBaseMs = reconnectBaseMs;
    this.daemonGraceMs = daemonGraceMs;
    this.upstreamProbeIntervalMs = upstreamProbeIntervalMs;

    this.ws = null;
    this.childProcess = null;
    this.tokenFile = null;
    this.authToken = null;
    this.runtime = null;
    this.initResult = null;
    this.capabilities = null;
    this.state = "disconnected";
    this.lastError = null;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.stopped = false;
    this.nextId = 1;
    this.pending = new Map();
    this.schemaCache = new Map();
    /** 从托管守护进程断开后，在这个时间点之前不回退到子进程。 */
    this.daemonGraceUntil = null;
    this.closeReason = null;
    this.upstreamProbeTimer = null;
    this.probeInFlight = false;
    /** threadId -> turn/started 的时间，用来判断能否安全切换上游。 */
    this.activeTurns = new Map();
    this.pendingServerRequests = new Set();

    this.notificationHandlers = new Set();
    this.serverRequestHandlers = new Set();
    this.statusHandlers = new Set();
  }

  getStatus() {
    return {
      state: this.state,
      runtime: this.runtime,
      initResult: this.initResult,
      capabilities: this.capabilities,
      reconnectAttempts: this.reconnectAttempts,
      lastError: this.lastError,
    };
  }

  getInitResult() {
    return this.initResult;
  }

  getCapabilities() {
    return this.capabilities;
  }

  onNotification(handler) {
    this.notificationHandlers.add(handler);
    return () => this.notificationHandlers.delete(handler);
  }

  onServerRequest(handler) {
    this.serverRequestHandlers.add(handler);
    return () => this.serverRequestHandlers.delete(handler);
  }

  onStatusChange(handler) {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  emitStatus(nextState, errorMessage = null) {
    this.state = nextState;
    if (errorMessage !== null) {
      this.lastError = errorMessage;
    } else if (nextState === "ready") {
      this.lastError = null;
    }
    const snapshot = this.getStatus();
    for (const handler of this.statusHandlers) {
      try {
        handler(snapshot);
      } catch {
        // Listener errors must never crash the adapter
      }
    }
  }

  async start() {
    this.stopped = false;
    await this.connectOnce();
  }

  async stop() {
    this.stopped = true;
    this.stopUpstreamProbe();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectAllPending("Gateway stopping");
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.cleanupSpawnedProcess();
    this.emitStatus("disconnected");
  }

  cleanupSpawnedProcess() {
    if (this.childProcess) {
      try {
        this.childProcess.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.childProcess = null;
    }
    if (this.tokenFile) {
      try {
        unlinkSync(this.tokenFile);
      } catch {
        // ignore
      }
      this.tokenFile = null;
    }
    this.authToken = null;
  }

  rejectAllPending(reason) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timeout);
      entry.reject(new Error(reason));
    }
    this.pending.clear();
  }

  async ensureSpawnedFallback(target) {
    this.cleanupSpawnedProcess();
    const token = randomBytes(24).toString("hex");
    const tokenFile = join(
      tmpdir(),
      `codex-web-gw-token-${process.pid}-${Date.now()}.tok`,
    );
    writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
    this.tokenFile = tokenFile;
    this.authToken = token;

    const child = spawn(
      target.binaryPath,
      [
        "app-server",
        "--listen",
        `ws://127.0.0.1:${target.fallbackPort}`,
        "--ws-auth",
        "capability-token",
        "--ws-token-file",
        tokenFile,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    this.childProcess = child;

    child.on("exit", (code) => {
      if (this.childProcess === child) {
        this.childProcess = null;
      }
      if (!this.stopped) {
        console.error(`[codex-gateway] spawned app-server exited (code=${code ?? "unknown"})`);
      }
    });

    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => finish(), 1400);
      child.stdout?.on("data", (chunk) => {
        if (chunk.toString().includes("listening on")) {
          finish();
        }
      });
      child.once("error", (err) => finish(err));
      child.once("exit", (code) => finish(new Error(`app-server exited early (${code})`)));
    });
  }

  probeCapabilities(target, initResult) {
    const cacheKey = `${target.binaryPath}@${target.appServerVersion || "unknown"}`;
    let summary = this.schemaCache.get(cacheKey) || null;
    if (!summary && this.probeSchema) {
      try {
        const extracted = extractSchemaSummaryFromBinary(target.binaryPath);
        summary = extracted.summary;
        this.schemaCache.set(cacheKey, summary);
      } catch {
        summary = null;
      }
    }
    return buildCapabilityManifest({
      appServerVersion: target.appServerVersion,
      cliVersion: target.cliVersion,
      userAgent: typeof initResult?.userAgent === "string" ? initResult.userAgent : null,
      summary,
    });
  }

  async connectOnce() {
    if (this.stopped) return;
    this.emitStatus(this.reconnectAttempts > 0 ? "reconnecting" : "connecting");

    try {
      const target = await this.resolveTarget({
        codexBin: this.codexBin,
        forcedMode: this.forcedMode,
        fallbackPort: this.fallbackPort,
      });
      if (this.stopped) return;

      if (target.mode === "spawned-fallback" && this.isWithinDaemonGrace()) {
        // 刚从托管守护进程断开，多半是守护进程在重启：先等它恢复，不急着拉起回退子进程。
        this.emitStatus(
          "reconnecting",
          `Waiting for managed daemon: ${target.fallbackReason || "unavailable"}`,
        );
        this.scheduleReconnect();
        return;
      }
      if (target.mode === "spawned-fallback") {
        console.error(
          `[codex-gateway] falling back to spawned app-server: ${target.fallbackReason || "unknown reason"}`,
        );
      }

      this.runtime = {
        mode: target.mode,
        endpoint: target.endpoint,
        binaryPath: target.binaryPath,
        cliVersion: target.cliVersion,
        appServerVersion: target.appServerVersion,
        versionSkew: target.versionSkew,
        socketPath: target.socketPath,
        fallbackReason: target.fallbackReason ?? null,
        switchPending: null,
        versionCheckedAt: Date.now(),
      };

      if (target.mode === "spawned-fallback") {
        await this.ensureSpawnedFallback(target);
      } else if (this.childProcess) {
        // 已回到托管守护进程，回退子进程不再需要。
        this.cleanupSpawnedProcess();
      }

      const wsOptions =
        target.mode === "spawned-fallback" && this.authToken
          ? { headers: { Authorization: `Bearer ${this.authToken}` } }
          : undefined;

      const ws = new WebSocket(target.endpoint, wsOptions);
      this.ws = ws;

      await new Promise((resolve, reject) => {
        const openTimer = setTimeout(() => {
          ws.terminate();
          reject(new Error(`Timed out opening upstream ${target.endpoint}`));
        }, 8_000);

        ws.once("open", () => {
          clearTimeout(openTimer);
          resolve();
        });
        ws.once("error", (err) => {
          clearTimeout(openTimer);
          reject(err);
        });
      });

      ws.on("message", (raw) => this.handleMessage(raw.toString()));
      ws.on("close", () => {
        if (this.ws !== ws) return;
        this.handleDisconnect(this.closeReason || "Upstream WebSocket closed");
      });
      this.resetActivityTracking();
      ws.on("error", (err) => {
        this.lastError = err.message;
      });

      const initResult = await this.sendRawRequest("initialize", {
        clientInfo: { name: this.clientName, version: this.clientVersion },
        capabilities: {
          experimentalApi: true,
          optOutNotificationMethods: OPT_OUT_NOTIFICATIONS,
        },
      });
      this.notify("initialized");
      this.initResult = initResult && typeof initResult === "object" ? initResult : {};
      this.capabilities = this.probeCapabilities(target, this.initResult);
      this.reconnectAttempts = 0;
      this.daemonGraceUntil = null;
      this.closeReason = null;
      this.emitStatus("ready");
      this.startUpstreamProbe();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emitStatus("error", message);
      this.scheduleReconnect();
      throw err;
    }
  }

  handleDisconnect(reason) {
    const wasManaged = this.runtime?.mode === "managed-daemon";
    this.ws = null;
    this.stopUpstreamProbe();
    this.resetActivityTracking();
    this.rejectAllPending(reason);
    if (this.stopped) return;
    if (wasManaged && this.forcedMode !== "spawn" && this.daemonGraceUntil === null) {
      this.daemonGraceUntil = Date.now() + this.daemonGraceMs;
    }
    this.emitStatus("reconnecting", reason);
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectAttempts += 1;
    const backoffMs = Math.min(
      this.reconnectBaseMs * Math.pow(1.6, Math.min(this.reconnectAttempts - 1, 6)),
      15_000,
    );
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        await this.connectOnce();
      } catch {
        // connectOnce already scheduled next attempt
      }
    }, backoffMs);
    this.reconnectTimer.unref?.();
  }

  isWithinDaemonGrace(now = Date.now()) {
    return this.daemonGraceUntil !== null && now < this.daemonGraceUntil;
  }

  resetActivityTracking() {
    this.activeTurns.clear();
    this.pendingServerRequests.clear();
  }

  trackTurnActivity(method, params) {
    if (!params || typeof params !== "object") return;
    if (method === "serverRequest/resolved") {
      const resolvedId = params.requestId ?? params.id;
      if (resolvedId !== undefined && resolvedId !== null) {
        this.pendingServerRequests.delete(String(resolvedId));
      }
      return;
    }
    if (method !== "turn/started" && method !== "turn/completed") return;
    const threadId =
      typeof params.threadId === "string"
        ? params.threadId
        : typeof params.thread?.id === "string"
          ? params.thread.id
          : null;
    if (!threadId) return;
    if (method === "turn/started") this.activeTurns.set(threadId, Date.now());
    else this.activeTurns.delete(threadId);
  }

  /** 返回阻止切换上游的原因；空闲时返回 null。 */
  describeBusy(now = Date.now()) {
    for (const [threadId, startedAt] of this.activeTurns) {
      if (now - startedAt > ACTIVE_TURN_STALE_MS) this.activeTurns.delete(threadId);
    }
    const parts = [];
    if (this.activeTurns.size > 0) parts.push(`${this.activeTurns.size} active turn(s)`);
    if (this.pendingServerRequests.size > 0) {
      parts.push(`${this.pendingServerRequests.size} pending server request(s)`);
    }
    if (this.pending.size > 0) parts.push(`${this.pending.size} in-flight RPC(s)`);
    return parts.length > 0 ? parts.join(", ") : null;
  }

  startUpstreamProbe() {
    this.stopUpstreamProbe();
    if (!this.upstreamProbeIntervalMs || this.stopped) return;
    this.upstreamProbeTimer = setInterval(() => {
      void this.probeUpstream();
    }, this.upstreamProbeIntervalMs);
    this.upstreamProbeTimer.unref?.();
  }

  stopUpstreamProbe() {
    if (this.upstreamProbeTimer) {
      clearInterval(this.upstreamProbeTimer);
      this.upstreamProbeTimer = null;
    }
  }

  /**
   * 周期性复查上游：刷新实时版本（versionSkew 不再沿用启动时的旧值）；
   * 回退模式下发现守护进程已恢复、且网关没有进行中的工作时，切回守护进程。
   */
  async probeUpstream() {
    if (this.probeInFlight || this.stopped || this.state !== "ready" || !this.runtime) return;
    this.probeInFlight = true;
    const runtimeBefore = this.runtime;
    try {
      const target = await this.resolveTarget({
        codexBin: this.codexBin,
        forcedMode: this.forcedMode,
        fallbackPort: this.fallbackPort,
      });
      if (this.stopped || this.state !== "ready" || this.runtime !== runtimeBefore) return;
      const next = {
        ...runtimeBefore,
        cliVersion: target.cliVersion ?? runtimeBefore.cliVersion,
        versionCheckedAt: Date.now(),
        switchPending: null,
      };
      if (
        runtimeBefore.mode === "managed-daemon" &&
        target.mode === "managed-daemon" &&
        target.appServerVersion
      ) {
        next.appServerVersion = target.appServerVersion;
      }
      next.versionSkew = Boolean(
        next.cliVersion && next.appServerVersion && next.cliVersion !== next.appServerVersion,
      );
      let switchReason = null;
      if (
        runtimeBefore.mode === "spawned-fallback" &&
        target.mode === "managed-daemon" &&
        this.forcedMode !== "spawn"
      ) {
        const busy = this.describeBusy();
        if (busy) {
          next.switchPending = `Managed daemon ${target.appServerVersion || "unknown"} available; waiting for ${busy}`;
        } else {
          switchReason = `daemon ${target.appServerVersion || "unknown"} is back and gateway is idle`;
        }
      }
      const changed =
        next.cliVersion !== runtimeBefore.cliVersion ||
        next.appServerVersion !== runtimeBefore.appServerVersion ||
        next.versionSkew !== runtimeBefore.versionSkew ||
        next.switchPending !== runtimeBefore.switchPending;
      this.runtime = next;
      if (switchReason) {
        this.switchToManagedDaemon(switchReason);
      } else if (changed) {
        this.emitStatus(this.state);
      }
    } catch {
      // 探测失败不影响当前连接，下一轮再试
    } finally {
      this.probeInFlight = false;
    }
  }

  switchToManagedDaemon(reason) {
    const ws = this.ws;
    if (!ws || this.stopped) return;
    console.error(`[codex-gateway] switching upstream back to managed daemon: ${reason}`);
    this.closeReason = `Switching upstream to managed daemon (${reason})`;
    this.daemonGraceUntil = Date.now() + this.daemonGraceMs;
    try {
      ws.close();
    } catch {
      this.handleDisconnect(this.closeReason);
    }
  }

  handleMessage(rawText) {
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      return;
    }

    // 1. Response to one of our outgoing requests
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timeout);
      this.pending.delete(msg.id);
      if (msg.error) {
        const err = new Error(msg.error.message || `RPC error ${msg.error.code}`);
        err.code = msg.error.code;
        err.data = msg.error.data;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // 2. Server-initiated request (e.g. approval / elicitation / dynamic tool call)
    if (msg.id !== undefined && typeof msg.method === "string") {
      this.pendingServerRequests.add(String(msg.id));
      for (const handler of this.serverRequestHandlers) {
        try {
          handler(msg.id, msg.method, msg.params);
        } catch {
          // isolate handler errors
        }
      }
      return;
    }

    // 3. Server notification
    if (typeof msg.method === "string") {
      this.trackTurnActivity(msg.method, msg.params);
      for (const handler of this.notificationHandlers) {
        try {
          handler(msg.method, msg.params);
        } catch {
          // isolate handler errors
        }
      }
    }
  }

  sendRawRequest(method, params, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Upstream not connected (state=${this.state})`));
    }
    const id = `gw-${this.nextId++}`;
    const frame = { jsonrpc: "2.0", id, method };
    if (params !== undefined) frame.params = params;

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Upstream RPC timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
      // The upstream daemon drops single WebSocket frames larger than ~16 MiB
      // (close 1006), e.g. fs/writeFile with a big base64 attachment.
      // Fragmented messages of the same total size are accepted, so split large payloads.
      const data = Buffer.from(JSON.stringify(frame), "utf8");
      if (data.length <= MAX_FRAME_BYTES) {
        this.ws.send(data, { binary: false });
      } else {
        for (let i = 0; i < data.length; i += MAX_FRAME_BYTES) {
          this.ws.send(data.subarray(i, i + MAX_FRAME_BYTES), {
            binary: false,
            fin: i + MAX_FRAME_BYTES >= data.length,
          });
        }
      }
    });
  }

  async request(method, params, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
    if (this.state !== "ready") {
      // Brief grace wait during hot reconnect
      for (let attempt = 0; attempt < 10 && this.state !== "ready" && !this.stopped; attempt += 1) {
        await delay(100);
      }
    }
    return this.sendRawRequest(method, params, timeoutMs);
  }

  notify(method, params) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const frame = { jsonrpc: "2.0", method };
    if (params !== undefined) frame.params = params;
    this.ws.send(JSON.stringify(frame));
  }

  respondToServerRequest(requestId, result, error) {
    this.pendingServerRequests.delete(String(requestId));
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const frame = error
      ? { jsonrpc: "2.0", id: requestId, error }
      : { jsonrpc: "2.0", id: requestId, result: result ?? {} };
    this.ws.send(JSON.stringify(frame));
  }
}
