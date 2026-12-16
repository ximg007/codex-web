// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayStore } from "../../server/store.mjs";
import { computeNextCronTime } from "../../server/trigger-engine.mjs";
import { syncBotTriggers, botTriggerId, parseBotTriggerId } from "../../server/bot-sync.mjs";
import type { LoadedBot, LoadedAutomation } from "../../server/bot-registry.mjs";

const NOW = Date.parse("2026-12-16T01:00:00Z");
let dir: string;
let store: InstanceType<typeof GatewayStore>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bot-sync-"));
  store = new GatewayStore(join(dir, "gateway.db"));
});
afterEach(() => {
  store.close?.();
  rmSync(dir, { recursive: true, force: true });
});

function auto(patch: Partial<LoadedAutomation> = {}): LoadedAutomation {
  return {
    key: "daily",
    name: "示例日报",
    cron: "35 15 * * 1-5",
    timezone: "Asia/Shanghai",
    promptFile: "automations/daily.md",
    prompt: "生成今天的示例日报。\n",
    enabled: false,
    guards: { tradingDay: "cn-a", maxLatenessMs: 7_200_000 },
    deliverable: { kind: "file", dir: "/tmp/demo/reports", glob: "*.md", mustContain: ["as_of"] },
    ...patch,
  };
}

function bot(patch: Partial<LoadedBot> = {}): LoadedBot {
  return {
    id: "demo-bot",
    name: "示例 bot",
    dir: "/tmp/bots/demo-bot",
    source: { personaSha256: "0".repeat(64) },
    cwd: "/tmp/demo",
    sandbox: "workspace-write",
    writableRoots: ["/tmp/demo/reports"],
    network: false,
    personaDelivery: "developer+firstTurn",
    effort: "highest",
    requires: { paths: [], skills: [], mcp: [] },
    budget: { maxWallClockMs: 1_800_000, maxTotalTokens: 600_000, maxTurns: 20 },
    persona: "# 示例\n",
    automations: [auto()],
    ...patch,
  };
}

const sync = (bots: LoadedBot[], errors: { id: string }[] = [], nowMs = NOW) =>
  syncBotTriggers({ store, bots, errors, nowMs });
const ID = "bot:demo-bot:daily";

describe("botTriggerId / parseBotTriggerId", () => {
  it("round-trips and rejects foreign ids", () => {
    expect(botTriggerId("demo-bot", "daily")).toBe(ID);
    expect(parseBotTriggerId(ID)).toEqual({ botId: "demo-bot", automationKey: "daily" });
    expect(parseBotTriggerId("3f1c-uuid")).toBeNull();
    expect(parseBotTriggerId("bot:only-one-part")).toBeNull();
  });
});

describe("syncBotTriggers", () => {
  it("creates a disabled cron trigger that mirrors the bot definition", () => {
    const res = sync([bot()]);
    expect(res).toEqual({ created: [ID], updated: [], unchanged: [], disabled: [], held: [] });
    const t = store.getTrigger(ID);
    expect(t).toMatchObject({
      triggerId: ID,
      name: "示例 bot · 示例日报",
      kind: "cron",
      spec: { cron: "35 15 * * 1-5", timezone: "Asia/Shanghai", botId: "demo-bot", automationKey: "daily" },
      threadStrategy: "new_thread",
      cwd: "/tmp/demo",
      promptTemplate: "生成今天的示例日报。\n",
      sandboxProfile: "workspace-write",
      budget: { maxWallClockMs: 1_800_000, maxTotalTokens: 600_000, maxTurns: 20 },
      enabled: false,
      lastRunAt: null,
      nextRunAt: null,
    });
  });

  it("creates an enabled trigger with nextRunAt when bot.json opts in", () => {
    sync([bot({ automations: [auto({ enabled: true })] })]);
    const t = store.getTrigger(ID);
    expect(t?.enabled).toBe(true);
    expect(t?.nextRunAt).toBe(computeNextCronTime("35 15 * * 1-5", NOW));
  });

  it("is idempotent: a second sync changes nothing, not even updatedAt", () => {
    sync([bot()]);
    const before = store.listTriggers();
    const res = sync([bot()]);
    expect(res).toEqual({ created: [], updated: [], unchanged: [ID], disabled: [], held: [] });
    expect(store.listTriggers()).toEqual(before);
  });

  it("keeps the user's enabled flag, lastRunAt and nextRunAt while refreshing the prompt", () => {
    sync([bot()]);
    store.updateTrigger(ID, { enabled: true, lastRunAt: NOW - 1000, nextRunAt: NOW + 5000 });
    // bot.json still says enabled:false; the UI choice wins for an existing trigger.
    const res = sync([bot({ automations: [auto({ prompt: "新的提示词\n" })] })]);
    expect(res.updated).toEqual([ID]);
    const t = store.getTrigger(ID);
    expect(t).toMatchObject({ enabled: true, lastRunAt: NOW - 1000, nextRunAt: NOW + 5000, promptTemplate: "新的提示词\n" });
  });

  it("recomputes nextRunAt when the cron changes on an enabled trigger", () => {
    sync([bot()]);
    store.updateTrigger(ID, { enabled: true, nextRunAt: NOW + 5000 });
    sync([bot({ automations: [auto({ cron: "0 9 * * *" })] })]);
    expect(store.getTrigger(ID)?.nextRunAt).toBe(computeNextCronTime("0 9 * * *", NOW));
  });

  it("leaves nextRunAt null when the cron changes on a disabled trigger", () => {
    sync([bot()]);
    sync([bot({ automations: [auto({ cron: "0 9 * * *" })] })]);
    expect(store.getTrigger(ID)).toMatchObject({ enabled: false, nextRunAt: null, spec: { cron: "0 9 * * *" } });
  });

  it("disables (never deletes) triggers whose automation or bot disappeared", () => {
    sync([bot({ automations: [auto(), auto({ key: "weekly", name: "周报", cron: "0 9 * * 1" })] })]);
    store.updateTrigger(ID, { enabled: true, nextRunAt: NOW + 5000, lastRunAt: NOW - 1 });
    store.updateTrigger("bot:demo-bot:weekly", { enabled: true, nextRunAt: NOW + 5000 });

    const res = sync([bot()]);
    expect(res.disabled).toEqual(["bot:demo-bot:weekly"]);
    expect(store.getTrigger("bot:demo-bot:weekly")).toMatchObject({ enabled: false, nextRunAt: null });
    expect(store.getTrigger(ID)?.enabled).toBe(true);

    const gone = sync([]);
    expect(gone.disabled).toEqual([ID]);
    expect(store.getTrigger(ID)).toMatchObject({ enabled: false, nextRunAt: null, lastRunAt: NOW - 1 });

    // Already disabled orphans are reported unchanged, not disabled again.
    expect(sync([]).unchanged.sort()).toEqual([ID, "bot:demo-bot:weekly"]);
  });

  it("holds triggers of a bot that failed validation instead of disabling them", () => {
    sync([bot()]);
    store.updateTrigger(ID, { enabled: true, nextRunAt: NOW + 5000 });
    const before = store.getTrigger(ID);
    const res = sync([], [{ id: "demo-bot" }]);
    expect(res).toEqual({ created: [], updated: [], unchanged: [], disabled: [], held: [ID] });
    expect(store.getTrigger(ID)).toEqual(before);
  });

  it("never touches non-bot triggers", () => {
    const other = store.createTrigger({
      name: "每日仓库健康巡检",
      kind: "cron",
      spec: { cron: "0 8 * * *" },
      promptTemplate: "检查仓库",
      enabled: true,
      nextRunAt: NOW + 1,
    });
    sync([bot()]);
    sync([]);
    expect(store.getTrigger(String(other.triggerId))).toEqual(other);
  });
});
