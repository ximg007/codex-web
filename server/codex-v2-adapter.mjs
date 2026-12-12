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
  } = {}) {
    this.codexBin = codexBin;
    this.forcedMode = forcedMode;
    this.fallbackPort = fallbackPort;
    this.clientName = clientName;
    this.clientVersion = clientVersion;
    this.probeSchema = probeSchema;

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
      const target = await resolveUpstreamTarget({
        codexBin: this.codexBin,
        forcedMode: this.forcedMode,
        fallbackPort: this.fallbackPort,
      });
      this.runtime = {
        mode: target.mode,
        endpoint: target.endpoint,
        binaryPath: target.binaryPath,
        cliVersion: target.cliVersion,
        appServerVersion: target.appServerVersion,
        versionSkew: target.versionSkew,
        socketPath: target.socketPath,
      };

      if (target.mode === "spawned-fallback") {
        await this.ensureSpawnedFallback(target);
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
      ws.on("close", () => this.handleDisconnect("Upstream WebSocket closed"));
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
      this.emitStatus("ready");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emitStatus("error", message);
      this.scheduleReconnect();
      throw err;
    }
  }

  handleDisconnect(reason) {
    this.ws = null;
    this.rejectAllPending(reason);
    if (this.stopped) return;
    this.emitStatus("reconnecting", reason);
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectAttempts += 1;
    const backoffMs = Math.min(1000 * Math.pow(1.6, Math.min(this.reconnectAttempts - 1, 6)), 15_000);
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
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const frame = error
      ? { jsonrpc: "2.0", id: requestId, error }
      : { jsonrpc: "2.0", id: requestId, result: result ?? {} };
    this.ws.send(JSON.stringify(frame));
  }
}
