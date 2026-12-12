export class ConfigIntentService {
  constructor(opts?: {
    env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
    homeDir?: string;
    fetchImpl?: typeof globalThis.fetch;
  });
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
