import { describe, expect, it } from "vitest";
import { ConfigIntentService, normalizePolicyMethod } from "./config-intent-service.mjs";

const base = { name: "规则", scope: "all", commandRegex: null, cwdPrefix: null, action: "deny", priority: 10 };

function serviceReturning(config) {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: JSON.stringify({ summary: "s", config }) } }] }),
  });
  return new ConfigIntentService({
    env: { CODEX_INTENT_API_URL: "http://127.0.0.1:3425/v1/chat/completions" },
    fetchImpl,
  });
}

describe("config intent policy method", () => {
  it.each([
    ["item/commandExecution/requestApproval", "item/commandExecution/requestApproval"],
    ["item/fileChange/requestApproval", "item/fileChange/requestApproval"],
    ["*", "*"],
    ["all", "*"],
    ["execCommandApproval", "execCommandApproval"],
    ["commandExecution", "item/commandExecution/requestApproval"],
    ["fileChange", "item/fileChange/requestApproval"],
    ["permissions", "item/permissions/requestApproval"],
  ])("normalizes %s", (raw, expected) => {
    expect(normalizePolicyMethod(raw)).toBe(expected);
  });

  it("rejects values it cannot map", () => {
    expect(normalizePolicyMethod("something-else")).toBeNull();
    expect(normalizePolicyMethod("")).toBeNull();
    expect(normalizePolicyMethod(null)).toBeNull();
  });

  it("stores a full method for LLM shorthand and defaults unknown values", async () => {
    const short = await serviceReturning({ ...base, method: "commandExecution" }).parseIntent({
      target: "policy",
      text: "禁止执行 rm -rf",
    });
    expect(short.source).toBe("llm");
    expect(short.config.method).toBe("item/commandExecution/requestApproval");

    const unknown = await serviceReturning({ ...base, method: "whatever" }).parseIntent({
      target: "policy",
      text: "禁止执行 rm -rf",
    });
    expect(unknown.config.method).toBe("item/commandExecution/requestApproval");
  });
});
