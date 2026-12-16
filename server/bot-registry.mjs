import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { computeNextCronTime, DEFAULT_TRIGGER_BUDGET } from "./trigger-engine.mjs";

/**
 * Bot registry: loads `<botsDir>/<slug>/bot.json` (schema v1) plus persona and prompt files, and validates
 * them fail-closed. Bot definitions live outside the repository (default ~/.local/share/codex-web/bots);
 * only a fictional fixture is checked in.
 */

export const BOT_SCHEMA_VERSION = 1;
export const BOT_SANDBOXES = Object.freeze(["read-only", "workspace-write"]);
export const PERSONA_DELIVERIES = Object.freeze(["developer", "developer+firstTurn"]);
export const BOT_EFFORTS = Object.freeze(["highest", "low", "medium", "high", "xhigh", "max", "ultra"]);
export const DEFAULT_PERSONA_DELIVERY = "developer+firstTurn";
export const DEFAULT_EFFORT = "highest";

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const CRON_FIELD_RE = /^[0-9*,/-]+$/;

// Same families as ~/grokbot-transfer/verify-export.py; keyword literals are split so the repo never
// carries them contiguously. A lookbehind avoids matching inside words such as "task-...".
const CREDENTIAL_PATTERNS = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9]{20,}/,
  /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}/,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{30,}/,
  /(?<![A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  new RegExp(
    "(?:api[_-]?key|access[_-]?tok" + "en|pass" + "wd|pass" + "word|sec" + "ret)[ ]*[:=][ ]*.?[A-Za-z0-9_./+=-]{12,}",
    "i",
  ),
];

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmptyString = (v) => typeof v === "string" && v.trim().length > 0;
const isStringArray = (v) => Array.isArray(v) && v.every(nonEmptyString);

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function expandHome(p, homeDir) {
  if (p === "~") return homeDir;
  if (p.startsWith("~/")) return join(homeDir, p.slice(2));
  return p;
}

function canonicalTimeZone(tz) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function defaultLocalTimeZone() {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function resolveBotsDir(env = process.env) {
  const override = typeof env?.CODEX_WEB_BOTS_DIR === "string" ? env.CODEX_WEB_BOTS_DIR.trim() : "";
  return override || join(homedir(), ".local/share/codex-web/bots");
}

/** True when `text` contains a credential-shaped string. Never returns the match itself. */
export function findCredentialSuspects(text) {
  const s = String(text ?? "");
  return CREDENTIAL_PATTERNS.some((re) => re.test(s));
}

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

/**
 * Applies `{from, to, reason}` replacements in order. Each `from` must occur exactly once in the text
 * as it stands at that step; failing entries are reported by index and not applied.
 */
export function applyAdaptations(text, adaptations) {
  const errors = [];
  let out = String(text ?? "");
  (Array.isArray(adaptations) ? adaptations : []).forEach((a, i) => {
    if (!isPlainObject(a) || !nonEmptyString(a.from) || typeof a.to !== "string" || !nonEmptyString(a.reason)) {
      errors.push(`adaptation_invalid:${i}`);
      return;
    }
    const n = countOccurrences(out, a.from);
    if (n === 0) errors.push(`adaptation_not_found:${i}`);
    else if (n > 1) errors.push(`adaptation_ambiguous:${i}`);
    else out = out.split(a.from).join(a.to);
  });
  return { text: out, errors };
}

function isValidCron(expr, nowMs) {
  if (!nonEmptyString(expr)) return false;
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5 || !fields.every((f) => CRON_FIELD_RE.test(f))) return false;
  try {
    return computeNextCronTime(expr, nowMs) !== null;
  } catch {
    return false;
  }
}

function normalizeGuards(g) {
  if (g === undefined || g === null) return { ok: true, value: null };
  if (!isPlainObject(g)) return { ok: false };
  const out = {};
  for (const k of Object.keys(g)) if (k !== "tradingDay" && k !== "maxLatenessMs") return { ok: false };
  if (g.tradingDay !== undefined) {
    if (!nonEmptyString(g.tradingDay)) return { ok: false };
    out.tradingDay = g.tradingDay;
  }
  if (g.maxLatenessMs !== undefined) {
    if (!Number.isInteger(g.maxLatenessMs) || g.maxLatenessMs <= 0) return { ok: false };
    out.maxLatenessMs = g.maxLatenessMs;
  }
  return { ok: true, value: out };
}

function normalizeDeliverable(d) {
  if (d === undefined || d === null) return { ok: true, value: null };
  if (!isPlainObject(d)) return { ok: false };
  const allowed = { file: ["kind", "dir", "glob", "mustContain"], message: ["kind", "mustContain", "quietWhen"], manual: ["kind"] };
  const keys = allowed[d.kind];
  if (!keys || Object.keys(d).some((k) => !keys.includes(k))) return { ok: false };
  if (d.mustContain !== undefined && !isStringArray(d.mustContain)) return { ok: false };
  // quietWhen: an exact reply marker meaning "nothing to report" (verified, but no notification).
  if (d.quietWhen !== undefined && (typeof d.quietWhen !== "string" || !d.quietWhen.trim())) return { ok: false };
  if (d.kind === "file") {
    if (!nonEmptyString(d.dir)) return { ok: false };
    if (d.glob !== undefined && !nonEmptyString(d.glob)) return { ok: false };
  }
  return { ok: true, value: { ...d } };
}

function normalizeRequires(r) {
  if (r === undefined) return { paths: [], skills: [], mcp: [] };
  if (!isPlainObject(r)) return null;
  const out = {};
  for (const k of Object.keys(r)) if (!["paths", "skills", "mcp"].includes(k)) return null;
  for (const k of ["paths", "skills", "mcp"]) {
    if (r[k] === undefined) out[k] = [];
    else if (isStringArray(r[k])) out[k] = [...r[k]];
    else return null;
  }
  return out;
}

function normalizeBudget(b) {
  if (b === undefined) return { ...DEFAULT_TRIGGER_BUDGET };
  if (!isPlainObject(b)) return null;
  const out = { ...DEFAULT_TRIGGER_BUDGET };
  for (const [k, v] of Object.entries(b)) {
    if (!(k in DEFAULT_TRIGGER_BUDGET) || !Number.isInteger(v) || v <= 0) return null;
    out[k] = v;
  }
  return out;
}

/**
 * Validates one bot directory. Returns `{ok:true, bot}` or `{ok:false, dir, errors}`; error codes are
 * stable strings and never include file contents.
 */
export function validateBotDir(dir, { localTimeZone = defaultLocalTimeZone(), homeDir = homedir(), nowMs = Date.now() } = {}) {
  const root = resolve(dir);
  const errors = [];
  const fail = () => ({ ok: false, dir: root, errors });
  const scan = (label, text) => {
    if (findCredentialSuspects(text)) errors.push(`credential_suspect:${label}`);
  };

  const botPath = join(root, "bot.json");
  if (!isFile(botPath)) {
    errors.push("missing_file:bot.json");
    return fail();
  }
  const raw = readFileSync(botPath, "utf8");
  scan("bot.json", raw);
  let bot;
  try {
    bot = JSON.parse(raw);
  } catch {
    bot = undefined;
  }
  if (!isPlainObject(bot)) {
    errors.push("invalid_json:bot.json");
    return fail();
  }

  if (bot.schemaVersion !== BOT_SCHEMA_VERSION) errors.push("unsupported_schema_version");
  for (const f of ["id", "name", "cwd", "sandbox"]) if (!nonEmptyString(bot[f])) errors.push(`missing_field:${f}`);
  let expectedSha = null;
  if (!isPlainObject(bot.source)) errors.push("missing_field:source");
  else if (!nonEmptyString(bot.source.personaSha256)) errors.push("missing_field:source.personaSha256");
  else if (!SHA256_RE.test(bot.source.personaSha256)) errors.push("invalid_field:source.personaSha256");
  else expectedSha = bot.source.personaSha256;

  if (nonEmptyString(bot.id)) {
    if (!SLUG_RE.test(bot.id)) errors.push("invalid_slug");
    else if (bot.id !== basename(root)) errors.push("id_dir_mismatch");
  }
  if (nonEmptyString(bot.sandbox) && !BOT_SANDBOXES.includes(bot.sandbox)) errors.push("invalid_sandbox");

  let writableRoots = [];
  if (bot.writableRoots !== undefined) {
    if (!isStringArray(bot.writableRoots)) errors.push("invalid_writableRoots");
    else writableRoots = bot.writableRoots;
  }
  if (writableRoots.length > 0 && bot.sandbox === "read-only") errors.push("writable_roots_require_workspace_write");
  // Relative paths would be resolved by the daemon against its own cwd (M-8).
  if (nonEmptyString(bot.cwd) && !isAbsolute(expandHome(bot.cwd.trim(), homeDir))) errors.push("invalid_cwd");
  if (writableRoots.some((p) => !isAbsolute(expandHome(p.trim(), homeDir))) && !errors.includes("invalid_writableRoots")) {
    errors.push("invalid_writableRoots");
  }

  // Network stays off unless the bot asks for it; only a workspace-write sandbox can carry the flag.
  let network = false;
  if (bot.network !== undefined) {
    if (typeof bot.network !== "boolean") errors.push("invalid_network");
    else network = bot.network;
  }
  if (network && bot.sandbox === "read-only") errors.push("network_requires_workspace_write");

  const personaDelivery = bot.personaDelivery ?? DEFAULT_PERSONA_DELIVERY;
  if (!PERSONA_DELIVERIES.includes(personaDelivery)) errors.push("invalid_personaDelivery");
  const effort = bot.effort ?? DEFAULT_EFFORT;
  if (!BOT_EFFORTS.includes(effort)) errors.push("invalid_effort");
  const requires = normalizeRequires(bot.requires);
  if (!requires) errors.push("invalid_requires");
  const budget = normalizeBudget(bot.budget);
  if (!budget) errors.push("invalid_budget");

  // Persona: persona.md must equal persona.original.md (sha-pinned) with adaptations.json applied in order.
  const readRel = (rel, required) => {
    const p = join(root, rel);
    if (!isFile(p)) {
      if (required) errors.push(`missing_file:${rel}`);
      return null;
    }
    return readFileSync(p);
  };
  const originalBuf = readRel("persona.original.md", true);
  const personaBuf = readRel("persona.md", true);
  const adaptBuf = readRel("adaptations.json", false);
  const original = originalBuf ? originalBuf.toString("utf8") : null;
  const persona = personaBuf ? personaBuf.toString("utf8") : null;
  if (original !== null) {
    scan("persona.original.md", original);
    if (expectedSha && createHash("sha256").update(originalBuf).digest("hex") !== expectedSha) {
      errors.push("persona_sha_mismatch");
    }
  }
  if (persona !== null) scan("persona.md", persona);
  let adaptations = [];
  if (adaptBuf) {
    const t = adaptBuf.toString("utf8");
    scan("adaptations.json", t);
    try {
      adaptations = JSON.parse(t);
    } catch {
      adaptations = null;
      errors.push("invalid_json:adaptations.json");
    }
    if (adaptations !== null && !Array.isArray(adaptations)) {
      adaptations = null;
      errors.push("invalid_adaptations");
    }
  }
  if (original !== null && persona !== null && adaptations !== null) {
    const applied = applyAdaptations(original, adaptations);
    if (applied.errors.length) errors.push(...applied.errors);
    else if (applied.text !== persona) errors.push("persona_adaptation_mismatch");
  }

  // Automations
  const automations = [];
  if (bot.automations !== undefined && !Array.isArray(bot.automations)) errors.push("invalid_automations");
  const localTz = canonicalTimeZone(localTimeZone);
  const seen = new Set();
  (Array.isArray(bot.automations) ? bot.automations : []).forEach((a, i) => {
    if (!isPlainObject(a)) {
      errors.push(`invalid_automation:${i}`);
      return;
    }
    if (!nonEmptyString(a.key) || !SLUG_RE.test(a.key)) {
      errors.push(`invalid_automation_key:${i}`);
      return;
    }
    const key = a.key;
    if (seen.has(key)) {
      errors.push(`duplicate_automation_key:${key}`);
      return;
    }
    seen.add(key);
    if (!nonEmptyString(a.name)) errors.push(`missing_field:automations.${key}.name`);
    if (!isValidCron(a.cron, nowMs)) errors.push(`invalid_cron:${key}`);
    // TriggerEngine evaluates cron in the gateway process timezone, so a different zone would fire at the wrong hour.
    if (!nonEmptyString(a.timezone)) errors.push(`missing_timezone:${key}`);
    else {
      const tz = canonicalTimeZone(a.timezone);
      if (!tz) errors.push(`invalid_timezone:${key}`);
      else if (tz !== localTz) errors.push(`timezone_mismatch:${key}`);
    }
    if (a.enabled !== undefined && typeof a.enabled !== "boolean") errors.push(`invalid_enabled:${key}`);
    const guards = normalizeGuards(a.guards);
    if (!guards.ok) errors.push(`invalid_guards:${key}`);
    const deliverable = normalizeDeliverable(a.deliverable);
    if (!deliverable.ok) errors.push(`invalid_deliverable:${key}`);

    let prompt = null;
    if (!nonEmptyString(a.promptFile)) errors.push(`prompt_missing:${key}`);
    else {
      const full = resolve(root, a.promptFile);
      const rel = relative(root, full);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) errors.push(`prompt_outside_bot:${key}`);
      else if (!isFile(full)) errors.push(`prompt_missing:${key}`);
      else {
        prompt = readFileSync(full, "utf8");
        scan(rel.split(sep).join("/"), prompt);
      }
    }
    automations.push({
      key,
      name: a.name,
      cron: a.cron,
      timezone: a.timezone,
      promptFile: a.promptFile,
      prompt,
      enabled: a.enabled === true,
      guards: guards.ok ? guards.value : null,
      deliverable: deliverable.ok ? deliverable.value : null,
    });
  });

  if (errors.length) return fail();
  return {
    ok: true,
    bot: {
      id: bot.id,
      name: bot.name,
      dir: root,
      source: { ...bot.source },
      cwd: expandHome(bot.cwd.trim(), homeDir),
      sandbox: bot.sandbox,
      writableRoots: writableRoots.map((p) => expandHome(p.trim(), homeDir)),
      network,
      personaDelivery,
      effort,
      requires,
      budget,
      persona,
      automations,
    },
  };
}

/** Loads every bot directory under `botsDir`. Broken bots are isolated into `errors`; dot entries and files are ignored. */
export function loadBots({ botsDir = resolveBotsDir(), ...opts } = {}) {
  if (!isDir(botsDir)) return { rootExists: false, bots: [], errors: [] };
  const names = readdirSync(botsDir)
    .filter((n) => !n.startsWith(".") && isDir(join(botsDir, n)))
    .sort();
  const bots = [];
  const errors = [];
  for (const name of names) {
    const dir = join(botsDir, name);
    const r = validateBotDir(dir, opts);
    if (r.ok) bots.push(r.bot);
    else errors.push({ id: name, dir, errors: r.errors });
  }
  return { rootExists: true, bots, errors };
}

