import type { AgentEnginePort } from "./types.d.mts";

export class AcpStdioAdapter implements AgentEnginePort {
  constructor(opts?: {
    command?: string;
    args?: string[];
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    engineName?: string;
  });
  start(): Promise<void>;
  stop(): Promise<void>;
  getStatus(): ReturnType<AgentEnginePort["getStatus"]>;
  getInitResult(): Record<string, unknown> | null;
  getCapabilities(): ReturnType<AgentEnginePort["getCapabilities"]>;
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
  onStatusChange(handler: (status: ReturnType<AgentEnginePort["getStatus"]>) => void): () => void;
}
