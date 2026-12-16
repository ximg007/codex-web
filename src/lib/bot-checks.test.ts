// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  isMarketClosed,
  checkGuards,
  checkDependencies,
  type MarketCalendar,
} from "../../server/bot-checks.mjs";

// Fictional calendar for tests only. Real closure data lives in server/data/ and is sourced from SSE notices.
const CAL: MarketCalendar = {
  market: "cn-a",
  timeZone: "Asia/Shanghai",
  years: {
    "2026": {
      closures: ["2026-12-16"],
      source: { title: "test fixture", url: "https://example.invalid/fixture", recordedAt: "2026-12-16" },
    },
  },
};
const CALS = { "cn-a": CAL };
const at = (iso: string) => Date.parse(iso);

describe("isMarketClosed", () => {
  it("treats Saturday as closed (weekend)", () => {
    expect(isMarketClosed(at("2026-12-19T07:35:00Z"), CAL)).toEqual({ status: "closed", reason: "weekend", date: "2026-12-19" });
  });

  it("treats a listed closure on a weekday as closed (holiday)", () => {
    expect(isMarketClosed(at("2026-12-16T07:35:00Z"), CAL)).toEqual({ status: "closed", reason: "holiday", date: "2026-12-16" });
  });

  it("treats an unlisted weekday in a covered year as open", () => {
    expect(isMarketClosed(at("2026-12-17T07:35:00Z"), CAL)).toEqual({ status: "open", reason: null, date: "2026-12-17" });
  });

  it("returns unknown for a weekday in a year the calendar does not cover (fail-closed input)", () => {
    expect(isMarketClosed(at("2027-12-15T07:35:00Z"), CAL)).toEqual({ status: "unknown", reason: "calendar_missing", date: "2027-12-15" });
  });

  it("evaluates the date in the calendar time zone, not UTC", () => {
    // 2026-12-18 16:30Z is Saturday 00:30 in Asia/Shanghai
    expect(isMarketClosed(at("2026-12-18T16:30:00Z"), CAL)).toMatchObject({ status: "closed", reason: "weekend", date: "2026-12-19" });
  });
});

describe("checkGuards", () => {
  const now = at("2026-12-17T07:35:00Z"); // Thursday 15:35 CST

  it("passes when no guards are configured", () => {
    expect(checkGuards({ nowMs: now, calendars: CALS })).toEqual({ ok: true });
  });

  it("passes on an open trading day within the lateness window", () => {
    expect(
      checkGuards({ guards: { tradingDay: "cn-a", maxLatenessMs: 7_200_000 }, nowMs: now, scheduledFor: now - 60_000, calendars: CALS }),
    ).toEqual({ ok: true });
  });

  it("skips with market_closed on a holiday", () => {
    const t = at("2026-12-16T07:35:00Z");
    expect(checkGuards({ guards: { tradingDay: "cn-a" }, nowMs: t, scheduledFor: t, calendars: CALS })).toMatchObject({ ok: false, reason: "market_closed" });
  });

  it("judges the trading day by scheduledFor, not by wake-up time", () => {
    const scheduled = at("2026-12-18T07:35:00Z"); // Friday 15:35, open
    const wokeUp = at("2026-12-19T01:00:00Z"); // Saturday 09:00
    expect(checkGuards({ guards: { tradingDay: "cn-a" }, nowMs: wokeUp, scheduledFor: scheduled, calendars: CALS })).toEqual({ ok: true });
  });

  it("skips with calendar_missing when the year is not covered", () => {
    const t = at("2027-12-15T07:35:00Z");
    expect(checkGuards({ guards: { tradingDay: "cn-a" }, nowMs: t, calendars: CALS })).toMatchObject({ ok: false, reason: "calendar_missing" });
  });

  it("skips with calendar_missing when the market has no calendar at all", () => {
    expect(checkGuards({ guards: { tradingDay: "cn-a" }, nowMs: now, calendars: {} })).toMatchObject({ ok: false, reason: "calendar_missing" });
  });

  it("skips with missed_window when later than maxLatenessMs", () => {
    expect(
      checkGuards({ guards: { maxLatenessMs: 7_200_000 }, nowMs: now, scheduledFor: now - 7_200_001, calendars: CALS }),
    ).toMatchObject({ ok: false, reason: "missed_window" });
  });

  it("allows exactly maxLatenessMs of lateness", () => {
    expect(checkGuards({ guards: { maxLatenessMs: 7_200_000 }, nowMs: now, scheduledFor: now - 7_200_000, calendars: CALS })).toEqual({ ok: true });
  });

  it("ignores lateness for manual runs without scheduledFor", () => {
    expect(checkGuards({ guards: { maxLatenessMs: 1 }, nowMs: now, calendars: CALS })).toEqual({ ok: true });
  });

  it("reports dependency_missing before any other guard", () => {
    const t = at("2026-12-16T07:35:00Z"); // holiday too
    const out = checkGuards({
      guards: { tradingDay: "cn-a" },
      nowMs: t,
      calendars: CALS,
      dependencies: { ok: false, missing: ["mcp:mx-ds-mcp"] },
    });
    expect(out).toEqual({ ok: false, reason: "dependency_missing", detail: { missing: ["mcp:mx-ds-mcp"] } });
  });
});

describe("checkDependencies", () => {
  const home = "/home/tester";
  const existing = new Set(["/home/tester/proj", "/skills/grokbot-a/SKILL.md"]);
  const exists = (p: string) => existing.has(p);
  const mcpServers = [
    { name: "mx-ds-mcp", tools: { a: {}, b: {} } },
    { name: "empty-mcp", tools: {} },
    { name: "broken-mcp", tools: { a: {} }, toolsError: "boom" },
  ];

  it("passes when every path, skill and MCP server is available", () => {
    expect(
      checkDependencies({ requires: { paths: ["~/proj"], skills: ["grokbot-a"], mcp: ["mx-ds-mcp"] }, exists, homeDir: home, skillsRoot: "/skills", mcpServers }),
    ).toEqual({ ok: true, missing: [] });
  });

  it("lists every missing path, skill and unusable MCP server", () => {
    expect(
      checkDependencies({
        requires: { paths: ["~/nope"], skills: ["grokbot-b"], mcp: ["empty-mcp", "broken-mcp", "absent-mcp"] },
        exists,
        homeDir: home,
        skillsRoot: "/skills",
        mcpServers,
      }),
    ).toEqual({
      ok: false,
      missing: ["path:/home/tester/nope", "skill:grokbot-b", "mcp:empty-mcp", "mcp:broken-mcp", "mcp:absent-mcp"],
    });
  });

  it("marks MCP requirements as missing when the status list is unavailable", () => {
    expect(checkDependencies({ requires: { mcp: ["mx-ds-mcp"] }, exists, homeDir: home, skillsRoot: "/skills", mcpServers: null })).toEqual({
      ok: false,
      missing: ["mcp:mx-ds-mcp"],
    });
  });

  it("accepts tools given as an array", () => {
    expect(
      checkDependencies({ requires: { mcp: ["arr"] }, exists, homeDir: home, skillsRoot: "/skills", mcpServers: [{ name: "arr", tools: [{ name: "x" }] }] }),
    ).toEqual({ ok: true, missing: [] });
  });
});
