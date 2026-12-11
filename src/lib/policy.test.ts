import { describe, it, expect } from "vitest";
import {
  formatApprovalLabel,
  formatSandboxLabel,
  normalizeApprovalPolicy,
  sandboxModeToPolicy,
  sandboxPolicyToMode,
} from "./policy";

describe("policy helpers", () => {
  it("converts sandbox modes to v2 SandboxPolicy payloads", () => {
    expect(sandboxModeToPolicy("read-only")).toEqual({
      type: "readOnly",
      networkAccess: false,
    });
    expect(sandboxModeToPolicy("danger-full-access")).toEqual({
      type: "dangerFullAccess",
    });
    expect(sandboxModeToPolicy("workspace-write", "/tmp/work")).toEqual({
      type: "workspaceWrite",
      writableRoots: ["/tmp/work"],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    });
  });

  it("maps SandboxPolicy back to SandboxMode", () => {
    expect(sandboxPolicyToMode({ type: "readOnly", networkAccess: false })).toBe("read-only");
    expect(sandboxPolicyToMode({ type: "dangerFullAccess" })).toBe("danger-full-access");
    expect(
      sandboxPolicyToMode({
        type: "workspaceWrite",
        writableRoots: [],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      }),
    ).toBe("workspace-write");
    expect(sandboxPolicyToMode(null)).toBe("workspace-write");
  });

  it("normalizes and formats approval and sandbox labels", () => {
    expect(normalizeApprovalPolicy("never")).toBe("never");
    expect(normalizeApprovalPolicy("untrusted")).toBe("untrusted");
    expect(normalizeApprovalPolicy(null)).toBe("on-request");
    expect(formatApprovalLabel("never")).toBe("Auto (Never Ask)");
    expect(formatSandboxLabel("read-only")).toBe("Read Only");
  });
});
