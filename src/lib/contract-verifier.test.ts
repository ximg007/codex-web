// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  REQUIRED_CLIENT_METHODS,
  REQUIRED_SERVER_NOTIFICATIONS,
  REQUIRED_SERVER_REQUESTS,
  OPTIONAL_CLIENT_METHODS,
  OPTIONAL_SERVER_REQUESTS,
  evaluateContract,
  buildCapabilityManifest,
} from "../../server/contract-spec.mjs";

function makeFullSummary() {
  return {
    clientMethods: [...REQUIRED_CLIENT_METHODS, ...OPTIONAL_CLIENT_METHODS],
    serverNotifications: [...REQUIRED_SERVER_NOTIFICATIONS],
    serverRequests: [...REQUIRED_SERVER_REQUESTS, ...OPTIONAL_SERVER_REQUESTS],
    approvalDecisionLiterals: ["accept", "acceptForSession", "decline", "cancel"],
    fileUpdateChangeProperties: ["path", "kind", "diff"],
  };
}

describe("contract-spec (Upgrade Survival Gate)", () => {
  it("passes when all required methods and schema invariants are present", () => {
    const result = evaluateContract({
      binaryPath: "/usr/local/bin/codex",
      version: "0.177.3",
      summary: makeFullSummary(),
    });
    expect(result.ok).toBe(true);
    expect(result.missingRequiredClientMethods).toEqual([]);
    expect(result.missingOptionalMethods).toEqual([]);
    expect(result.schemaInvariantFailures).toEqual([]);
  });

  it("passes with explicit degradation when optional methods are removed upstream", () => {
    const summary = makeFullSummary();
    summary.clientMethods = summary.clientMethods.filter((m) => m !== "turn/steer");
    const result = evaluateContract({ summary });
    expect(result.ok).toBe(true);
    expect(result.missingOptionalMethods).toContain("turn/steer");

    const manifest = buildCapabilityManifest({
      appServerVersion: "0.180.0",
      cliVersion: "0.180.0",
      summary,
    });
    expect(manifest.features.turnSteer).toBe(false);
    const steerRule = manifest.degradations.find((d) => d.feature === "turnSteer");
    expect(steerRule).toBeDefined();
    expect(steerRule!.available).toBe(false);
    expect(steerRule!.fallbackBehavior).toContain("queued_submissions");
  });

  it("fails cleanly when a required RPC method or approval decision schema drifts", () => {
    const summary = makeFullSummary();
    summary.clientMethods = summary.clientMethods.filter((m) => m !== "turn/start");
    summary.approvalDecisionLiterals = ["approve", "deny"];
    const result = evaluateContract({ summary });
    expect(result.ok).toBe(false);
    expect(result.missingRequiredClientMethods).toEqual(["turn/start"]);
    expect(result.schemaInvariantFailures.length).toBeGreaterThan(0);
  });
});
