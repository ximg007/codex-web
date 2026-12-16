// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { checkDeliverable } from "../../server/bot-checks.mjs";

let root: string;
const START = Date.parse("2026-12-17T07:35:00Z");

function put(rel: string, body: string, mtimeMs: number) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
  utimesSync(p, mtimeMs / 1000, mtimeMs / 1000);
  return p;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bot-deliv-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("checkDeliverable (file)", () => {
  const contract = () => ({ kind: "file" as const, dir: root, glob: "*.md", mustContain: ["as_of", "模型后端"] });

  it("passes on a new matching file that contains every required string", () => {
    const p = put("r.md", "as_of: 2026-12-17\n模型后端: x", START + 60_000);
    expect(checkDeliverable({ deliverable: contract(), startedAtMs: START })).toEqual({ status: "pass", reasons: [], file: p });
  });

  it("fails with dir_missing when the output directory does not exist", () => {
    const dir = join(root, "nope");
    expect(checkDeliverable({ deliverable: { ...contract(), dir }, startedAtMs: START })).toEqual({
      status: "fail",
      reasons: [`dir_missing:${dir}`],
      file: null,
    });
  });

  it("fails with no_new_file when nothing matches the glob", () => {
    put("r.json", "as_of 模型后端", START + 60_000);
    expect(checkDeliverable({ deliverable: contract(), startedAtMs: START })).toEqual({ status: "fail", reasons: ["no_new_file"], file: null });
  });

  it("treats files older than the run start as stale", () => {
    put("old.md", "as_of 模型后端", START - 10_000);
    expect(checkDeliverable({ deliverable: contract(), startedAtMs: START })).toEqual({ status: "fail", reasons: ["no_new_file"], file: null });
  });

  it("checks only the newest of several new files", () => {
    put("a.md", "as_of 模型后端", START + 1_000);
    const b = put("b.md", "as_of only", START + 2_000);
    expect(checkDeliverable({ deliverable: contract(), startedAtMs: START })).toEqual({
      status: "fail",
      reasons: ["missing_text:模型后端"],
      file: b,
    });
  });

  it("lists every missing required string", () => {
    const p = put("r.md", "nothing here", START + 60_000);
    expect(checkDeliverable({ deliverable: contract(), startedAtMs: START })).toEqual({
      status: "fail",
      reasons: ["missing_text:as_of", "missing_text:模型后端"],
      file: p,
    });
  });

  it("expands ~ against homeDir", () => {
    const p = put("out/r.md", "as_of 模型后端", START + 60_000);
    expect(checkDeliverable({ deliverable: { ...contract(), dir: "~/out" }, startedAtMs: START, homeDir: root })).toEqual({
      status: "pass",
      reasons: [],
      file: p,
    });
  });

  it("does not recurse into subdirectories", () => {
    put("sub/x.md", "as_of 模型后端", START + 60_000);
    expect(checkDeliverable({ deliverable: contract(), startedAtMs: START })).toEqual({ status: "fail", reasons: ["no_new_file"], file: null });
  });

  it("treats glob metacharacters other than * and ? literally", () => {
    put("report(1).md", "as_of 模型后端", START + 60_000);
    const p = put("report(1)+x.md", "as_of 模型后端", START + 61_000);
    expect(checkDeliverable({ deliverable: { ...contract(), glob: "report(1)+?.md" }, startedAtMs: START })).toEqual({
      status: "pass",
      reasons: [],
      file: p,
    });
  });
});

describe("checkDeliverable (message)", () => {
  const contract = { kind: "message" as const, mustContain: ["as_of"] };

  it("passes when the last agent message contains every required string", () => {
    expect(checkDeliverable({ deliverable: contract, startedAtMs: START, lastAgentMessage: "as_of 2026-12-17" })).toEqual({
      status: "pass",
      reasons: [],
      file: null,
    });
  });

  it("fails with missing_text when a required string is absent", () => {
    expect(checkDeliverable({ deliverable: contract, startedAtMs: START, lastAgentMessage: "done" })).toEqual({
      status: "fail",
      reasons: ["missing_text:as_of"],
      file: null,
    });
  });

  it("fails with no_message when there is no agent message", () => {
    expect(checkDeliverable({ deliverable: contract, startedAtMs: START, lastAgentMessage: "  " })).toEqual({
      status: "fail",
      reasons: ["no_message"],
      file: null,
    });
  });
});

describe("checkDeliverable (contract)", () => {
  it("skips when there is no contract", () => {
    expect(checkDeliverable({ deliverable: null, startedAtMs: START })).toEqual({ status: "skipped", reasons: ["no_contract"], file: null });
  });

  it("skips manual-review contracts", () => {
    expect(checkDeliverable({ deliverable: { kind: "manual" }, startedAtMs: START })).toEqual({
      status: "skipped",
      reasons: ["manual_review"],
      file: null,
    });
  });

  it("fails with invalid_contract for an unknown kind", () => {
    expect(checkDeliverable({ deliverable: { kind: "bogus" }, startedAtMs: START })).toEqual({
      status: "fail",
      reasons: ["invalid_contract"],
      file: null,
    });
  });

  it("fails with invalid_contract for a file contract without dir", () => {
    expect(checkDeliverable({ deliverable: { kind: "file" }, startedAtMs: START })).toEqual({
      status: "fail",
      reasons: ["invalid_contract"],
      file: null,
    });
  });
});
