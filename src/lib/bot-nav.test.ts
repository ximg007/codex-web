// @vitest-environment node
import { describe, it, expect } from "vitest";
import { automationRoute, botNavItems, botStatus, isConfigSection, sortBotThreadRows } from "./bot-nav";
import type { BotIndexAutomation, BotIndexEntry, BotIndexResponse, BotLastResult, BotThreadEntry } from "./gateway-api";

const result = (status: BotLastResult["status"]): BotLastResult => ({ status, reason: null, at: 1, runId: null, threadId: null, quiet: false });
const auto = (over: Partial<BotIndexAutomation> = {}): BotIndexAutomation => ({
  key: "daily",
  name: "日报",
  triggerId: "bot:a:daily",
  enabled: false,
  nextRunAt: null,
  lastRunAt: null,
  lastResult: null,
  ...over,
});
const bot = (id: string, automations: BotIndexAutomation[] = [], name = id): BotIndexEntry => ({ id, name, automations });
const thread = (threadId: string, botId: string, createdAt: number | null = 1): BotThreadEntry => ({ threadId, botId, createdAt, blocked: false });

describe("botStatus priority", () => {
  const none = new Set<string>();
  it("invalid definition beats everything", () => {
    expect(botStatus({ bot: null, invalid: true, threads: [thread("t1", "a")], unread: new Set(["t1"]) })).toBe("invalid");
  });
  it("a failed last result beats unread and scheduled", () => {
    const b = bot("a", [auto({ enabled: true, lastResult: result("fail") })]);
    expect(botStatus({ bot: b, invalid: false, threads: [thread("t1", "a")], unread: new Set(["t1"]) })).toBe("failed");
  });
  it("unread beats scheduled; review, skipped and pass are not failures", () => {
    const b = bot("a", [auto({ enabled: true, lastResult: result("review") }), auto({ key: "w", lastResult: result("skipped") })]);
    expect(botStatus({ bot: b, invalid: false, threads: [thread("t1", "a")], unread: new Set(["t1"]) })).toBe("unread");
    expect(botStatus({ bot: b, invalid: false, threads: [thread("t1", "a")], unread: none })).toBe("scheduled");
  });
  it("only the bot's own threads count as unread", () => {
    const b = bot("a", [auto({ lastResult: result("pass") })]);
    expect(botStatus({ bot: b, invalid: false, threads: [thread("t2", "b")], unread: new Set(["t2"]) })).toBeNull();
  });
});

describe("botNavItems", () => {
  it("lists bots in index order, then broken definitions not already listed, with hrefs and counts", () => {
    const index: BotIndexResponse = {
      rootExists: true,
      bots: [bot("stock-picker", [auto({ enabled: true })], "智能bot"), bot("travel", [], "旅游达人")],
      errors: [{ id: "broken", errors: ["invalid_json:bot.json"] }, { id: "travel", errors: ["x"] }],
      threadCounts: { "stock-picker": 2, travel: 0 },
    };
    const items = botNavItems(index, [thread("t1", "travel")], new Set(["t1"]));
    expect(items).toEqual([
      { id: "stock-picker", name: "智能bot", href: "/automation/bots/stock-picker", status: "scheduled", threadCount: 2, invalid: false },
      { id: "travel", name: "旅游达人", href: "/automation/bots/travel", status: "unread", threadCount: 0, invalid: false },
      { id: "broken", name: "broken", href: "/automation/bots/broken", status: "invalid", threadCount: 0, invalid: true },
    ]);
  });
  it("encodes ids in hrefs and copes with a missing index", () => {
    expect(botNavItems({ rootExists: true, bots: [bot("a b")], errors: [], threadCounts: {} }, [], new Set())[0].href).toBe("/automation/bots/a%20b");
    expect(botNavItems(null, [], new Set())).toEqual([]);
  });
});

describe("sortBotThreadRows", () => {
  it("orders by updatedAt (seconds) then createdAt (ms), newest first, unknown last, ties by id", () => {
    const rows = [
      { threadId: "old", createdAt: 1_000, updatedAt: 5 },
      { threadId: "new", createdAt: 1_000, updatedAt: 9 },
      { threadId: "gone", createdAt: 7_000, updatedAt: null },
      { threadId: "x", createdAt: null, updatedAt: null },
      { threadId: "w", createdAt: null, updatedAt: null },
    ];
    expect(sortBotThreadRows(rows).map((r) => r.threadId)).toEqual(["new", "gone", "old", "w", "x"]);
    expect(rows[0].threadId).toBe("old");
  });
});

describe("automationRoute", () => {
  it("parses sections, bots and bot ids", () => {
    expect(automationRoute("/automation")).toEqual({ kind: "redirect" });
    expect(automationRoute("/automation/")).toEqual({ kind: "redirect" });
    expect(automationRoute("/automation/triggers")).toEqual({ kind: "config", tab: "triggers" });
    expect(automationRoute("/automation/channels")).toEqual({ kind: "config", tab: "channels" });
    expect(automationRoute("/automation/queue")).toEqual({ kind: "config", tab: "queue" });
    expect(automationRoute("/automation/bots")).toEqual({ kind: "bots" });
    expect(automationRoute("/automation/bots/")).toEqual({ kind: "bots" });
    expect(automationRoute("/automation/bots/a%20b")).toEqual({ kind: "bot", botId: "a b" });
    expect(automationRoute("/automation/nope")).toEqual({ kind: "redirect" });
    expect(automationRoute("/automation/bots/a/b")).toEqual({ kind: "redirect" });
    expect(automationRoute("/automation/bots/%E0%A4%A")).toEqual({ kind: "redirect" });
    expect(automationRoute("/chat")).toBeNull();
    expect(automationRoute("/automationx")).toBeNull();
  });
  it("isConfigSection covers the three config tabs only", () => {
    expect(["/automation/triggers", "/automation/channels", "/automation/queue"].every(isConfigSection)).toBe(true);
    expect(isConfigSection("/automation/bots")).toBe(false);
    expect(isConfigSection("/automation")).toBe(false);
  });
});
