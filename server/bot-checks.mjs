import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DEFAULT_TIME_ZONE = "Asia/Shanghai";

function localDateParts(nowMs, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(new Date(nowMs));
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
  const year = get("year");
  return { year, date: `${year}-${get("month")}-${get("day")}`, weekday: get("weekday") };
}

/**
 * Classifies the local trading day of `nowMs` for a market calendar.
 * A weekday in a year the calendar does not cover is "unknown" so callers can fail closed.
 */
export function isMarketClosed(nowMs, calendar) {
  const timeZone = calendar?.timeZone || DEFAULT_TIME_ZONE;
  const { year, date, weekday } = localDateParts(nowMs, timeZone);
  if (weekday === "Sat" || weekday === "Sun") {
    return { status: "closed", reason: "weekend", date };
  }
  const covered = calendar?.years?.[year];
  if (!covered || !Array.isArray(covered.closures)) {
    return { status: "unknown", reason: "calendar_missing", date };
  }
  if (covered.closures.includes(date)) {
    return { status: "closed", reason: "holiday", date };
  }
  return { status: "open", reason: null, date };
}

/**
 * Pre-run guards for bot automations. Order: dependencies, trading day, lateness.
 * The trading day is judged by the scheduled time, so a late wake-up does not change the verdict.
 */
export function checkGuards({ guards = null, nowMs, scheduledFor = null, calendars = null, dependencies = null }) {
  if (dependencies && dependencies.ok === false) {
    return { ok: false, reason: "dependency_missing", detail: { missing: dependencies.missing ?? [] } };
  }
  if (!guards) return { ok: true };

  const hasSchedule = typeof scheduledFor === "number" && Number.isFinite(scheduledFor);
  if (guards.tradingDay) {
    const day = isMarketClosed(hasSchedule ? scheduledFor : nowMs, calendars?.[guards.tradingDay]);
    if (day.status === "closed") {
      return { ok: false, reason: "market_closed", detail: { market: guards.tradingDay, date: day.date, cause: day.reason } };
    }
    if (day.status === "unknown") {
      return { ok: false, reason: "calendar_missing", detail: { market: guards.tradingDay, date: day.date } };
    }
  }

  const maxLatenessMs = guards.maxLatenessMs;
  if (hasSchedule && typeof maxLatenessMs === "number" && Number.isFinite(maxLatenessMs)) {
    const latenessMs = nowMs - scheduledFor;
    if (latenessMs > maxLatenessMs) {
      return { ok: false, reason: "missed_window", detail: { latenessMs, maxLatenessMs } };
    }
  }
  return { ok: true };
}

function expandHome(p, homeDir) {
  if (p === "~") return homeDir;
  if (p.startsWith("~/")) return join(homeDir, p.slice(2));
  return p;
}

function toolCount(tools) {
  if (Array.isArray(tools)) return tools.length;
  if (tools && typeof tools === "object") return Object.keys(tools).length;
  return 0;
}

function defaultSkillsRoot(homeDir) {
  const codexHome = process.env.CODEX_HOME;
  return codexHome ? join(codexHome, "skills") : join(homeDir, ".codex", "skills");
}

/**
 * Checks paths, installed skills and MCP servers a bot requires.
 * An MCP server counts as available only when it is listed, exposes at least one tool and reports no toolsError
 * (runtimeStatus is null on app-server 0.177.x, so it cannot be used).
 */
export function checkDependencies({
  requires = null,
  exists = existsSync,
  homeDir = homedir(),
  skillsRoot = null,
  mcpServers = null,
}) {
  const missing = [];
  const root = skillsRoot || defaultSkillsRoot(homeDir);
  for (const p of requires?.paths ?? []) {
    const full = expandHome(p, homeDir);
    if (!exists(full)) missing.push(`path:${full}`);
  }
  for (const skill of requires?.skills ?? []) {
    if (!exists(join(root, skill, "SKILL.md"))) missing.push(`skill:${skill}`);
  }
  for (const name of requires?.mcp ?? []) {
    const server = Array.isArray(mcpServers) ? mcpServers.find((s) => s?.name === name) : null;
    if (!server || server.toolsError || toolCount(server.tools) === 0) missing.push(`mcp:${name}`);
  }
  return { ok: missing.length === 0, missing };
}

const MAX_SCAN_BYTES = 2_000_000;
// Some filesystems store mtime with 1-2 s resolution; a file written right after the run started must still count.
const MTIME_SLACK_MS = 2_000;
const REGEX_SYNTAX = "^$\\.+()[]{}|/";

function globToRegExp(glob) {
  let src = "";
  for (const ch of String(glob || "*")) {
    if (ch === "*") src += "[^/]*";
    else if (ch === "?") src += "[^/]";
    else if (REGEX_SYNTAX.includes(ch)) src += "\\" + ch;
    else src += ch;
  }
  return new RegExp(`^${src}$`);
}

function missingTexts(text, mustContain) {
  return (Array.isArray(mustContain) ? mustContain : []).filter((s) => !text.includes(s)).map((s) => `missing_text:${s}`);
}

const EXCERPT_CHARS = 500;
function excerptOf(text) {
  const chars = [...text.trim()];
  return chars.length > EXCERPT_CHARS ? chars.slice(0, EXCERPT_CHARS).join("") + "…" : chars.join("");
}

/**
 * Verifies what a bot run produced. `file` looks only at the top level of `dir`, picks the newest file
 * matching `glob` written since the run started, and requires every `mustContain` string in it.
 */
export function checkDeliverable({ deliverable = null, startedAtMs, lastAgentMessage = null, homeDir = homedir() }) {
  if (!deliverable) return { status: "skipped", reasons: ["no_contract"], file: null };
  if (deliverable.kind === "manual") return { status: "skipped", reasons: ["manual_review"], file: null };
  if (deliverable.kind === "message") {
    const text = typeof lastAgentMessage === "string" ? lastAgentMessage : "";
    if (!text.trim()) return { status: "fail", reasons: ["no_message"], file: null };
    if (typeof deliverable.quietWhen === "string" && deliverable.quietWhen.trim()) {
      // Only an exact marker is quiet; a marker mixed with other text still alerts, so a half-signal is never lost.
      if (text.trim() === deliverable.quietWhen.trim()) return { status: "pass", reasons: [], file: null, quiet: true };
      const reasons = missingTexts(text, deliverable.mustContain);
      return { status: reasons.length ? "fail" : "pass", reasons, file: null, quiet: false, excerpt: excerptOf(text) };
    }
    const reasons = missingTexts(text, deliverable.mustContain);
    return { status: reasons.length ? "fail" : "pass", reasons, file: null };
  }
  if (deliverable.kind !== "file" || typeof deliverable.dir !== "string" || !deliverable.dir.trim()) {
    return { status: "fail", reasons: ["invalid_contract"], file: null };
  }

  const dir = expandHome(deliverable.dir.trim(), homeDir);
  let names;
  try {
    if (!statSync(dir).isDirectory()) throw new Error("not a directory");
    names = readdirSync(dir);
  } catch {
    return { status: "fail", reasons: [`dir_missing:${dir}`], file: null };
  }

  const re = globToRegExp(deliverable.glob);
  let newest = null;
  for (const name of names) {
    if (!re.test(name)) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (!st.isFile() || st.mtimeMs < startedAtMs - MTIME_SLACK_MS) continue;
    if (!newest || st.mtimeMs > newest.mtimeMs) newest = { full, mtimeMs: st.mtimeMs };
  }
  if (!newest) return { status: "fail", reasons: ["no_new_file"], file: null };

  let text;
  try {
    text = readFileSync(newest.full).subarray(0, MAX_SCAN_BYTES).toString("utf8");
  } catch {
    return { status: "fail", reasons: ["file_unreadable"], file: newest.full };
  }
  const reasons = missingTexts(text, deliverable.mustContain);
  return { status: reasons.length ? "fail" : "pass", reasons, file: newest.full };
}
