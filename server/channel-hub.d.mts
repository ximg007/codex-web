import type { CodexGateway } from "./gateway.d.mts";
import type { GatewayStore } from "./store.d.mts";
import type { PendingApprovalRecord, RunRecord } from "./types.d.mts";

export class ChannelHub {
  constructor(opts: {
    store: GatewayStore;
    gateway: CodexGateway;
    fetchImpl?: typeof globalThis.fetch;
    enableMacOsAlerts?: boolean;
  });
  mintApprovalToken(requestId: string | number, channelId: string, ttlMs?: number): string;
  consumeApprovalToken(
    token: string,
    requestId: string | number,
  ): { requestId: string; channelId: string; expiresAt: number } | null;
  notifyApprovalRequired(approvalRecord: PendingApprovalRecord): Promise<Array<Record<string, unknown>>>;
  notifyBotEvent(payload: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
  notifyRunCompleted(
    run: RunRecord,
    episode: Record<string, unknown> | null,
  ): Promise<Array<Record<string, unknown>>>;
  handleRemoteApprovalCallback(input: {
    requestId: string | number;
    decision?: string;
    callbackToken: string;
    result?: unknown;
    actor?: string;
  }): Record<string, unknown>;
  routeInboundMessage(input: {
    channelId: string;
    sessionKey: string;
    text: string;
    cwd?: string | null;
    idempotencyKey?: string;
  }): Promise<Record<string, unknown>>;
}
