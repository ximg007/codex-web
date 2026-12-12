export class AiMemoryBridge {
  constructor(opts?: {
    serverUrl?: string;
    token?: string | null;
    env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
    homeDir?: string;
    fetchImpl?: typeof globalThis.fetch;
    defaultWorkspace?: string;
    defaultProject?: string;
  });
  getStatus(opts?: { workspace?: string; project?: string }): Promise<Record<string, unknown>>;
  listRecent(opts?: {
    workspace?: string;
    project?: string;
    limit?: number;
    pathPrefix?: string | null;
  }): Promise<Record<string, unknown>>;
  search(opts?: {
    workspace?: string;
    project?: string;
    query: string;
    limit?: number;
    global?: boolean;
  }): Promise<Record<string, unknown>>;
  readPage(opts?: {
    workspace?: string;
    project?: string;
    path: string;
    maxChars?: number;
  }): Promise<Record<string, unknown>>;
  runLint(opts?: { workspace?: string; project?: string }): Promise<Record<string, unknown>>;
}
