import type { AskForApproval, SandboxMode, SandboxPolicy } from "./types";

export type SimpleApprovalPolicy = "on-request" | "untrusted" | "never";

export const APPROVAL_OPTIONS: { value: SimpleApprovalPolicy; label: string; description: string }[] = [
  { value: "on-request", label: "按需审批", description: "高风险操作前询问" },
  { value: "untrusted", label: "非信任审批", description: "调用非信任工具前询问" },
  { value: "never", label: "自动（免审批）", description: "直接运行，不弹出审批" },
];

export const SANDBOX_OPTIONS: { value: SandboxMode; label: string; description: string }[] = [
  { value: "workspace-write", label: "工作区可写", description: "仅允许写入工作区内文件" },
  { value: "read-only", label: "只读模式", description: "仅查看文件，不可修改" },
  { value: "danger-full-access", label: "完全权限", description: "无限制访问文件系统与网络" },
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
  if (!policy) return "按需审批";
  if (typeof policy === "string") {
    return APPROVAL_OPTIONS.find((item) => item.value === policy)?.label ?? policy;
  }
  return "精细策略";
}

export function formatSandboxLabel(mode: SandboxMode): string {
  return SANDBOX_OPTIONS.find((item) => item.value === mode)?.label ?? mode;
}
