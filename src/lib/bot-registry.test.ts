// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateBotDir,
  loadBots,
  applyAdaptations,
  findCredentialSuspects,
  resolveBotsDir,
} from "../../server/bot-registry.mjs";

// Fictional fixture only; real personas live outside the repo.
const FIXTURE = fileURLToPath(new URL("../../server/fixtures/bots/demo-bot", import.meta.url));
const TZ = "Asia/Shanghai";
type BotJson = any;

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bot-registry-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function makeBot(opts: { dirName?: string; patch?: (b: BotJson) => void; files?: Record<string, string> } = {}) {
  const dir = join(root, opts.dirName ?? "demo-bot");
  cpSync(FIXTURE, dir, { recursive: true });
  const botPath = join(dir, "bot.json");
  const bot = JSON.parse(readFileSync(botPath, "utf8"));
  opts.patch?.(bot);
  writeFileSync(botPath, JSON.stringify(bot, null, 2));
  for (const [rel, body] of Object.entries(opts.files ?? {})) writeFileSync(join(dir, rel), body);
  return dir;
}
const validate = (dir: string, extra: Record<string, unknown> = {}) => validateBotDir(dir, { localTimeZone: TZ, ...extra });
const errorsOf = (r: ReturnType<typeof validateBotDir>) => (r.ok ? [] : r.errors);

describe("validateBotDir: valid fixture", () => {
  it("loads the demo bot with persona, defaults and prompts resolved", () => {
    const dir = makeBot();
    const r = validate(dir);
    expect(errorsOf(r)).toEqual([]);
    if (!r.ok) return;
    expect(r.bot.id).toBe("demo-bot");
    expect(r.bot.dir).toBe(dir);
    expect(r.bot.persona).toBe(readFileSync(join(FIXTURE, "persona.md"), "utf8"));
    expect(r.bot.personaDelivery).toBe("developer+firstTurn");
    expect(r.bot.effort).toBe("highest");
    expect(r.bot.sandbox).toBe("workspace-write");
    expect(r.bot.automations).toHaveLength(1);
    const a = r.bot.automations[0];
    expect(a.key).toBe("daily");
    expect(a.enabled).toBe(false);
    expect(a.prompt).toContain("as_of");
    expect(a.guards).toEqual({ tradingDay: "cn-a", maxLatenessMs: 7_200_000 });
  });

  it("accepts an explicit personaDelivery=developer and enabled=true", () => {
    const dir = makeBot({
      patch: (b) => {
        b.personaDelivery = "developer";
        b.automations[0].enabled = true;
      },
    });
    const r = validate(dir);
    expect(errorsOf(r)).toEqual([]);
    if (r.ok) {
      expect(r.bot.personaDelivery).toBe("developer");
      expect(r.bot.automations[0].enabled).toBe(true);
    }
  });
});

describe("validateBotDir: structural errors", () => {
  it("reports invalid JSON without throwing", () => {
    const dir = makeBot({ files: { "bot.json": "{ not json" } });
    expect(errorsOf(validate(dir))).toEqual(["invalid_json:bot.json"]);
  });

  it("reports a missing bot.json", () => {
    const dir = join(root, "empty-bot");
    mkdirSync(dir);
    expect(errorsOf(validate(dir))).toEqual(["missing_file:bot.json"]);
  });

  it("rejects an unsupported schemaVersion", () => {
    const dir = makeBot({ patch: (b) => (b.schemaVersion = 2) });
    expect(errorsOf(validate(dir))).toContain("unsupported_schema_version");
  });

  it.each(["name", "cwd", "sandbox", "source"])("reports missing field %s", (field) => {
    const dir = makeBot({ patch: (b) => delete b[field] });
    expect(errorsOf(validate(dir))).toContain(`missing_field:${field}`);
  });

  it("reports missing source.personaSha256", () => {
    const dir = makeBot({ patch: (b) => delete b.source.personaSha256 });
    expect(errorsOf(validate(dir))).toContain("missing_field:source.personaSha256");
  });

  it("rejects an id that is not a lowercase slug", () => {
    const dir = makeBot({ dirName: "Demo_Bot", patch: (b) => (b.id = "Demo_Bot") });
    expect(errorsOf(validate(dir))).toContain("invalid_slug");
  });

  it("rejects an id that differs from its directory name", () => {
    const dir = makeBot({ patch: (b) => (b.id = "other-bot") });
    expect(errorsOf(validate(dir))).toContain("id_dir_mismatch");
  });

  it.each(["danger-full-access", "full"])("rejects sandbox %s (bots never run with full access)", (sandbox) => {
    const dir = makeBot({ patch: (b) => (b.sandbox = sandbox) });
    expect(errorsOf(validate(dir))).toContain("invalid_sandbox");
  });

  it("rejects writableRoots on a read-only bot", () => {
    const dir = makeBot({ patch: (b) => (b.sandbox = "read-only") });
    expect(errorsOf(validate(dir))).toContain("writable_roots_require_workspace_write");
  });

  it("defaults network to false and accepts network=true on a workspace-write bot", () => {
    const off = validate(makeBot({ dirName: "demo-bot" }));
    expect(off.ok && off.bot.network).toBe(false);
    rmSync(join(root, "demo-bot"), { recursive: true, force: true });
    const on = validate(makeBot({ patch: (b) => (b.network = true) }));
    expect(on.ok && on.bot.network).toBe(true);
  });

  it("rejects a non-boolean network and network on a read-only bot", () => {
    expect(errorsOf(validate(makeBot({ patch: (b) => (b.network = "yes") })))).toContain("invalid_network");
    rmSync(join(root, "demo-bot"), { recursive: true, force: true });
    const dir = makeBot({
      patch: (b) => {
        b.sandbox = "read-only";
        delete b.writableRoots;
        b.network = true;
      },
    });
    expect(errorsOf(validate(dir))).toContain("network_requires_workspace_write");
  });

  it("rejects an unknown personaDelivery and effort", () => {
    const dir = makeBot({
      patch: (b) => {
        b.personaDelivery = "system";
        b.effort = "turbo";
      },
    });
    const errs = errorsOf(validate(dir));
    expect(errs).toContain("invalid_personaDelivery");
    expect(errs).toContain("invalid_effort");
  });
});

describe("validateBotDir: verbatim persona proof", () => {
  it("rejects when persona.original.md no longer matches source.personaSha256", () => {
    const dir = makeBot();
    appendFileSync(join(dir, "persona.original.md"), "x");
    expect(errorsOf(validate(dir))).toContain("persona_sha_mismatch");
  });

  it("rejects an unregistered edit to persona.md", () => {
    const dir = makeBot();
    appendFileSync(join(dir, "persona.md"), "\n额外的一句。\n");
    expect(errorsOf(validate(dir))).toContain("persona_adaptation_mismatch");
  });

  it("rejects an adaptation whose `from` text is absent", () => {
    const dir = makeBot({ files: { "adaptations.json": JSON.stringify([{ from: "不存在的句子", to: "x", reason: "r" }]) } });
    expect(errorsOf(validate(dir))).toContain("adaptation_not_found:0");
  });

  it("rejects an adaptation whose `from` text is ambiguous", () => {
    const dir = makeBot({ files: { "adaptations.json": JSON.stringify([{ from: "示例 bot", to: "x", reason: "r" }]) } });
    expect(errorsOf(validate(dir))).toContain("adaptation_ambiguous:0");
  });

  it("rejects an adaptation without a reason", () => {
    const dir = makeBot({ files: { "adaptations.json": JSON.stringify([{ from: "输出报告时写明 as_of。", to: "y" }]) } });
    expect(errorsOf(validate(dir))).toContain("adaptation_invalid:0");
  });
});

describe("validateBotDir: credentials", () => {
  // Built at runtime so the repository itself never contains a key-shaped literal.
  const fakeKey = ["AK", "IA"].join("") + "ABCDEFGHIJKLMNOP";

  it("rejects a prompt containing a credential-shaped string and never echoes it", () => {
    const dir = makeBot({ files: { "automations/daily.md": `用这个 key: ${fakeKey}\n` } });
    const r = validate(dir);
    expect(errorsOf(r)).toContain("credential_suspect:automations/daily.md");
    expect(JSON.stringify(r)).not.toContain(fakeKey);
  });

  it("scans bot.json too", () => {
    const dir = makeBot({ patch: (b) => (b.note = fakeKey) });
    expect(errorsOf(validate(dir))).toContain("credential_suspect:bot.json");
  });
});

describe("validateBotDir: automations", () => {
  it("rejects an invalid cron expression", () => {
    const dir = makeBot({ patch: (b) => (b.automations[0].cron = "61 * * * *") });
    expect(errorsOf(validate(dir))).toContain("invalid_cron:daily");
  });

  it("fails closed when the automation timezone differs from the gateway process timezone", () => {
    const dir = makeBot();
    expect(errorsOf(validate(dir, { localTimeZone: "UTC" }))).toContain("timezone_mismatch:daily");
  });

  it("rejects duplicate automation keys", () => {
    const dir = makeBot({ patch: (b) => b.automations.push({ ...b.automations[0] }) });
    expect(errorsOf(validate(dir))).toContain("duplicate_automation_key:daily");
  });

  it("rejects an invalid automation key", () => {
    const dir = makeBot({ patch: (b) => (b.automations[0].key = "Daily Run") });
    expect(errorsOf(validate(dir))).toContain("invalid_automation_key:0");
  });

  it("rejects a missing prompt file", () => {
    const dir = makeBot({ patch: (b) => (b.automations[0].promptFile = "automations/nope.md") });
    expect(errorsOf(validate(dir))).toContain("prompt_missing:daily");
  });

  it("rejects a prompt file outside the bot directory", () => {
    const dir = makeBot({ patch: (b) => (b.automations[0].promptFile = "../outside.md") });
    writeFileSync(join(root, "outside.md"), "hi");
    expect(errorsOf(validate(dir))).toContain("prompt_outside_bot:daily");
  });

  it("rejects an invalid deliverable contract", () => {
    const dir = makeBot({ patch: (b) => (b.automations[0].deliverable = { kind: "file" }) });
    expect(errorsOf(validate(dir))).toContain("invalid_deliverable:daily");
  });
});

describe("loadBots", () => {
  it("loads valid bots, isolates broken ones and ignores dot entries and files", () => {
    makeBot();
    const broken = join(root, "broken");
    mkdirSync(broken);
    writeFileSync(join(broken, "bot.json"), "{");
    mkdirSync(join(root, ".hidden"));
    writeFileSync(join(root, ".sensitive-terms"), "term\n");
    writeFileSync(join(root, "README.txt"), "x");
    const res = loadBots({ botsDir: root, localTimeZone: TZ });
    expect(res.rootExists).toBe(true);
    expect(res.bots.map((b) => b.id)).toEqual(["demo-bot"]);
    expect(res.errors).toEqual([{ id: "broken", dir: broken, errors: ["invalid_json:bot.json"] }]);
  });

  it("returns an empty result when the bots directory does not exist", () => {
    expect(loadBots({ botsDir: join(root, "missing"), localTimeZone: TZ })).toEqual({ rootExists: false, bots: [], errors: [] });
  });
});

describe("helpers", () => {
  it("resolveBotsDir honours CODEX_WEB_BOTS_DIR and defaults under ~/.local/share", () => {
    expect(resolveBotsDir({ CODEX_WEB_BOTS_DIR: "/tmp/x" })).toBe("/tmp/x");
    expect(resolveBotsDir({})).toBe(join(homedir(), ".local/share/codex-web/bots"));
  });

  it("applyAdaptations applies entries in order and reports problems by index", () => {
    expect(applyAdaptations("a b c", [{ from: "a", to: "x", reason: "r" }, { from: "x b", to: "y", reason: "r" }])).toEqual({ text: "y c", errors: [] });
    expect(applyAdaptations("a a", [{ from: "a", to: "x", reason: "r" }]).errors).toEqual(["adaptation_ambiguous:0"]);
  });

  it("findCredentialSuspects flags key shapes but not ordinary prose", () => {
    expect(findCredentialSuspects("输出报告时写明 as_of，模型后端 gpt。")).toBe(false);
    expect(findCredentialSuspects("-----BEGIN RSA PRIVATE KEY-----")).toBe(true);
    expect(findCredentialSuspects(["api", "_key"].join("") + " = abcdefghijklmnop")).toBe(true);
  });
});

describe("validateBotDir: paths must be absolute (M-8)", () => {
  it("rejects a relative cwd", () => {
    expect(errorsOf(validate(makeBot({ patch: (b) => (b.cwd = "relative/work") })))).toContain("invalid_cwd");
  });
  it("rejects a relative writable root", () => {
    expect(errorsOf(validate(makeBot({ patch: (b) => (b.writableRoots = ["reports"]) })))).toContain("invalid_writableRoots");
  });
  it("accepts ~ paths", () => {
    const errs = errorsOf(
      validate(
        makeBot({
          patch: (b) => {
            b.cwd = "~/work";
            b.writableRoots = ["~/work/reports"];
          },
        }),
      ),
    );
    expect(errs).not.toContain("invalid_cwd");
    expect(errs).not.toContain("invalid_writableRoots");
  });
});
