// @vitest-environment node
import { describe, it, expect } from "vitest";
import { buildSessionRules } from "../../server/bot-runtime.mjs";
import { SESSION_RULES_HEADER, stripSessionRules } from "./session-rules";

// Fictional persona only.
const RULES = buildSessionRules("虚构人设：只回答旅行问题。");

describe("stripSessionRules", () => {
  it("matches the header the server actually writes", () => {
    expect(RULES.startsWith(SESSION_RULES_HEADER)).toBe(true);
  });

  it("drops the rules block and keeps the user's text, whatever joins the items", () => {
    for (const sep of ["\n", " ", "", "\n\n"]) expect(stripSessionRules(`${RULES}${sep}帮我规划杭州两日游`)).toBe("帮我规划杭州两日游");
  });

  it("turns a rules-only or truncated preview into an empty string, so callers fall back to a default title", () => {
    expect(stripSessionRules(RULES)).toBe("");
    expect(stripSessionRules(RULES.slice(0, 40))).toBe("");
    expect(stripSessionRules(RULES.slice(0, 40)).includes("虚构人设")).toBe(false);
  });

  it("leaves other previews alone", () => {
    expect(stripSessionRules("Hello world")).toBe("Hello world");
    expect(stripSessionRules("说说【会话规则】是什么")).toBe("说说【会话规则】是什么");
    expect(stripSessionRules(null)).toBe("");
    expect(stripSessionRules(undefined)).toBe("");
  });
});
