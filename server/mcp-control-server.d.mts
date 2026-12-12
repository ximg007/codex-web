import type { CodexGateway } from "./gateway.d.mts";
import type { GatewayStore } from "./store.d.mts";
import type { TriggerEngine } from "./trigger-engine.d.mts";

export const MCP_TOOLS: Array<Record<string, unknown>>;

export class McpControlServer {
  constructor(opts: {
    gateway: CodexGateway;
    store: GatewayStore;
    triggerEngine: TriggerEngine;
    enableDesktopNotifications?: boolean;
  });
  handleRpcMessage(msg: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  executeTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}
