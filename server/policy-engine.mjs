const DESTRUCTIVE_SHELL_PATTERNS = [
  /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\s+--force)\b/i,
  /\bgit\s+push\b[^\n]*(--force|-f\b|--force-with-lease)/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\b(mkfs|dd\s+if=|shutdown|reboot|halt)\b/i,
  /\bchmod\s+-R\s+777\b/i,
];

function extractCommandText(params) {
  if (!params || typeof params !== "object") return "";
  if (typeof params.command === "string") return params.command;
  if (Array.isArray(params.command)) return params.command.join(" ");
  if (typeof params.parsedCmd === "string") return params.parsedCmd;
  if (Array.isArray(params.commandActions)) {
    return params.commandActions
      .map((item) => (typeof item?.command === "string" ? item.command : ""))
      .filter(Boolean)
      .join(" && ");
  }
  return "";
}

function extractCwd(params) {
  if (!params || typeof params !== "object") return "";
  if (typeof params.cwd === "string") return params.cwd;
  if (typeof params.workingDirectory === "string") return params.workingDirectory;
  return "";
}

function callSignature(method, params) {
  const command = extractCommandText(params).trim();
  if (!command) return "";
  return `${method}
${command}`;
}

function isDeclinedResolution(approval) {
  const decision = approval?.resolution?.result?.decision ?? approval?.resolution?.decision;
  return decision === "decline" || decision === "cancel" || decision === "deny";
}

function matchesRegexSafe(pattern, text) {
  if (!pattern) return true;
  try {
    return new RegExp(pattern, "i").test(text);
  } catch {
    return false;
  }
}

/**
 * Deterministic PolicyEngine evaluated outside the LLM before any approval
 * request reaches a human or runs headlessly.
 */
export class PolicyEngine {
  constructor({ store }) {
    this.store = store;
  }

  evaluate({ method, params, run = null, trigger = null }) {
    const isHeadless = Boolean(run?.triggerId || trigger);
    const commandText = extractCommandText(params);
    const cwd = extractCwd(params) || trigger?.cwd || "";

    // 1. User-configured deterministic rules from SQLite (ordered by priority ASC)
    const rules = this.store.listPolicyRules({ enabledOnly: true });
    for (const rule of rules) {
      if (rule.scope === "headless" && !isHeadless) continue;
      if (rule.scope === "interactive" && isHeadless) continue;
      if (rule.method !== "*" && rule.method !== method) continue;
      if (rule.cwdPrefix && !cwd.startsWith(rule.cwdPrefix)) continue;
      if (rule.commandRegex && !matchesRegexSafe(rule.commandRegex, commandText)) continue;
      return {
        action: rule.action,
        ruleId: rule.ruleId,
        ruleName: rule.name,
        reason: `Matched user policy rule '${rule.name}' (${rule.action})`,
      };
    }

    // 2. Built-in ironclad safety rules for autonomous headless runs
    if (isHeadless) {
      if (
        (method === "item/commandExecution/requestApproval" || method === "execCommandApproval") &&
        DESTRUCTIVE_SHELL_PATTERNS.some((re) => re.test(commandText))
      ) {
        return {
          action: "deny",
          ruleId: "builtin:deny-destructive-shell-headless",
          ruleName: "Deny destructive shell in headless runs",
          reason: `Blocked destructive command in autonomous run: ${commandText.slice(0, 120)}`,
        };
      }

      const sandboxProfile = trigger?.sandboxProfile || "read-only";
      if (
        sandboxProfile === "read-only" &&
        (method === "item/fileChange/requestApproval" ||
          method === "applyPatchApproval" ||
          method === "item/permissions/requestApproval")
      ) {
        return {
          action: "deny",
          ruleId: "builtin:deny-write-in-readonly-trigger",
          ruleName: "Deny file/permission writes in read-only trigger",
          reason: `Blocked write/permission approval '${method}' under read-only trigger sandbox`,
        };
      }
    }

    const signature = callSignature(method, params);
    if (run?.runId && signature && typeof this.store.listApprovalsByRun === "function") {
      const repeated = this.store.listApprovalsByRun(run.runId).find((approval) => {
        return (
          approval?.status === "resolved" &&
          isDeclinedResolution(approval) &&
          callSignature(approval.method, approval.params) === signature
        );
      });
      if (repeated) {
        return {
          action: "deny",
          ruleId: "repeat:declined-same-call",
          ruleName: "Deny a call already declined in this run",
          reason: "The same command was already declined in this run",
        };
      }
    }

    return {
      action: "ask",
      ruleId: "default:ask",
      ruleName: "Default human review",
      reason: "No deterministic auto-allow/deny rule matched",
    };
  }

  buildAutoResponsePayload(method, action) {
    const decision = action === "allow" ? "accept" : "decline";
    if (
      method === "item/commandExecution/requestApproval" ||
      method === "item/fileChange/requestApproval" ||
      method === "execCommandApproval" ||
      method === "applyPatchApproval"
    ) {
      return { decision };
    }
    if (method === "item/permissions/requestApproval") {
      return action === "allow"
        ? { permissions: {}, scope: "turn" }
        : { permissions: {}, scope: "turn" };
    }
    return { decision };
  }
}
