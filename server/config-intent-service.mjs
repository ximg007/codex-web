import { existsSync, readFileSync } from "node:fs";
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

// Config intent models, tried in order (a delisted model falls through).
// Same replacement as Tab completion after Magpie delisted the Vertex
// DeepSeek / Cursor GLM models (2026-12-14); narrowed to the live synced
// catalog at request time (resolveLiveCandidates).
// Override with CODEX_INTENT_MODEL (comma-separated) and
// CODEX_INTENT_REASONING_EFFORT; an override skips catalog filtering.
export const DEFAULT_INTENT_MODELS = Object.freeze([
  // 3.1 first, same order as Tab completion: it answered faster and more steadily live (2026-12-14).
  Object.freeze({ model: "gcp-ai/gemini-3.1-flash-lite", reasoningEffort: null, timeoutMs: 6000 }),
  Object.freeze({ model: "gcp-ai/gemini-3.5-flash-lite", reasoningEffort: null, timeoutMs: 6000 }),
  Object.freeze({ model: "codearts/deepseek-v4.1-flash-1017", reasoningEffort: "none", timeoutMs: 6000 }),
  Object.freeze({ model: "auto/glm-5.3-flash", reasoningEffort: "low", timeoutMs: 12000 }),
]);
// Used for env-provided models, which carry no timeout of their own.
const DEFAULT_TIMEOUT_MS = 12000;
// Total time for one intent across fallbacks; a fallback is skipped when less
// than MIN_INTENT_ATTEMPT_MS would be left for it.
const INTENT_BUDGET_MS = 15000;
const MIN_INTENT_ATTEMPT_MS = 1500;

function intentModels(env) {
  return resolveModelCandidates(DEFAULT_INTENT_MODELS, env.CODEX_INTENT_MODEL, env.CODEX_INTENT_REASONING_EFFORT);
}
const ALLOWED_SCOPES = new Set(["all", "headless", "interactive"]);
const ALLOWED_ACTIONS = new Set(["allow", "deny", "ask"]);
const ALLOWED_TRIGGER_KINDS = new Set(["cron", "fs_watch", "webhook"]);
const ALLOWED_CHANNEL_KINDS = new Set(["macos", "webhook", "telegram", "feishu"]);

function isProcessAlive(pid) {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function detectMagpieEndpoint(env = process.env, homeDir = homedir()) {
  if (env.CODEX_INTENT_DISABLE_LLM === "1") return null;
  const explicitUrl = env.CODEX_INTENT_API_URL?.trim();
  if (explicitUrl) {
    return {
      backend: "api",
      apiUrl: explicitUrl,
      apiKey: env.CODEX_INTENT_API_KEY?.trim() || "api-key",
      models: intentModels(env),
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
      backend: "magpie",
      apiUrl: `http://${addr}/v1/chat/completions`,
      apiKey: "magpie",
      models: intentModels(env),
    };
  } catch {
    return null;
  }
}

function isSafeRegex(pattern) {
  if (pattern === null || pattern === undefined || pattern === "") return true;
  if (typeof pattern !== "string" || pattern.length > 200) return false;
  try {
    new RegExp(pattern, "i");
    return true;
  } catch {
    return false;
  }
}

function extractPathFromText(text) {
  const match = String(text || "").match(/(\/[A-Za-z0-9._~/-]{2,})/);
  return match ? match[1].replace(/[，。,.;；:：]+$/, "") : null;
}

function extractJsonBlock(rawText) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) return null;
  try {
    return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
  } catch {
    return null;
  }
}

const POLICY_METHODS = new Set([
  "*",
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "execCommandApproval",
]);

/**
 * The policy engine compares `method` exactly, so shorthand from the LLM
 * ("commandExecution", "fileChange", "all") must become a full approval
 * method or the rule never fires. Unknown values return null.
 */
export function normalizePolicyMethod(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;
  if (POLICY_METHODS.has(value)) return value;
  const key = value.toLowerCase().replace(/[^a-z]/g, "");
  if (key === "all" || key === "any") return "*";
  if (/permission/.test(key)) return "item/permissions/requestApproval";
  if (/filechange|file|patch|edit|write/.test(key)) return "item/fileChange/requestApproval";
  if (/commandexecution|command|exec|shell/.test(key)) return "item/commandExecution/requestApproval";
  return null;
}

function sanitizePolicyConfig(raw, fallbackText) {
  const cfg = raw && typeof raw === "object" ? raw : {};
  const action = ALLOWED_ACTIONS.has(cfg.action) ? cfg.action : "ask";
  const scope = ALLOWED_SCOPES.has(cfg.scope) ? cfg.scope : "all";
  const method = normalizePolicyMethod(cfg.method) ?? "item/commandExecution/requestApproval";
  const commandRegex =
    typeof cfg.commandRegex === "string" && cfg.commandRegex.trim() && isSafeRegex(cfg.commandRegex.trim())
      ? cfg.commandRegex.trim()
      : null;
  const cwdPrefix =
    typeof cfg.cwdPrefix === "string" && cfg.cwdPrefix.trim() ? cfg.cwdPrefix.trim() : null;
  const priorityNum = Number(cfg.priority);
  const priority = Number.isFinite(priorityNum) ? Math.max(1, Math.min(999, Math.floor(priorityNum))) : 50;
  const name =
    typeof cfg.name === "string" && cfg.name.trim()
      ? cfg.name.trim().slice(0, 60)
      : String(fallbackText || "自定义安全规则").trim().slice(0, 36);

  return { name, scope, method, commandRegex, cwdPrefix, action, priority, enabled: true };
}

function sanitizeTriggerConfig(raw, fallbackText, defaultCwd) {
  const cfg = raw && typeof raw === "object" ? raw : {};
  const kind = ALLOWED_TRIGGER_KINDS.has(cfg.kind) ? cfg.kind : "cron";
  const rawSpec = cfg.spec && typeof cfg.spec === "object" ? cfg.spec : {};
  let spec;
  if (kind === "cron") {
    const cron = typeof rawSpec.cron === "string" && rawSpec.cron.trim().split(/\s+/).length === 5
      ? rawSpec.cron.trim()
      : "0 9 * * *";
    spec = { cron };
  } else if (kind === "fs_watch") {
    const watchPath =
      typeof rawSpec.watchPath === "string" && rawSpec.watchPath.trim()
        ? rawSpec.watchPath.trim()
        : defaultCwd || "/Users/adisonlau";
    spec = { watchPath };
  } else {
    const secret =
      typeof rawSpec.secret === "string" && rawSpec.secret.trim()
        ? rawSpec.secret.trim()
        : "codex-webhook-secret";
    spec = { secret };
  }
  const sandboxProfile = cfg.sandboxProfile === "workspace-write" ? "workspace-write" : "read-only";
  const cwd = typeof cfg.cwd === "string" && cfg.cwd.trim() ? cfg.cwd.trim() : defaultCwd || null;
  const name =
    typeof cfg.name === "string" && cfg.name.trim()
      ? cfg.name.trim().slice(0, 60)
      : String(fallbackText || "自动化任务").trim().slice(0, 36);
  const promptTemplate =
    typeof cfg.promptTemplate === "string" && cfg.promptTemplate.trim()
      ? cfg.promptTemplate.trim()
      : String(fallbackText || "检查当前项目状态并输出摘要").trim();

  return { name, kind, spec, promptTemplate, cwd, sandboxProfile, enabled: true };
}

function sanitizeChannelConfig(raw, fallbackText) {
  const cfg = raw && typeof raw === "object" ? raw : {};
  const kind = ALLOWED_CHANNEL_KINDS.has(cfg.kind) ? cfg.kind : "macos";
  const name =
    typeof cfg.name === "string" && cfg.name.trim()
      ? cfg.name.trim().slice(0, 50)
      : String(fallbackText || "通知渠道").trim().slice(0, 32);
  const config = cfg.config && typeof cfg.config === "object" ? cfg.config : {};
  return { name, kind, config, enabled: true };
}

function parsePolicyByRules(text) {
  const lower = text.toLowerCase();
  const cwdPrefix = extractPathFromText(text);
  const isDeny = /(禁止|拦截|阻止|拒绝|不许|不要|deny|block|forbid)/i.test(text);
  const isAllow = !isDeny && /(允许|放行|免审批|自动通过|allow|auto)/i.test(text);
  const action = isDeny ? "deny" : isAllow ? "allow" : "ask";
  const scope = /(后台|自动|无头|定时|headless|cron)/i.test(text)
    ? "headless"
    : /(手动|对话|交互|interactive)/i.test(text)
      ? "interactive"
      : "all";

  const isFileMethod = /(修改文件|写文件|写入|patch|filechange)/i.test(text) && !/(命令|shell|git|npm|rm|test)/i.test(text);
  const method = isFileMethod
    ? "item/fileChange/requestApproval"
    : "item/commandExecution/requestApproval";

  let commandRegex = null;
  const regexParts = [];
  if (/rm\s+-rf|删库|强制删除|删除目录/i.test(text)) regexParts.push("rm\\s+-[a-z]*r[a-z]*f");
  if (/强推|force\s*push|git\s+push.*(-f|--force)/i.test(text)) regexParts.push("git\\s+push.*(--force|-f\\b)");
  if (/git\s+(status|diff|log)|只读\s*git/i.test(text)) regexParts.push("^git\\s+(status|diff|log)(\\s|$)");
  if (/npm\s+test|vitest|pytest|测试命令|运行测试/i.test(text)) regexParts.push("^(npm\\s+test|npm\\s+run\\s+test|npx\\s+vitest|vitest|pytest)(\\s|$)");
  if (/npm\s+run\s+build|构建/i.test(text)) regexParts.push("^npm\\s+run\\s+build(\\s|$)");
  if (regexParts.length > 0 && !isFileMethod) {
    commandRegex = regexParts.join("|");
  }

  const actionLabel = action === "deny" ? "自动拦截" : action === "allow" ? "自动放行" : "人工确认";
  const name = text.trim().slice(0, 28) || `${actionLabel}规则`;
  return {
    source: "rules",
    summary: `已解析为「${actionLabel}」策略（${isFileMethod ? "文件写入" : "终端命令"}${cwdPrefix ? ` · 限定目录 ${cwdPrefix}` : ""}）`,
    config: sanitizePolicyConfig(
      { name, scope, method, commandRegex, cwdPrefix, action, priority: action === "deny" ? 10 : 30 },
      text,
    ),
  };
}

function parseTriggerByRules(text, defaultCwd) {
  const cwd = extractPathFromText(text) || defaultCwd || "/Users/adisonlau/codex-web";
  const sandboxProfile = /(修复|修改|写入|自动提交|自动改)/i.test(text) ? "workspace-write" : "read-only";

  let kind = "cron";
  let spec = { cron: "0 9 * * *" };
  let scheduleLabel = "每天 09:00";

  if (/(文件变动|文件修改|监听目录|目录变化|fs\.watch|watch)/i.test(text)) {
    kind = "fs_watch";
    spec = { watchPath: cwd };
    scheduleLabel = `监听目录 ${cwd}`;
  } else if (/(webhook|ci|github|回调|流水线)/i.test(text)) {
    kind = "webhook";
    spec = { secret: "codex-webhook-secret" };
    scheduleLabel = "外部 Webhook 触发";
  } else {
    const timeMatch = text.match(/(?:早上|上午|晚上|下午|每天|每日|工作日)?\s*(\d{1,2})\s*(?:点|:|：)\s*(\d{1,2})?/);
    const isWeekday = /(工作日|周一到周五|周一至周五)/i.test(text);
    const isEvening = /(晚上|下午|傍晚)/i.test(text);
    if (/每\s*30\s*分钟|半小时/i.test(text)) {
      spec = { cron: "*/30 * * * *" };
      scheduleLabel = "每 30 分钟";
    } else if (/每小时|整点/i.test(text)) {
      spec = { cron: "0 * * * *" };
      scheduleLabel = "每小时整点";
    } else if (timeMatch) {
      let hour = parseInt(timeMatch[1], 10);
      const minute = timeMatch[2] ? parseInt(timeMatch[2], 10) : 0;
      if (isEvening && hour < 12) hour += 12;
      hour = Math.max(0, Math.min(23, hour));
      const clampedMin = Math.max(0, Math.min(59, minute));
      spec = { cron: `${clampedMin} ${hour} * * ${isWeekday ? "1-5" : "*"}` };
      scheduleLabel = `${isWeekday ? "工作日" : "每天"} ${String(hour).padStart(2, "0")}:${String(clampedMin).padStart(2, "0")}`;
    }
  }

  const name = text.trim().slice(0, 24) || "自动巡检任务";
  return {
    source: "rules",
    summary: `已解析为「${scheduleLabel}」触发任务（${sandboxProfile === "read-only" ? "只读安全模式" : "工作区可写模式"}）`,
    config: sanitizeTriggerConfig(
      { name, kind, spec, promptTemplate: text.trim(), cwd, sandboxProfile },
      text,
      defaultCwd,
    ),
  };
}

function parseChannelByRules(text) {
  const kind = /(飞书|feishu|lark)/i.test(text)
    ? "feishu"
    : /(telegram|电报|tg)/i.test(text)
      ? "telegram"
      : /(webhook|回调|http)/i.test(text)
        ? "webhook"
        : "macos";
  const urlMatch = text.match(/https?:\/\/[^\s]+/);
  const config =
    kind === "feishu"
      ? { webhookUrl: urlMatch ? urlMatch[0] : "" }
      : kind === "webhook"
        ? { url: urlMatch ? urlMatch[0] : "" }
        : {};
  return {
    source: "rules",
    summary: `已识别为「${kind}」通知渠道`,
    config: sanitizeChannelConfig({ name: text.trim().slice(0, 24) || `${kind} 渠道`, kind, config }, text),
  };
}

export class ConfigIntentService {
  constructor({
    env = process.env,
    homeDir = homedir(),
    fetchImpl = globalThis.fetch,
    telemetry = null,
    getCatalogModels = null,
  } = {}) {
    this.telemetry = telemetry;
    this.env = env;
    this.homeDir = homeDir;
    this.fetchImpl = fetchImpl;
    // Lazily reads the live Magpie catalog (the sync service is built later).
    this.getCatalogModels = typeof getCatalogModels === "function" ? getCatalogModels : null;
  }

  /** Model ids this service falls back through by default (watched by the Magpie sync log). */
  sideTaskModelIds() {
    return intentModels(this.env).map((candidate) => candidate.model);
  }

  /** Candidates narrowed to the live Magpie catalog; an env override is used as is. */
  candidateModels(endpoint) {
    if (hasExplicitModels(this.env?.CODEX_INTENT_MODEL)) return endpoint.models;
    let catalogModels = null;
    try {
      catalogModels = this.getCatalogModels?.() ?? null;
    } catch {
      catalogModels = null;
    }
    return resolveLiveCandidates(endpoint.models, catalogModels);
  }

  async parseIntent({ target, text, defaultCwd = null } = {}) {
    const cleanText = String(text || "").trim();
    if (!cleanText) {
      const err = new Error("请先用自然语言描述你的需求");
      err.statusCode = 400;
      throw err;
    }
    if (!["policy", "trigger", "channel"].includes(target)) {
      const err = new Error("target must be one of policy, trigger, channel");
      err.statusCode = 400;
      throw err;
    }

    const startedAt = Date.now();
    const endpoint = detectMagpieEndpoint(this.env, this.homeDir);
    let llm = { result: null, reason: "no_endpoint", model: null, attempts: 0 };
    if (endpoint && typeof this.fetchImpl === "function") {
      try {
        llm = await this.runLlm(endpoint, target, cleanText, defaultCwd);
      } catch {
        // Fall back silently to deterministic Chinese/English rule parser
        llm = { result: null, reason: "error", model: null, attempts: 1 };
      }
    }
    this.telemetry?.record("intent", {
      outcome: llm.result ? "llm" : llm.reason,
      success: Boolean(llm.result),
      target,
      model: llm.model,
      attempts: llm.attempts,
      latencyMs: Date.now() - startedAt,
    });
    if (llm.result) return llm.result;

    if (target === "policy") return parsePolicyByRules(cleanText);
    if (target === "trigger") return parseTriggerByRules(cleanText, defaultCwd);
    return parseChannelByRules(cleanText);
  }

  async parseWithLlm(endpoint, target, text, defaultCwd) {
    return (await this.runLlm(endpoint, target, text, defaultCwd)).result;
  }

  async runLlm(endpoint, target, text, defaultCwd) {
    const systemPrompt =
      target === "policy"
        ? `你是 Codex Web 安全策略解析器。把用户自然语言转为严格 JSON：{"summary":"一句话中文摘要","config":{"name":"简短中文名","scope":"all|headless|interactive","method":"item/commandExecution/requestApproval 或 item/fileChange/requestApproval 或 *","commandRegex":"合法JS正则或null","cwdPrefix":"绝对路径或null","action":"allow|deny|ask","priority":10}}。仅输出 JSON。`
        : target === "trigger"
          ? `你是 Codex Web 自动化触发器解析器。把用户自然语言转为严格 JSON：{"summary":"一句话中文摘要","config":{"name":"简短中文名","kind":"cron|fs_watch|webhook","spec":{"cron":"5段cron"} 或 {"watchPath":"路径"} 或 {"secret":"密钥"},"promptTemplate":"清晰执行指令","cwd":"${defaultCwd || "/Users/adisonlau/codex-web"}","sandboxProfile":"read-only|workspace-write"}}。仅输出 JSON。`
          : `你是 Codex Web 通知渠道解析器。把用户自然语言转为严格 JSON：{"summary":"一句话中文摘要","config":{"name":"简短中文名","kind":"macos|webhook|telegram|feishu","config":{}}}。仅输出 JSON。`;

    this.modelAvailability ??= createModelAvailability();
    // A delisted/forbidden model (403/404) or a timeout falls through to the
    // next candidate while the budget lasts; any other failure drops back to
    // the rule parser.
    const deadline = Date.now() + INTENT_BUDGET_MS;
    let attempts = 0;
    let model = null;
    let reason = "unavailable";
    for (const candidate of this.modelAvailability.pick(this.candidateModels(endpoint))) {
      const remaining = deadline - Date.now();
      if (attempts > 0 && remaining < MIN_INTENT_ATTEMPT_MS) break;
      attempts += 1;
      model = candidate.model;
      const fail = (why) => ({ result: null, reason: why, model, attempts });
      const timeoutMs = Math.min(candidate.timeoutMs ?? DEFAULT_TIMEOUT_MS, Math.max(remaining, MIN_INTENT_ATTEMPT_MS));
      let content;
      try {
        const resp = await this.fetchImpl(endpoint.apiUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${endpoint.apiKey}`,
          },
          body: JSON.stringify({
            model: candidate.model,
            ...(candidate.reasoningEffort ? { reasoning_effort: candidate.reasoningEffort } : {}),
            temperature: 0.1,
            max_tokens: 320,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: text },
            ],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (isModelUnavailableStatus(resp.status)) {
          this.modelAvailability.markUnavailable(candidate.model);
          reason = "unavailable";
          continue;
        }
        if (!resp.ok) return fail("http_error");
        const data = await resp.json();
        if (isReasoningExhausted(data)) {
          this.modelAvailability.markUnavailable(candidate.model, REASONING_EXHAUSTED_TTL_MS);
          reason = "empty";
          continue;
        }
        content = data?.choices?.[0]?.message?.content;
      } catch (error) {
        if (isTimeoutError(error)) {
          this.modelAvailability.recordTimeout(candidate.model);
          reason = "timeout";
          continue;
        }
        return fail("error");
      }
      this.modelAvailability.recordSuccess(candidate.model);
      const parsed = extractJsonBlock(content);
      if (!parsed || typeof parsed !== "object" || !parsed.config) return fail("bad_json");

      const config =
        target === "policy"
          ? sanitizePolicyConfig(parsed.config, text)
          : target === "trigger"
            ? sanitizeTriggerConfig(parsed.config, text, defaultCwd)
            : sanitizeChannelConfig(parsed.config, text);

      return {
        result: {
          source: "llm",
          summary:
            typeof parsed.summary === "string" && parsed.summary.trim()
              ? parsed.summary.trim()
              : `已由 AI 解析为「${config.name}」配置`,
          config,
        },
        reason: "llm",
        model,
        attempts,
      };
    }
    return { result: null, reason, model, attempts };
  }
}
