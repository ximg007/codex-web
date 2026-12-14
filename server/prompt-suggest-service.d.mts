import type { GatewayStore } from "./store.d.mts";

export interface PromptSuggestEntry {
  text: string;
  suffix?: string;
  count: number;
  lastUsedAt: number;
  cwd: string | null;
  source: "history" | "episode";
  score: number;
}

export interface PromptSuggestResponse {
  entries: PromptSuggestEntry[];
  totalCandidates: number;
  cwd: string | null;
  latencyMs: number;
}

export interface PromptCompleteResponse {
  /** Turned away by the concurrency limit; suffix is empty. */
  busy?: boolean;
  suffix: string;
  backend: "magpie" | "api" | null;
  model?: string;
  cached: boolean;
  latencyMs: number;
}

export function containsSensitiveSecret(text: string): boolean;
export function normalizePromptCandidate(raw: string): string;
export function isEligiblePromptCandidate(raw: string): boolean;
export function trailingEnglishWord(prefix: string): string;
export function sanitizeAiCompletionSuffix(prefix: string, rawOutput: string): string;

export interface CompletionModelCandidate {
  model: string;
  reasoningEffort: string | null;
  /** Per-candidate request timeout; null means the service default. */
  timeoutMs: number | null;
}

export const DEFAULT_AI_COMPLETE_MODELS: readonly CompletionModelCandidate[];

export class PromptSuggestService {
  constructor(opts?: {
    store?: GatewayStore | null;
    historyPath?: string | null;
    env?: Record<string, string | undefined>;
    homeDir?: string;
    fetchImpl?: typeof globalThis.fetch;
    aiTimeoutMs?: number;
    /** Total time for one completion across fallback models. */
    aiBudgetMs?: number;
    /** Upstream completion requests allowed at once (default 2). */
    aiMaxConcurrent?: number;
    telemetry?: { record(kind: string, entry: Record<string, unknown>): void } | null;
    /** Live synced Magpie catalog; defaults are narrowed to it and topped up with fast models. */
    getCatalogModels?: (() => readonly { id: string; efforts?: readonly string[] }[] | null) | null;
  });
  /** Default fallback model ids (watched by the Magpie sync log). */
  sideTaskModelIds(): string[];
  getSuggestions(opts?: {
    cwd?: string | null;
    prefix?: string;
    limit?: number;
  }): PromptSuggestResponse;
  completePrompt(opts?: {
    prefix?: string;
    cwd?: string | null;
    contextSummary?: string;
  }): Promise<PromptCompleteResponse>;
}
