export class ConfigIntentService {
  constructor(opts?: {
    env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
    homeDir?: string;
    fetchImpl?: typeof globalThis.fetch;
    telemetry?: { record(kind: string, entry: Record<string, unknown>): void } | null;
    /** Live synced Magpie catalog; defaults are narrowed to it and topped up with fast models. */
    getCatalogModels?: (() => readonly { id: string; efforts?: readonly string[] }[] | null) | null;
  });
  /** Default fallback model ids (watched by the Magpie sync log). */
  sideTaskModelIds(): string[];
  parseIntent(input?: {
    target: "policy" | "trigger" | "channel";
    text: string;
    defaultCwd?: string | null;
  }): Promise<{
    source: "llm" | "rules";
    summary: string;
    config: Record<string, unknown>;
  }>;
}
