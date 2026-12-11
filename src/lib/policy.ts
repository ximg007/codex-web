import type { AskForApproval, SandboxMode, SandboxPolicy } from "./types";

export type SimpleApprovalPolicy = "on-request" | "untrusted" | "never";

export const APPROVAL_OPTIONS: { value: SimpleApprovalPolicy; label: string; description: string }[] = [
  { value: "on-request", label: "On Request", description: "Ask before risky actions" },
  { value: "untrusted", label: "Untrusted", description: "Ask before any non-trusted tool" },
  { value: "never", label: "Auto (Never Ask)", description: "Run without approval prompts" },
];

export const SANDBOX_OPTIONS: { value: SandboxMode; label: string; description: string }[] = [
  { value: "workspace-write", label: "Workspace Write", description: "Write inside workspace only" },
  { value: "read-only", label: "Read Only", description: "Inspect files without modifying" },
  { value: "danger-full-access", label: "Full Access", description: "Unrestricted filesystem & network" },
];

export function sandboxPolicyToMode(policy: SandboxPolicy | null | undefined): SandboxMode {
  if (!policy) return "workspace-write";
  switch (policy.type) {
    case "readOnly":
      return "read-only";
    case "dangerFullAccess":
      return "danger-full-access";
    case "workspaceWrite":
    case "externalSandbox":
    default:
      return "workspace-write";
  }
}

export function sandboxModeToPolicy(mode: SandboxMode, cwd?: string | null): SandboxPolicy {
  switch (mode) {
    case "read-only":
      return { type: "readOnly", networkAccess: false };
    case "danger-full-access":
      return { type: "dangerFullAccess" };
    case "workspace-write":
    default:
      return {
        type: "workspaceWrite",
        writableRoots: cwd ? [cwd] : [],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      };
  }
}

export function normalizeApprovalPolicy(policy: AskForApproval | null | undefined): SimpleApprovalPolicy {
  if (policy === "untrusted" || policy === "never" || policy === "on-request") {
    return policy;
  }
  return "on-request";
}

export function formatApprovalLabel(policy: AskForApproval | null | undefined): string {
  if (!policy) return "On Request";
  if (typeof policy === "string") {
    return APPROVAL_OPTIONS.find((item) => item.value === policy)?.label ?? policy;
  }
  return "Granular";
}

export function formatSandboxLabel(mode: SandboxMode): string {
  return SANDBOX_OPTIONS.find((item) => item.value === mode)?.label ?? mode;
}
