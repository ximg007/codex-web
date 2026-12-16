import { existsSync } from "node:fs";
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
