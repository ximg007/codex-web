// @vitest-environment node
import { describe, expect, it } from "vitest";
import { GatewayStore } from "../../server/store.mjs";
import { PolicyEngine } from "../../server/policy-engine.mjs";

function declinedPush(store: GatewayStore, runId: string) {
  store.recordPendingApproval({
    rawRequestId: "req-push",
    threadId: "thread-1",
    runId,
    method: "item/commandExecution/requestApproval",
    params: { command: "git push --force" },
  });
  store.resolveApprovalAtomic("req-push", { result: { decision: "decline" } }, "client");
}

describe("declined call repeat", () => {
  it("denies the same command again in the same run and still asks for a different one", () => {
    const store = new GatewayStore(":memory:");
    try {
      const run = store.createRun({ threadId: "thread-1", status: "running" });
      declinedPush(store, run.runId);
      const engine = new PolicyEngine({ store });

      const repeated = engine.evaluate({
        method: "item/commandExecution/requestApproval",
        params: { command: "git push --force" },
        run: { runId: run.runId },
      });
      expect(repeated.action).toBe("deny");
      expect(repeated.ruleId).toBe("repeat:declined-same-call");

      const other = engine.evaluate({
        method: "item/commandExecution/requestApproval",
        params: { command: "git status" },
        run: { runId: run.runId },
      });
      expect(other.action).toBe("ask");
    } finally {
      store.close();
    }
  });

  it("lets an explicit allow rule win over a previous decline", () => {
    const store = new GatewayStore(":memory:");
    try {
      const run = store.createRun({ threadId: "thread-1", status: "running" });
      declinedPush(store, run.runId);
      store.upsertPolicyRule({
        ruleId: "allow-push",
        name: "Allow force push",
        scope: "all",
        method: "item/commandExecution/requestApproval",
        commandRegex: "git push --force",
        action: "allow",
      });
      const engine = new PolicyEngine({ store });
      const result = engine.evaluate({
        method: "item/commandExecution/requestApproval",
        params: { command: "git push --force" },
        run: { runId: run.runId },
      });
      expect(result.action).toBe("allow");
      expect(result.ruleId).toBe("allow-push");
    } finally {
      store.close();
    }
  });
});
