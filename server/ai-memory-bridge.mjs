import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DEFAULT_SERVER_URL = "http://127.0.0.1:49374/mcp?profile=full";
const DEFAULT_TIMEOUT_MS = 3500;
const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function assertLoopbackUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (!["http:", "https:"].includes(parsed.protocol) || !ALLOWED_LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error("ai-memory bridge only allows loopback URLs");
  }
  return parsed.toString();
}

function resolveLocalAuthToken(env = process.env, homeDir = homedir()) {
  if (env.AI_MEMORY_TOKEN?.trim()) return env.AI_MEMORY_TOKEN.trim();
  const candidates = [
    join(homeDir, "Library", "Application Support", "ai-memory", "auth-token"),
    join(homeDir, ".local", "share", "ai-memory", "auth-token"),
  ];
  for (const filePath of candidates) {
    if (existsSync(filePath)) {
      try {
        const token = readFileSync(filePath, "utf8").trim();
        if (token) return token;
      } catch {
        // ignore unreadable token file
      }
    }
  }
  return null;
}

/**
 * Safe loopback bridge to local akitaonrails/ai-memory HTTP MCP hub (:49374).
 * Always enforces short timeouts and graceful offline degradation.
 */
export class AiMemoryBridge {
  constructor({
    serverUrl = process.env.AI_MEMORY_URL || DEFAULT_SERVER_URL,
    token = null,
    env = process.env,
    homeDir = homedir(),
    fetchImpl = globalThis.fetch,
    defaultWorkspace = "default",
    defaultProject = "adisonlau",
  } = {}) {
    this.serverUrl = assertLoopbackUrl(serverUrl);
    this.explicitToken = token;
    this.env = env;
    this.homeDir = homeDir;
    this.fetchImpl = fetchImpl;
    this.defaultWorkspace = defaultWorkspace;
    this.defaultProject = defaultProject;
    this.rpcSeq = 1;
  }

  getToken() {
    return this.explicitToken || resolveLocalAuthToken(this.env, this.homeDir);
  }

  async callTool(name, args = {}) {
    const token = this.getToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const headers = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const resp = await this.fetchImpl(this.serverUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: this.rpcSeq++,
          method: "tools/call",
          params: { name, arguments: args },
        }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        throw new Error(`ai-memory HTTP ${resp.status}`);
      }
      const payload = await resp.json();
      if (payload?.error) {
        throw new Error(payload.error.message || "ai-memory RPC error");
      }
      const result = payload?.result;
      const text = result?.content?.[0]?.text ?? "";
      if (result?.isError) {
        throw new Error(text || "ai-memory tool returned error");
      }
      if (!text) return {};
      try {
        return JSON.parse(text);
      } catch {
        return { text };
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async getStatus({ workspace = this.defaultWorkspace, project = this.defaultProject } = {}) {
    try {
      const data = await this.callTool("memory_status", { workspace, project });
      return { available: true, workspace, project, ...data };
    } catch (err) {
      return {
        available: false,
        workspace,
        project,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listRecent({
    workspace = this.defaultWorkspace,
    project = this.defaultProject,
    limit = 15,
    pathPrefix = null,
  } = {}) {
    try {
      const clamped = Math.max(1, Math.min(Number(limit) || 15, 50));
      const args = { workspace, project, limit: clamped };
      if (pathPrefix) args.path_prefix = pathPrefix;
      const data = await this.callTool("memory_recent", args);
      return { available: true, hits: Array.isArray(data.hits) ? data.hits : [] };
    } catch (err) {
      return {
        available: false,
        hits: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async search({
    workspace = this.defaultWorkspace,
    project = this.defaultProject,
    query,
    limit = 15,
    global = false,
  } = {}) {
    const cleanQuery = String(query || "").trim();
    if (!cleanQuery) return this.listRecent({ workspace, project, limit });
    try {
      const clamped = Math.max(1, Math.min(Number(limit) || 15, 30));
      const args = global
        ? { query: cleanQuery, limit: clamped, global: true }
        : { workspace, project, query: cleanQuery, limit: clamped };
      const data = await this.callTool("memory_query", args);
      return {
        available: true,
        hits: Array.isArray(data.hits) ? data.hits : [],
        globalScopeHits: Array.isArray(data.global_scope_hits) ? data.global_scope_hits : [],
      };
    } catch (err) {
      return {
        available: false,
        hits: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async readPage({
    workspace = this.defaultWorkspace,
    project = this.defaultProject,
    path,
    maxChars = 12000,
  } = {}) {
    const cleanPath = String(path || "").trim();
    if (!cleanPath) {
      const err = new Error("path is required");
      err.statusCode = 400;
      throw err;
    }
    const clamped = Math.max(500, Math.min(Number(maxChars) || 12000, 32000));
    const data = await this.callTool("memory_read_page", {
      workspace,
      project,
      path: cleanPath,
      max_chars: clamped,
    });
    return { available: true, page: data };
  }

  async runLint({ workspace = this.defaultWorkspace, project = this.defaultProject } = {}) {
    try {
      const data = await this.callTool("memory_lint", {
        workspace,
        project,
        dry_run: true,
        no_llm: true,
      });
      return { available: true, report: data };
    } catch (err) {
      return {
        available: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
