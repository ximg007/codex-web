import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const REQUIRED_CLIENT_METHODS = [
  "initialize",
  "model/list",
  "config/read",
  "config/value/write",
  "config/batchWrite",
  "config/mcpServer/reload",
  "mcpServerStatus/list",
  "skills/list",
  "skills/config/write",
  "account/rateLimits/read",
  "thread/list",
  "thread/loaded/list",
  "thread/read",
  "thread/start",
  "thread/resume",
  "thread/fork",
  "thread/archive",
  "thread/unarchive",
  "thread/delete",
  "thread/name/set",
  "turn/start",
  "turn/interrupt",
];

export const OPTIONAL_CLIENT_METHODS = [
  "turn/steer",
  "thread/inject_items",
  "thread/revert",
  "thread/compact/start",
  "thread/shellCommand",
  "thread/goal/get",
  "thread/goal/set",
  "thread/goal/clear",
  "threadSection/list",
  "threadSection/create",
  "threadSection/update",
  "threadSection/delete",
  "thread/section/move",
  "thread/attachment/add",
  "thread/attachment/list",
  "thread/attachment/remove",
  "review/start",
  "fs/watch",
  "account/usage/read",
];

export const REQUIRED_SERVER_NOTIFICATIONS = [
  "turn/started",
  "turn/completed",
  "item/started",
  "item/completed",
  "item/agentMessage/delta",
  "item/commandExecution/outputDelta",
  "thread/started",
  "thread/status/changed",
  "thread/tokenUsage/updated",
  "serverRequest/resolved",
  "error",
];

export const REQUIRED_SERVER_REQUESTS = [
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/tool/requestUserInput",
];

export const OPTIONAL_SERVER_REQUESTS = [
  "item/permissions/requestApproval",
  "mcpServer/elicitation/request",
  "item/tool/call",
];

export const DEGRADATION_RULES = [
  {
    feature: "turnSteer",
    preferredMethod: "turn/steer",
    source: "client",
    fallbackBehavior: "Degrade to Gateway server-side queued_submissions dispatched on turn/completed",
  },
  {
    feature: "threadInjectItems",
    preferredMethod: "thread/inject_items",
    source: "client",
    fallbackBehavior: "Prepend structured context block to the next turn/start user input",
  },
  {
    feature: "threadRevert",
    preferredMethod: "thread/revert",
    source: "client",
    fallbackBehavior: "Disable turn revert action; preserve thread/fork alternative",
  },
  {
    feature: "permissionsApproval",
    preferredMethod: "item/permissions/requestApproval",
    source: "serverRequest",
    fallbackBehavior: "Render generic approval card for unrecognized ServerRequest payloads",
  },
  {
    feature: "mcpElicitation",
    preferredMethod: "mcpServer/elicitation/request",
    source: "serverRequest",
    fallbackBehavior: "Disable interactive MCP elicitation forms while keeping MCP tool calls active",
  },
  {
    feature: "dynamicTools",
    preferredMethod: "item/tool/call",
    source: "serverRequest",
    fallbackBehavior: "Expose control-plane tools exclusively via Gateway standard MCP Server",
  },
];

function extractMethodNamesFromUnionSchema(schema) {
  const variants = schema?.oneOf || schema?.anyOf || [];
  const methods = new Set();
  for (const variant of variants) {
    const methodProp = variant?.properties?.method;
    if (!methodProp) continue;
    if (Array.isArray(methodProp.enum)) {
      for (const name of methodProp.enum) methods.add(String(name));
    } else if (typeof methodProp.const === "string") {
      methods.add(methodProp.const);
    }
  }
  return Array.from(methods).sort();
}

function collectSchemaStringLiterals(node, out = new Set()) {
  if (!node || typeof node !== "object") return out;
  if (typeof node.const === "string") out.add(node.const);
  if (Array.isArray(node.enum)) {
    for (const item of node.enum) {
      if (typeof item === "string") out.add(item);
    }
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) collectSchemaStringLiterals(item, out);
    } else if (value && typeof value === "object") {
      collectSchemaStringLiterals(value, out);
    }
  }
  return out;
}

export function extractSchemaSummaryFromDir(schemaDir) {
  const readJson = (fileName) => {
    const fullPath = join(schemaDir, fileName);
    if (!existsSync(fullPath)) return null;
    return JSON.parse(readFileSync(fullPath, "utf8"));
  };

  const clientReq = readJson("ClientRequest.json");
  const serverNotif = readJson("ServerNotification.json");
  const serverReq = readJson("ServerRequest.json");
  const v2Bundle = readJson("codex_app_server_protocol.v2.schemas.json");

  const v2Defs = v2Bundle?.definitions || v2Bundle?.$defs || {};
  const approvalDecisionSchema =
    readJson(join("v2", "CommandExecutionApprovalDecision.json")) ||
    v2Defs.CommandExecutionApprovalDecision ||
    null;
  const fileUpdateChangeSchema =
    readJson(join("v2", "FileUpdateChange.json")) ||
    v2Defs.FileUpdateChange ||
    null;

  return {
    clientMethods: extractMethodNamesFromUnionSchema(clientReq),
    serverNotifications: extractMethodNamesFromUnionSchema(serverNotif),
    serverRequests: extractMethodNamesFromUnionSchema(serverReq),
    approvalDecisionLiterals: Array.from(collectSchemaStringLiterals(approvalDecisionSchema)),
    fileUpdateChangeProperties: Object.keys(fileUpdateChangeSchema?.properties || {}),
  };
}

export function extractSchemaSummaryFromBinary(binaryPath) {
  const tempDir = mkdtempSync(join(tmpdir(), "codex-contract-"));
  try {
    execFileSync(binaryPath, ["app-server", "generate-json-schema", "--out", tempDir], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
    });
    let version = null;
    try {
      version = execFileSync(binaryPath, ["--version"], {
        encoding: "utf8",
        timeout: 5_000,
      }).trim();
    } catch {
      version = null;
    }
    return {
      binaryPath,
      version,
      summary: extractSchemaSummaryFromDir(tempDir),
    };
  } finally {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best effort cleanup of ephemeral temp dir
    }
  }
}

export function evaluateContract({ binaryPath = "unknown", version = null, summary }) {
  const clientSet = new Set(summary.clientMethods || []);
  const notifSet = new Set(summary.serverNotifications || []);
  const serverReqSet = new Set(summary.serverRequests || []);

  const missingRequiredClientMethods = REQUIRED_CLIENT_METHODS.filter((m) => !clientSet.has(m));
  const missingRequiredNotifications = REQUIRED_SERVER_NOTIFICATIONS.filter((m) => !notifSet.has(m));
  const missingRequiredServerRequests = REQUIRED_SERVER_REQUESTS.filter((m) => !serverReqSet.has(m));

  const schemaInvariantFailures = [];
  const decisionLiterals = new Set(summary.approvalDecisionLiterals || []);
  if (decisionLiterals.size > 0) {
    if (!decisionLiterals.has("accept") || !decisionLiterals.has("decline")) {
      schemaInvariantFailures.push(
        "CommandExecutionApprovalDecision must include 'accept' and 'decline' (update server/codex-v2-adapter.mjs)",
      );
    }
  }
  const fileProps = new Set(summary.fileUpdateChangeProperties || []);
  if (fileProps.size > 0) {
    for (const requiredProp of ["path", "kind", "diff"]) {
      if (!fileProps.has(requiredProp)) {
        schemaInvariantFailures.push(
          `FileUpdateChange missing property '${requiredProp}' (update adapter/UI patch parser)`,
        );
      }
    }
  }

  const missingOptionalMethods = [
    ...OPTIONAL_CLIENT_METHODS.filter((m) => !clientSet.has(m)),
    ...OPTIONAL_SERVER_REQUESTS.filter((m) => !serverReqSet.has(m)),
  ];

  const ok =
    missingRequiredClientMethods.length === 0 &&
    missingRequiredNotifications.length === 0 &&
    missingRequiredServerRequests.length === 0 &&
    schemaInvariantFailures.length === 0;

  return {
    ok,
    binaryPath,
    version,
    missingRequiredClientMethods,
    missingRequiredNotifications,
    missingRequiredServerRequests,
    schemaInvariantFailures,
    missingOptionalMethods,
    counts: {
      clientMethods: clientSet.size,
      serverNotifications: notifSet.size,
      serverRequests: serverReqSet.size,
    },
  };
}

export function buildCapabilityManifest({
  engine = "codex-v2",
  appServerVersion = null,
  cliVersion = null,
  userAgent = null,
  summary = null,
} = {}) {
  const clientMethods = summary?.clientMethods || [];
  const serverNotifications = summary?.serverNotifications || [];
  const serverRequests = summary?.serverRequests || [];
  const clientSet = new Set(clientMethods);
  const serverReqSet = new Set(serverRequests);

  const hasClient = (method) => (clientMethods.length > 0 ? clientSet.has(method) : true);
  const hasServerReq = (method) => (serverRequests.length > 0 ? serverReqSet.has(method) : true);

  const features = {
    turnSteer: hasClient("turn/steer"),
    threadInjectItems: hasClient("thread/inject_items"),
    threadRevert: hasClient("thread/revert"),
    threadGoals: hasClient("thread/goal/set") && hasClient("thread/goal/get"),
    threadSections: hasClient("threadSection/list") && hasClient("threadSection/create"),
    threadAttachments: hasClient("thread/attachment/add") && hasClient("thread/attachment/list"),
    dynamicTools: hasServerReq("item/tool/call"),
    fsWatch: hasClient("fs/watch"),
    permissionsApproval: hasServerReq("item/permissions/requestApproval"),
    mcpElicitation: hasServerReq("mcpServer/elicitation/request"),
    reviewStart: hasClient("review/start"),
    accountUsage: hasClient("account/usage/read"),
  };

  const degradations = DEGRADATION_RULES.map((rule) => {
    const available =
      rule.source === "serverRequest"
        ? hasServerReq(rule.preferredMethod)
        : hasClient(rule.preferredMethod);
    return {
      feature: rule.feature,
      preferredMethod: rule.preferredMethod,
      available,
      fallbackBehavior: rule.fallbackBehavior,
    };
  });

  return {
    engine,
    appServerVersion,
    cliVersion,
    userAgent,
    probedAt: Date.now(),
    clientMethods,
    serverNotifications,
    serverRequests,
    features,
    degradations,
  };
}
