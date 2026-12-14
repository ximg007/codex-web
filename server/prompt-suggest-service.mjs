import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createModelAvailability,
  hasExplicitModels,
  isModelUnavailableStatus,
  isReasoningExhausted,
  isTimeoutError,
  REASONING_EXHAUSTED_TTL_MS,
  resolveLiveCandidates,
  resolveModelCandidates,
} from "./magpie-model-fallback.mjs";

const SECRET_PATTERNS = [
  /\bsk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{16,}\b/,
  /\btvly-(?:dev-|prod-)?[A-Za-z0-9_-]{12,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}/i,
  /(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret)\s*(?:[:=]|为)\s*["']?[^\s"']{8,}/i,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
];

const SYNTHETIC_RUN_RE = /^Run\s+[a-f0-9]{6,}\s+on\s+thread\b/i;
const MIN_PROMPT_LENGTH = 4;
const MAX_PROMPT_LENGTH = 240;
const MAX_HISTORY_BYTES = 2 * 1024 * 1024;
// Tab completion models, tried in order, each with its own timeout.
// Magpie delisted the Vertex DeepSeek / Cursor GLM models on 2026-12-14; the
// replacement was benchmarked on the live 25-model list the same day
// (max_tokens 80, 3 runs): Gemini 3.5 Flash Lite 0.6-1.4s, Gemini 3.1 Flash
// Lite ~1.0s, CodeArts DeepSeek V4.1 Flash 1017 1.3-1.6s (needs effort
// "none": without it the whole budget goes to reasoning), GLM 5.3 Flash 2-3s.
// At request time the list is narrowed to the live synced catalog and topped
// up with fast models from it (resolveLiveCandidates).
// Override with CODEX_AUTOCOMPLETE_MODEL (comma-separated) and
// CODEX_AUTOCOMPLETE_REASONING_EFFORT; an override skips catalog filtering.
export const DEFAULT_AI_COMPLETE_MODELS = Object.freeze([
  // 3.1 first: 0.6–1.1s live on 2026-12-14, while 3.5 mostly hit the 2.5s timeout.
  Object.freeze({ model: "gcp-ai/gemini-3.1-flash-lite", reasoningEffort: null, timeoutMs: 2500 }),
  Object.freeze({ model: "gcp-ai/gemini-3.5-flash-lite", reasoningEffort: null, timeoutMs: 2500 }),
  Object.freeze({ model: "codearts/deepseek-v4.1-flash-1017", reasoningEffort: "none", timeoutMs: 3000 }),
  Object.freeze({ model: "auto/glm-5.3-flash", reasoningEffort: "low", timeoutMs: 5000 }),
]);
// Used for env-provided models, which carry no timeout of their own.
const DEFAULT_AI_TIMEOUT_MS = 8000;
// Total time for one completion across fallbacks; a fallback is skipped when
// less than MIN_ATTEMPT_MS would be left for it.
const DEFAULT_AI_BUDGET_MS = 6500;
const MIN_ATTEMPT_MS = 800;
const MAX_AI_CACHE_ENTRIES = 200;
// Upstream completion requests allowed at once. Extra prefixes are answered
// empty right away ("busy") instead of queueing behind the model until the
// budget runs out. Override with CODEX_AUTOCOMPLETE_MAX_CONCURRENT.
const DEFAULT_AI_MAX_CONCURRENT = 2;

function resolveMaxConcurrent(value, env) {
  const raw = value ?? env?.CODEX_AUTOCOMPLETE_MAX_CONCURRENT;
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_AI_MAX_CONCURRENT;
}

function autocompleteModels(env) {
  return resolveModelCandidates(
    DEFAULT_AI_COMPLETE_MODELS,
    env.CODEX_AUTOCOMPLETE_MODEL,
    env.CODEX_AUTOCOMPLETE_REASONING_EFFORT,
  );
}

function isProcessAlive(pid) {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function detectMagpieCompletionEndpoint(env = process.env, homeDir = homedir()) {
  const explicitUrl = env.CODEX_AUTOCOMPLETE_API_URL?.trim();
  if (explicitUrl) {
    return {
      available: true,
      backend: "api",
      apiUrl: explicitUrl,
      apiKey: env.CODEX_AUTOCOMPLETE_API_KEY?.trim() || "api-key",
      models: autocompleteModels(env),
    };
  }
  const gatewayPath = join(homeDir, ".config", "magpie", "gateway.json");
  if (!existsSync(gatewayPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(gatewayPath, "utf8"));
    const addr = typeof raw?.addr === "string" ? raw.addr.trim() : "";
    const pid = typeof raw?.pid === "number" ? raw.pid : 0;
    if (!addr || !isProcessAlive(pid)) return null;
    return {
      available: true,
      backend: "magpie",
      apiUrl: `http://${addr}/v1/chat/completions`,
      apiKey: "magpie",
      models: autocompleteModels(env),
    };
  } catch {
    return null;
  }
}

/** The English word the prefix ends on (possibly unfinished), or "". */
export function trailingEnglishWord(prefix) {
  const match = /[A-Za-z][A-Za-z0-9_'-]*$/.exec(String(prefix || ""));
  return match ? match[0] : "";
}

export function sanitizeAiCompletionSuffix(prefix, rawOutput) {
  if (typeof rawOutput !== "string" || !rawOutput.trim()) return "";
  const firstLine =
    rawOutput
      .replace(/^```[\w-]*\s*/g, "")
      .replace(/```$/g, "")
      .split(/\r?\n/)
      .find((line) => line.trim()) ?? "";
  // The model separates a new English word from the prefix with a leading
  // space ("...selector to" + " use..."); trimming it glued words together.
  const leadingSpace = /^[ \t]/.test(firstLine);
  let cleaned = firstLine
    .trim()
    .replace(/^["'“”‘’`「」『』]+|["'“”‘’`「」『』]+$/g, "")
    .replace(/^(?:续写|补全|输出|建议)\s*[:：]\s*/i, "");

  if (!cleaned) return "";
  const rawPrefix = String(prefix || "");
  const trimmedPrefix = rawPrefix.trim();
  // A prefix ending right on an English word is sent with that word as an
  // anchor the model must start its output with (see requestCompletion).
  const anchor = trailingEnglishWord(rawPrefix);
  let overlapped = false;
  if (trimmedPrefix && cleaned.toLowerCase().startsWith(trimmedPrefix.toLowerCase())) {
    cleaned = cleaned.slice(trimmedPrefix.length);
    overlapped = true;
  } else if (anchor && cleaned.toLowerCase().startsWith(anchor.toLowerCase())) {
    // The model rewrote the last word ("to use…", "model selector"), so what
    // follows already carries either the separating space or the missing
    // letters; models never emit that leading space reliably on their own.
    cleaned = cleaned.slice(anchor.length);
    overlapped = true;
  } else if (trimmedPrefix) {
    // Strip partial tail overlap (e.g. prefix ends with "分析一下", output starts with "一下这个")
    const maxOverlap = Math.min(trimmedPrefix.length, cleaned.length, 16);
    for (let len = maxOverlap; len >= 2; len -= 1) {
      const tail = trimmedPrefix.slice(-len).toLowerCase();
      if (cleaned.slice(0, len).toLowerCase() === tail) {
        cleaned = cleaned.slice(len);
        overlapped = true;
        break;
      }
    }
  }

  if (
    !overlapped &&
    leadingSpace &&
    /\S$/.test(rawPrefix) &&
    (/[A-Za-z0-9,.;:!?)\]]$/.test(rawPrefix) || /^[A-Za-z0-9]/.test(cleaned))
  ) {
    cleaned = ` ${cleaned}`;
  }
  if (/\s$/.test(rawPrefix)) cleaned = cleaned.trimStart();

  if (!cleaned.trim()) return "";
  if (containsSensitiveSecret(`${prefix}${cleaned}`)) return "";
  if (cleaned.length > 90) {
    cleaned = cleaned.slice(0, 90);
  }
  return cleaned;
}

export function containsSensitiveSecret(text) {
  if (typeof text !== "string" || !text) return false;
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

export function normalizePromptCandidate(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0 || lines.length > 2) return "";
  return lines.join(" ").replace(/\s+/g, " ").trim();
}

export function isEligiblePromptCandidate(raw) {
  const text = normalizePromptCandidate(raw);
  if (text.length < MIN_PROMPT_LENGTH || text.length > MAX_PROMPT_LENGTH) return false;
  if (text.startsWith("/") || text.startsWith("!")) return false;
  if (SYNTHETIC_RUN_RE.test(text)) return false;
  if (/^[\[{]/.test(text) && /[\]}]$/.test(text)) return false;
  if (containsSensitiveSecret(text)) return false;
  return true;
}

function resolveDefaultHistoryPath() {
  const codexHome = process.env.CODEX_HOME;
  const candidates = [
    codexHome ? join(codexHome, "history.jsonl") : null,
    join(homedir(), ".local", "share", "codex", "history.jsonl"),
    join(homedir(), ".codex", "history.jsonl"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function computeFrecencyScore({ count, lastUsedAt, cwdMatch, nowMs }) {
  const safeCount = Math.max(1, Number(count) || 1);
  const freqScore = Math.log2(safeCount + 1) * 18;
  const ageHours = Math.max(0, (nowMs - (lastUsedAt || 0)) / (1000 * 60 * 60));
  const recencyScore = 40 / (1 + ageHours / 24);
  const cwdBoost = cwdMatch ? 35 : 0;
  return Number((freqScore + recencyScore + cwdBoost).toFixed(2));
}

export class PromptSuggestService {
  constructor({
    store = null,
    historyPath = null,
    env = process.env,
    homeDir = homedir(),
    fetchImpl = globalThis.fetch,
    aiTimeoutMs = null,
    aiBudgetMs = DEFAULT_AI_BUDGET_MS,
    aiMaxConcurrent = null,
    telemetry = null,
    getCatalogModels = null,
  } = {}) {
    this.store = store;
    this.historyPath = historyPath || resolveDefaultHistoryPath();
    this.env = env;
    this.homeDir = homeDir;
    this.fetchImpl = fetchImpl;
    this.aiTimeoutMs = aiTimeoutMs;
    this.aiBudgetMs = aiBudgetMs;
    this.telemetry = telemetry;
    // Lazily reads the live Magpie catalog (the sync service is built later).
    this.getCatalogModels = typeof getCatalogModels === "function" ? getCatalogModels : null;
    this.modelAvailability = createModelAvailability();
    this.aiCache = new Map();
    this.aiInflight = new Map();
    this.aiMaxConcurrent = resolveMaxConcurrent(aiMaxConcurrent, env);
    this.aiActive = 0;
    this.historyCache = {
      path: null,
      mtimeMs: -1,
      size: -1,
      entries: [],
    };
  }

  readHistoryEntries() {
    const targetPath = this.historyPath;
    if (!targetPath || !existsSync(targetPath)) return [];
    let stat;
    try {
      stat = statSync(targetPath);
    } catch {
      return [];
    }
    if (
      this.historyCache.path === targetPath &&
      this.historyCache.mtimeMs === stat.mtimeMs &&
      this.historyCache.size === stat.size
    ) {
      return this.historyCache.entries;
    }
    let rawContent = "";
    try {
      if (stat.size > MAX_HISTORY_BYTES) {
        const buf = readFileSync(targetPath);
        rawContent = buf.subarray(buf.length - MAX_HISTORY_BYTES).toString("utf8");
      } else {
        rawContent = readFileSync(targetPath, "utf8");
      }
    } catch {
      return [];
    }

    const entries = [];
    for (const line of rawContent.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        const text = normalizePromptCandidate(parsed?.text);
        if (!isEligiblePromptCandidate(text)) continue;
        const tsRaw = Number(parsed?.ts);
        const lastUsedAt = Number.isFinite(tsRaw)
          ? tsRaw > 1e12
            ? tsRaw
            : tsRaw * 1000
          : 0;
        entries.push({
          text,
          lastUsedAt,
          cwd: typeof parsed?.cwd === "string" && parsed.cwd ? parsed.cwd : null,
          source: "history",
        });
      } catch {
        // Skip malformed jsonl line
      }
    }

    this.historyCache = {
      path: targetPath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      entries,
    };
    return entries;
  }

  readEpisodeEntries(cwd = null) {
    if (!this.store || typeof this.store.searchEpisodes !== "function") return [];
    const results = [];
    const seenIds = new Set();
    const collect = (episodes) => {
      for (const episode of episodes || []) {
        if (!episode?.episodeId || seenIds.has(episode.episodeId)) continue;
        seenIds.add(episode.episodeId);
        const text = normalizePromptCandidate(episode.intentSummary);
        if (!isEligiblePromptCandidate(text)) continue;
        results.push({
          text,
          lastUsedAt: Number(episode.createdAt) || 0,
          cwd: episode.cwd || null,
          source: "episode",
        });
      }
    };
    try {
      if (cwd) {
        collect(this.store.searchEpisodes({ cwd, limit: 80 }));
      }
      collect(this.store.searchEpisodes({ limit: 150 }));
    } catch {
      // Ignore store read error
    }
    return results;
  }

  getSuggestions({ cwd = null, prefix = "", limit = 120 } = {}) {
    const startedAt = Date.now();
    const clampedLimit = Math.max(1, Math.min(Number(limit) || 120, 300));
    const normalizedPrefix = typeof prefix === "string" ? prefix : "";
    const prefixLower = normalizedPrefix.toLowerCase();

    const aggregated = new Map();
    const ingest = (item) => {
      const key = item.text.toLowerCase();
      const existing = aggregated.get(key);
      if (!existing) {
        aggregated.set(key, {
          text: item.text,
          count: 1,
          lastUsedAt: item.lastUsedAt || 0,
          cwds: new Set(item.cwd ? [item.cwd] : []),
          source: item.source,
        });
        return;
      }
      existing.count += 1;
      if ((item.lastUsedAt || 0) >= existing.lastUsedAt) {
        existing.lastUsedAt = item.lastUsedAt || existing.lastUsedAt;
        existing.text = item.text;
      }
      if (item.cwd) {
        existing.cwds.add(item.cwd);
      }
    };

    for (const item of this.readHistoryEntries()) ingest(item);
    for (const item of this.readEpisodeEntries(cwd)) ingest(item);

    const nowMs = Date.now();
    const ranked = [];
    for (const record of aggregated.values()) {
      let suffix = null;
      if (normalizedPrefix) {
        if (record.text.length <= normalizedPrefix.length) continue;
        if (!record.text.toLowerCase().startsWith(prefixLower)) continue;
        suffix = record.text.slice(normalizedPrefix.length);
        if (!suffix) continue;
      }
      const cwdMatch = Boolean(cwd && record.cwds.has(cwd));
      const score = computeFrecencyScore({
        count: record.count,
        lastUsedAt: record.lastUsedAt,
        cwdMatch,
        nowMs,
      });
      ranked.push({
        text: record.text,
        ...(suffix !== null ? { suffix } : {}),
        count: record.count,
        lastUsedAt: record.lastUsedAt,
        cwd: cwdMatch ? cwd : Array.from(record.cwds)[0] || null,
        source: record.source,
        score,
      });
    }

    ranked.sort((left, right) => right.score - left.score || right.lastUsedAt - left.lastUsedAt);

    return {
      entries: ranked.slice(0, clampedLimit),
      totalCandidates: ranked.length,
      cwd: cwd || null,
      latencyMs: Date.now() - startedAt,
    };
  }

  async completePrompt({ prefix = "", cwd = null, contextSummary = "" } = {}) {
    const startedAt = Date.now();
    const rawPrefix = typeof prefix === "string" ? prefix : "";
    const trimmed = rawPrefix.trim();
    if (trimmed.length < 2 || rawPrefix.length > 240) {
      return { suffix: "", backend: null, cached: false, latencyMs: 0 };
    }
    if (trimmed.startsWith("/") || trimmed.startsWith("!") || containsSensitiveSecret(rawPrefix)) {
      return { suffix: "", backend: null, cached: false, latencyMs: 0 };
    }

    const endpoint = detectMagpieCompletionEndpoint(this.env, this.homeDir);
    if (!endpoint || typeof this.fetchImpl !== "function") {
      return { suffix: "", backend: null, cached: false, latencyMs: Date.now() - startedAt };
    }

    const cacheKey = `${cwd || ""}::${rawPrefix.toLowerCase()}::${String(contextSummary || "").slice(0, 80)}`;
    if (this.aiCache.has(cacheKey)) {
      const hit = this.aiCache.get(cacheKey);
      const latencyMs = Date.now() - startedAt;
      this.recordCompletion({ outcome: "ok", model: hit.model, attempts: 0, latencyMs, cached: true });
      return { suffix: hit.suffix, backend: endpoint.backend, model: hit.model, cached: true, latencyMs };
    }

    // Identical prefixes arriving together (several tabs, a retry) share one
    // upstream request instead of each queueing on the model.
    const pending = this.aiInflight.get(cacheKey);
    if (pending) {
      const shared = await pending;
      const latencyMs = Date.now() - startedAt;
      this.recordCompletion({ outcome: shared.outcome, model: shared.model, attempts: 0, latencyMs, shared: true });
      return { ...shared.response, latencyMs };
    }

    // Concurrent prefixes beyond the limit would only queue on the model and
    // time out together, so they get an immediate empty answer instead.
    if (this.aiActive >= this.aiMaxConcurrent) {
      const latencyMs = Date.now() - startedAt;
      this.recordCompletion({ outcome: "busy", model: null, attempts: 0, latencyMs, busy: true });
      return { suffix: "", backend: endpoint.backend, cached: false, busy: true, latencyMs };
    }

    this.aiActive += 1;
    const request = this.requestCompletion({ endpoint, rawPrefix, cwd, contextSummary, cacheKey, startedAt });
    this.aiInflight.set(cacheKey, request);
    try {
      const { response, outcome, model, attempts } = await request;
      this.recordCompletion({ outcome, model, attempts, latencyMs: response.latencyMs });
      return response;
    } finally {
      this.aiInflight.delete(cacheKey);
      this.aiActive -= 1;
    }
  }

  recordCompletion(entry) {
    this.telemetry?.record("completion", { ...entry, success: entry.outcome === "ok" });
  }

  /** Model ids this service falls back through by default (watched by the Magpie sync log). */
  sideTaskModelIds() {
    return autocompleteModels(this.env).map((candidate) => candidate.model);
  }

  /** Candidates narrowed to the live Magpie catalog; an env override is used as is. */
  candidateModels(endpoint) {
    if (hasExplicitModels(this.env?.CODEX_AUTOCOMPLETE_MODEL)) return endpoint.models;
    let catalogModels = null;
    try {
      catalogModels = this.getCatalogModels?.() ?? null;
    } catch {
      catalogModels = null;
    }
    return resolveLiveCandidates(endpoint.models, catalogModels);
  }

  async requestCompletion({ endpoint, rawPrefix, cwd, contextSummary, cacheKey, startedAt }) {
    const userPromptLines = [];
    if (cwd) userPromptLines.push(`工作目录: ${cwd}`);
    if (contextSummary) userPromptLines.push(`最近上下文: ${String(contextSummary).slice(0, 180)}`);
    userPromptLines.push(`用户输入前缀: ${rawPrefix}`);
    const anchor = trailingEnglishWord(rawPrefix);
    if (anchor) {
      userPromptLines.push(`前缀末尾的英文词: ${anchor}`);
      userPromptLines.push(`请以 ${anchor} 开头输出（原样照抄；如果它没写完就补完整），然后接着写后续内容:`);
    } else {
      userPromptLines.push("请直接输出紧接在前缀后面的自然续写:");
    }

    const messages = [
      {
        role: "system",
        content:
          "你是 AI 编程助手输入框的幽灵文字续写引擎。根据用户输入前缀和上下文，只输出紧接在前缀后面的简短单行续写（8-28字）。除了要求你照抄的前缀末尾英文词，严禁重复用户输入前缀，严禁加引号、标签或解释。英文单词之间正常使用空格。",
      },
      { role: "user", content: userPromptLines.join("\n") },
    ];
    const finish = (outcome, suffix, model, attempts) => ({
      outcome,
      model: model ?? null,
      attempts,
      response: {
        suffix,
        backend: endpoint.backend,
        ...(model ? { model } : {}),
        cached: false,
        latencyMs: Date.now() - startedAt,
      },
    });

    // A delisted/rejected model (400/403/404/405/422), a timeout or an answer
    // that is all reasoning falls through to the next candidate while the
    // budget lasts; any other failure ends the try.
    const deadline = startedAt + this.aiBudgetMs;
    let attempts = 0;
    let lastModel = null;
    let outcome = "unavailable";
    for (const candidate of this.modelAvailability.pick(this.candidateModels(endpoint))) {
      const remaining = deadline - Date.now();
      if (attempts > 0 && remaining < MIN_ATTEMPT_MS) break;
      attempts += 1;
      lastModel = candidate.model;
      const perAttemptMs = this.aiTimeoutMs ?? candidate.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
      const timeoutMs = Math.min(perAttemptMs, Math.max(remaining, MIN_ATTEMPT_MS));
      try {
        const res = await this.fetchImpl(endpoint.apiUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${endpoint.apiKey}`,
          },
          body: JSON.stringify({
            model: candidate.model,
            ...(candidate.reasoningEffort ? { reasoning_effort: candidate.reasoningEffort } : {}),
            max_tokens: 80,
            temperature: 0.2,
            messages,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (isModelUnavailableStatus(res.status)) {
          this.modelAvailability.markUnavailable(candidate.model);
          outcome = "unavailable";
          continue;
        }
        if (!res.ok) return finish("error", "", candidate.model, attempts);
        const payload = await res.json();
        if (isReasoningExhausted(payload)) {
          this.modelAvailability.markUnavailable(candidate.model, REASONING_EXHAUSTED_TTL_MS);
          outcome = "empty";
          continue;
        }
        const rawContent = payload?.choices?.[0]?.message?.content;
        const contentText =
          typeof rawContent === "string"
            ? rawContent
            : Array.isArray(rawContent)
              ? rawContent.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
              : "";
        const suffix = sanitizeAiCompletionSuffix(rawPrefix, contentText);
        this.modelAvailability.recordSuccess(candidate.model);
        if (suffix) {
          if (this.aiCache.size >= MAX_AI_CACHE_ENTRIES) {
            const oldestKey = this.aiCache.keys().next().value;
            if (oldestKey !== undefined) this.aiCache.delete(oldestKey);
          }
          this.aiCache.set(cacheKey, { suffix, model: candidate.model });
        }
        return finish(suffix ? "ok" : "empty", suffix, candidate.model, attempts);
      } catch (error) {
        if (isTimeoutError(error)) {
          // Two timeouts in a row park the model briefly (recordTimeout).
          this.modelAvailability.recordTimeout(candidate.model);
          outcome = "timeout";
          continue;
        }
        return finish("error", "", candidate.model, attempts);
      }
    }
    return finish(outcome, "", lastModel, attempts);
  }
}
