// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDeliverable } from "../../server/bot-checks.mjs";
import { validateBotDir } from "../../server/bot-registry.mjs";

// Fictional fixture only.
const FIXTURE = fileURLToPath(new URL("../../server/fixtures/bots/demo-bot", import.meta.url));
const DISCLAIMER = "研究辅助，不构成投资建议";
const Q = { kind: "message", mustContain: [DISCLAIMER], quietWhen: "NO_SIGNAL" } as const;
const check = (text: string | null, deliverable: Record<string, unknown> = Q) =>
  checkDeliverable({ deliverable: deliverable as never, startedAtMs: 0, lastAgentMessage: text });

describe("checkDeliverable: quietWhen", () => {
  it("is a quiet pass when the trimmed reply is exactly the marker", () => {
    expect(check("  NO_SIGNAL\n")).toEqual({ status: "pass", reasons: [], file: null, quiet: true });
  });

  it("is not quiet when the marker comes with other text, so a half-signal still alerts", () => {
    const r = check("NO_SIGNAL；不过新奥股份跌破止损");
    expect(r).toMatchObject({ status: "fail", quiet: false });
    expect(r.reasons).toContain(`missing_text:${DISCLAIMER}`);
  });

  it("passes a complete signal and carries the reply as an excerpt", () => {
    const text = `新奥股份 600803 收盘 18.95，回踩 20 日线，可补仓。${DISCLAIMER}`;
    expect(check(text)).toEqual({ status: "pass", reasons: [], file: null, quiet: false, excerpt: text });
  });

  it("truncates a long excerpt to 500 characters plus an ellipsis", () => {
    const r = check("甲".repeat(800) + DISCLAIMER) as { excerpt?: string };
    expect(r.excerpt).toBe("甲".repeat(500) + "…");
  });

  it("still fails an empty reply", () => {
    expect(check("")).toMatchObject({ status: "fail", reasons: ["no_message"] });
  });

  it("leaves message contracts without quietWhen unchanged", () => {
    expect(check("as_of ok", { kind: "message", mustContain: ["as_of"] })).toEqual({ status: "pass", reasons: [], file: null });
  });
});

describe("validateBotDir: quietWhen", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "bot-quiet-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const withDeliverable = (d: unknown) => {
    const dir = join(root, "demo-bot");
    rmSync(dir, { recursive: true, force: true });
    cpSync(FIXTURE, dir, { recursive: true });
    const p = join(dir, "bot.json");
    const b = JSON.parse(readFileSync(p, "utf8"));
    b.automations[0].deliverable = d;
    writeFileSync(p, JSON.stringify(b, null, 2));
    const r = validateBotDir(dir, { localTimeZone: "Asia/Shanghai" });
    return r.ok ? [] : r.errors;
  };

  it("accepts quietWhen on a message contract", () => {
    expect(withDeliverable(Q)).toEqual([]);
  });

  it.each([
    ["on a file contract", { kind: "file", dir: "~/x", quietWhen: "NO_SIGNAL" }],
    ["empty", { kind: "message", quietWhen: "  " }],
    ["not a string", { kind: "message", quietWhen: 1 }],
  ])("rejects quietWhen %s", (_l, d) => {
    expect(withDeliverable(d).some((e) => e.startsWith("invalid_deliverable"))).toBe(true);
  });
});
