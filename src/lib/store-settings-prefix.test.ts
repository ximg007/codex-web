// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayStore } from "../../server/store.mjs";

const tempDirs: string[] = [];
function createTempStore() {
  const dir = mkdtempSync(join(tmpdir(), "codex-gw-prefix-test-"));
  tempDirs.push(dir);
  return new GatewayStore(join(dir, "gateway.db"));
}
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("GatewayStore.listSettingsByPrefix", () => {
  it("returns only keys under the prefix, parsed, ordered by key", () => {
    const store = createTempStore();
    store.setSetting("bots.thread.t-2", { botId: "b" }, 200);
    store.setSetting("bots.thread.t-1", { botId: "a" }, 100);
    store.setSetting("bots.other", { x: 1 });
    store.setSetting("default_budget", { maxTurns: 3 });
    expect(store.listSettingsByPrefix("bots.thread.")).toEqual([
      { key: "bots.thread.t-1", value: { botId: "a" }, updatedAt: 100 },
      { key: "bots.thread.t-2", value: { botId: "b" }, updatedAt: 200 },
    ]);
  });

  it("treats LIKE wildcards in the prefix literally", () => {
    const store = createTempStore();
    store.setSetting("a_b.1", 1);
    store.setSetting("aXb.2", 2);
    store.setSetting("c%d.3", 3);
    store.setSetting("cZZd.4", 4);
    store.setSetting("e\\f.5", 5);
    store.setSetting("eXf.6", 6);
    expect(store.listSettingsByPrefix("a_b.").map((r: { key: string }) => r.key)).toEqual(["a_b.1"]);
    expect(store.listSettingsByPrefix("c%d.").map((r: { key: string }) => r.key)).toEqual(["c%d.3"]);
    expect(store.listSettingsByPrefix("e\\f.").map((r: { key: string }) => r.key)).toEqual(["e\\f.5"]);
  });

  it("skips rows whose JSON cannot be parsed", () => {
    const store = createTempStore();
    store.setSetting("p.good", { ok: true }, 1);
    store.db.prepare("INSERT INTO gateway_settings (key, value_json, updated_at) VALUES (?, ?, ?)").run("p.bad", "{not json", 2);
    expect(store.listSettingsByPrefix("p.")).toEqual([{ key: "p.good", value: { ok: true }, updatedAt: 1 }]);
  });

  it("returns an empty list for an empty or non-string prefix", () => {
    const store = createTempStore();
    store.setSetting("k", 1);
    expect(store.listSettingsByPrefix("")).toEqual([]);
    expect(store.listSettingsByPrefix(null as unknown as string)).toEqual([]);
  });
});
