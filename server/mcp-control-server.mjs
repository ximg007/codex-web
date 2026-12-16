import { execFile } from "node:child_process";

const MCP_PROTOCOL_VERSION = "2025-03-26";

export const MCP_TOOLS = [
  {
    name: "gateway_status",
    description:
      "Inspect codex-gateway control plane health, attached Codex daemon version, active runs, and capabilities.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "gateway_schedule_task",
    description:
      "Create, list, toggle, or delete a budgeted autonomous trigger (cron, fs, or webhook) persisted in codex-gateway.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "create", "toggle", "delete"] },
        triggerId: { type: "string" },
        name: { type: "string" },
        kind: { type: "string", enum: ["cron", "fs", "webhook"] },
        spec: { type: "object" },
        promptTemplate: { type: "string" },
        cwd: { type: "string" },
        sandboxProfile: { type: "string", enum: ["read-only", "workspace-write"] },
        budget: {
          type: "object",
          properties: {
            maxWallClockMs: { type: "number" },
            maxTotalTokens: { type: "number" },
            maxTurns: { type: "number" },
          },
        },
        enabled: { type: "boolean" },
      },
      required: ["action"],
    },
  },
  {
    name: "gateway_search_episodes",
    description:
      "Search recorded execution episodes via SQLite FTS5 to recall past fixes, friction patterns, and outcomes.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        cwd: { type: "string" },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "gateway_propose_skill",
    description:
      "Submit a gated evolution candidate (SKILL.md, policy rule, or durable memory draft) to Evolution Inbox. Never writes directly to disk without human verification.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["skill", "policy", "memory"] },
        targetPath: { type: "string" },
        diffOrContent: { type: "string" },
        sourceEpisodeIds: { type: "array", items: { type: "string" } },
      },
      required: ["kind", "targetPath", "diffOrContent"],
    },
  },
  {
    name: "gateway_notify",
    description:
      "Emit a structured notification to all connected Codex Web clients and optionally trigger a local macOS desktop notification.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        message: { type: "string" },
        threadId: { type: "string" },
        desktop: { type: "boolean" },
      },
      required: ["title", "message"],
    },
  },
];

function sendMacOsNotification(title, message) {
  if (process.platform !== "darwin") return;
  const safeTitle = String(title).replace(/["\\]/g, " ");
  const safeMsg = String(message).replace(/["\\]/g, " ");
  execFile(
    "osascript",
    ["-e", `display notification "${safeMsg}" with title "${safeTitle}"`],
    () => {
      // non-blocking best effort
    },
  );
}

/**
 * Zero-fork Streamable HTTP MCP Server (`codex-web-control`) embedded in codex-gateway.
 * Because MCP is an open protocol, these tools survive every Codex CLI/daemon upgrade.
 */
export class McpControlServer {
  constructor({ gateway, store, triggerEngine, enableDesktopNotifications = false }) {
    this.gateway = gateway;
    this.store = store;
    this.triggerEngine = triggerEngine;
    this.enableDesktopNotifications = enableDesktopNotifications;
  }

  async handleRpcMessage(msg) {
    if (!msg || typeof msg !== "object" || typeof msg.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: msg?.id ?? null,
        error: { code: -32600, message: "Invalid JSON-RPC request" },
      };
    }

    // Notification (no id) -> no response body required
    if (msg.id === undefined) {
      return null;
    }

    try {
      switch (msg.method) {
        case "initialize":
          return {
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: { name: "codex-web-control", version: "0.2.0" },
            },
          };
        case "ping":
          return { jsonrpc: "2.0", id: msg.id, result: {} };
        case "tools/list":
          return { jsonrpc: "2.0", id: msg.id, result: { tools: MCP_TOOLS } };
        case "tools/call": {
          const toolName = msg.params?.name;
          const args = msg.params?.arguments || {};
          const data = await this.executeTool(toolName, args);
          return {
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
              structuredContent: data,
            },
          };
        }
        default:
          return {
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32601, message: `Method not found: ${msg.method}` },
          };
      }
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  async executeTool(name, args) {
    switch (name) {
      case "gateway_status":
        return this.gateway.getStatusSummary();

      case "gateway_schedule_task": {
        const action = args.action;
        if (action === "list") {
          return { triggers: this.store.listTriggers() };
        }
        if (action === "create") {
          if (!args.name || !args.kind || !args.promptTemplate) {
            throw new Error("create requires name, kind, and promptTemplate");
          }
          // Safety guardrail: MCP-created triggers default to read-only unless explicitly allowed
          const created = this.triggerEngine.createTrigger({
            name: args.name,
            kind: args.kind,
            spec: args.spec || {},
            promptTemplate: args.promptTemplate,
            cwd: args.cwd || null,
            sandboxProfile: args.sandboxProfile === "workspace-write" ? "workspace-write" : "read-only",
            budget: args.budget,
            enabled: args.enabled !== false,
          });
          return { created };
        }
        if (action === "toggle") {
          if (!args.triggerId) throw new Error("toggle requires triggerId");
          const updated = this.store.updateTrigger(args.triggerId, {
            enabled: Boolean(args.enabled),
          });
          this.triggerEngine.reconcileAll();
          return { updated };
        }
        if (action === "delete") {
          if (!args.triggerId) throw new Error("delete requires triggerId");
          if (String(args.triggerId).startsWith("bot:")) {
            throw new Error("bot_trigger_definition_readonly: remove the automation from bot.json and reload bot definitions");
          }
          const deleted = this.store.deleteTrigger(args.triggerId);
          this.triggerEngine.reconcileAll();
          return { deleted };
        }
        throw new Error(`Unsupported schedule action: ${action}`);
      }

      case "gateway_search_episodes":
        return {
          episodes: this.store.searchEpisodes({
            query: args.query || "",
            cwd: args.cwd || null,
            limit: args.limit || 20,
          }),
        };

      case "gateway_propose_skill": {
        if (!args.kind || !args.targetPath || !args.diffOrContent) {
          throw new Error("gateway_propose_skill requires kind, targetPath, and diffOrContent");
        }
        const candidate = this.store.createEvolutionCandidate({
          kind: args.kind,
          targetPath: args.targetPath,
          diffOrContent: args.diffOrContent,
          sourceEpisodeIds: Array.isArray(args.sourceEpisodeIds) ? args.sourceEpisodeIds : [],
        });
        const event = this.store.appendEvent({
          source: "gateway",
          kind: "gateway/evolutionCandidateCreated",
          payload: candidate,
        });
        this.gateway.broadcastGatewayEvent(event);
        return { candidate, note: "Saved as gated draft; requires explicit approval before writing to disk." };
      }

      case "gateway_notify": {
        const payload = {
          title: String(args.title || "Codex Gateway"),
          message: String(args.message || ""),
          threadId: args.threadId || null,
          sentAt: Date.now(),
        };
        const event = this.store.appendEvent({
          threadId: payload.threadId,
          source: "gateway",
          kind: "gateway/notification",
          payload,
        });
        this.gateway.broadcastGatewayEvent(event);
        if (args.desktop && this.enableDesktopNotifications) {
          sendMacOsNotification(payload.title, payload.message);
        }
        return { notified: true, seq: event.seq };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }
}
