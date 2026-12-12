import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { buildCapabilityManifest } from "./contract-spec.mjs";

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/**
 * AcpStdioAdapter: Second AgentEnginePort implementation speaking newline-delimited
 * JSON-RPC 2.0 over stdio (ACP / external agent CLI harness protocol).
 *
 * Proves that CodexGateway's Control Plane (SQLite WAL events, durable queue,
 * approval mutex, PolicyEngine, BudgetGuard, TriggerEngine, EvolutionEngine,
 * ChannelHub, and Web UI) is 100% decoupled from any single vendor CLI.
 */
export class AcpStdioAdapter {
  constructor({
    command = process.env.ACP_ENGINE_CMD,
    args = [],
    cwd = process.cwd(),
    env = process.env,
    engineName = "acp-stdio",
  } = {}) {
    this.command = command;
    this.args = args;
    this.cwd = cwd;
    this.env = env;
    this.engineName = engineName;

    this.child = null;
    this.rl = null;
    this.state = "disconnected";
    this.lastError = null;
    this.initResult = null;
    this.capabilities = null;
    this.nextId = 1;
    this.pending = new Map();
    this.notificationHandlers = new Set();
    this.serverRequestHandlers = new Set();
    this.statusHandlers = new Set();
  }

  getStatus() {
    return {
      state: this.state,
      runtime: {
        mode: "spawned-fallback",
        endpoint: `stdio://${this.command || "unconfigured"}`,
        binaryPath: this.command || "",
        cliVersion: typeof this.initResult?.agentInfo?.version === "string" ? this.initResult.agentInfo.version : null,
        appServerVersion: typeof this.initResult?.protocolVersion === "string" ? this.initResult.protocolVersion : "acp-1",
        versionSkew: false,
        socketPath: null,
      },
      initResult: this.initResult,
      capabilities: this.capabilities,
      reconnectAttempts: 0,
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

  emitStatus(nextState, errMsg = null) {
    this.state = nextState;
    if (errMsg !== null) this.lastError = errMsg;
    else if (nextState === "ready") this.lastError = null;
    const snapshot = this.getStatus();
    for (const h of this.statusHandlers) {
      try {
        h(snapshot);
      } catch {
        // ignore
      }
    }
  }

  emitNotification(method, params) {
    for (const h of this.notificationHandlers) {
      try {
        h(method, params);
      } catch {
        // ignore
      }
    }
  }

  emitServerRequest(id, method, params) {
    for (const h of this.serverRequestHandlers) {
      try {
        h(id, method, params);
      } catch {
        // ignore
      }
    }
  }

  async start() {
    if (!this.command) {
      throw new Error("AcpStdioAdapter requires `command` (or ACP_ENGINE_CMD)");
    }
    this.emitStatus("connecting");
    const child = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: this.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    let spawnError = null;
    child.stdin?.on("error", () => {});
    child.on("error", (err) => {
      const message = err instanceof Error ? err.message : String(err);
      spawnError = err instanceof Error ? err : new Error(message);
      this.rejectAllPending(`ACP engine spawn failed: ${message}`);
      this.emitStatus("disconnected", message);
    });
    this.rl = createInterface({ input: child.stdout });
    this.rl.on("line", (line) => this.handleLine(line));

    child.on("exit", (code) => {
      this.rejectAllPending(`ACP engine exited (code=${code ?? "unknown"})`);
      this.emitStatus("disconnected", `Exited with code ${code ?? "unknown"}`);
    });

    if (spawnError) {
      throw spawnError;
    }

    const init = await this.sendRaw("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "codex-web-gateway", version: "0.2.0" },
    });
    this.initResult = {
      ...(init && typeof init === "object" ? init : {}),
      userAgent: `${this.engineName}/${init?.agentInfo?.version || "1.0"}`,
    };
    this.capabilities = buildCapabilityManifest({
      engine: "acp-stdio",
      appServerVersion: String(init?.protocolVersion ?? "acp-1"),
      cliVersion: init?.agentInfo?.version ?? null,
      userAgent: this.initResult.userAgent,
      summary: {
        clientMethods: ["initialize", "thread/start", "thread/resume", "turn/start", "turn/interrupt"],
        serverNotifications: ["turn/started", "item/agentMessage/delta", "turn/completed"],
        serverRequests: ["item/commandExecution/requestApproval"],
      },
    });
    this.emitStatus("ready");
  }

  async stop() {
    this.rejectAllPending("ACP adapter stopping");
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
    if (this.child) {
      try {
        this.child.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.child = null;
    }
    this.emitStatus("disconnected");
  }

  rejectAllPending(reason) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timeout);
      entry.reject(new Error(reason));
    }
    this.pending.clear();
  }

  handleLine(line) {
    const trimmed = String(line || "").trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }

    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timeout);
      this.pending.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || `ACP error ${msg.error.code}`));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (msg.id !== undefined && typeof msg.method === "string") {
      // Normalize ACP `session/request_permission` -> Codex Gateway approval request
      if (msg.method === "session/request_permission") {
        const p = msg.params || {};
        this.emitServerRequest(msg.id, "item/commandExecution/requestApproval", {
          threadId: p.sessionId || p.threadId || null,
          command: p.command || p.title || "",
          cwd: p.cwd || null,
        });
        return;
      }
      this.emitServerRequest(msg.id, msg.method, msg.params);
      return;
    }

    if (typeof msg.method === "string") {
      if (msg.method === "session/update") {
        const p = msg.params || {};
        const threadId = p.sessionId || p.threadId || null;
        if (p.kind === "turn_started") {
          this.emitNotification("turn/started", { threadId, turn: { id: p.turnId || "acp-turn" } });
        } else if (p.kind === "agent_message_chunk") {
          this.emitNotification("item/agentMessage/delta", { threadId, delta: p.text || "" });
        } else if (p.kind === "tool_completed") {
          this.emitNotification("item/completed", {
            threadId,
            item: {
              type: "commandExecution",
              command: p.command || "",
              exitCode: typeof p.exitCode === "number" ? p.exitCode : 0,
              status: p.exitCode === 0 ? "completed" : "failed",
            },
          });
        } else if (p.kind === "turn_completed") {
          this.emitNotification("turn/completed", {
            threadId,
            turn: { id: p.turnId || "acp-turn" },
            status: p.status || "completed",
          });
        }
        return;
      }
      this.emitNotification(msg.method, msg.params);
    }
  }

  sendRaw(method, params, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
    if (!this.child || !this.child.stdin || this.child.killed) {
      return Promise.reject(new Error("ACP stdio engine is not running"));
    }
    const id = `acp-${this.nextId++}`;
    const frame = { jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) };
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP RPC timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
      this.child.stdin.write(JSON.stringify(frame) + "\n");
    });
  }

  async request(method, params, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
    if (method === "thread/start") {
      const res = await this.sendRaw("session/new", { cwd: params?.cwd || this.cwd }, timeoutMs);
      const id = res?.sessionId || res?.id || `acp-${Date.now()}`;
      return { thread: { id, cwd: params?.cwd || this.cwd } };
    }
    if (method === "thread/resume") {
      const res = await this.sendRaw("session/load", { sessionId: params?.threadId }, timeoutMs);
      return { thread: { id: res?.sessionId || params?.threadId } };
    }
    if (method === "turn/start") {
      const text = Array.isArray(params?.input)
        ? params.input
            .map((p) => (p && typeof p.text === "string" ? p.text : ""))
            .filter(Boolean)
            .join("\n")
        : String(params?.text || "");
      const res = await this.sendRaw(
        "session/prompt",
        { sessionId: params?.threadId, prompt: text },
        timeoutMs,
      );
      return { turn: { id: res?.turnId || `acp-turn-${Date.now()}` } };
    }
    if (method === "turn/interrupt") {
      return this.sendRaw("session/cancel", { sessionId: params?.threadId }, timeoutMs);
    }
    return this.sendRaw(method, params, timeoutMs);
  }

  notify(method, params) {
    if (!this.child || !this.child.stdin || this.child.killed) return;
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  respondToServerRequest(requestId, result, error) {
    if (!this.child || !this.child.stdin || this.child.killed) return;
    const frame = error
      ? { jsonrpc: "2.0", id: requestId, error }
      : { jsonrpc: "2.0", id: requestId, result: result ?? {} };
    this.child.stdin.write(JSON.stringify(frame) + "\n");
  }
}
