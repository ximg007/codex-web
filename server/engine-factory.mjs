import { CodexV2Adapter } from "./codex-v2-adapter.mjs";
import { AcpStdioAdapter } from "./acp-engine-adapter.mjs";

export const ENGINE_CONFIG_SETTING_KEY = "engine_config";

function createConfigError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function hasControlChars(value) {
  return /[\r\n\0]/.test(value);
}

function parseArgsList(rawArgs) {
  if (Array.isArray(rawArgs)) {
    const cleaned = rawArgs.map((item) => String(item ?? "").trim()).filter(Boolean);
    for (const arg of cleaned) {
      if (hasControlChars(arg)) {
        throw createConfigError("acpArgs must not contain control characters");
      }
    }
    return cleaned;
  }
  if (typeof rawArgs === "string") {
    if (hasControlChars(rawArgs)) {
      throw createConfigError("acpArgs must not contain control characters");
    }
    return rawArgs.trim() ? rawArgs.trim().split(/\s+/) : [];
  }
  return [];
}

export function normalizeEngineConfig(input = {}) {
  if (!input || typeof input !== "object") {
    throw createConfigError("Engine config payload must be an object");
  }
  const engineKind = typeof input.engineKind === "string" ? input.engineKind.trim() : "codex-v2";
  if (engineKind !== "codex-v2" && engineKind !== "acp-stdio") {
    throw createConfigError(`Unsupported engineKind: ${engineKind}`);
  }
  const acpCommand = typeof input.acpCommand === "string" ? input.acpCommand.trim() : "";
  if (hasControlChars(acpCommand)) {
    throw createConfigError("acpCommand must not contain control characters");
  }
  if (engineKind === "acp-stdio" && !acpCommand) {
    throw createConfigError("acpCommand is required when engineKind is acp-stdio");
  }
  const acpArgs = parseArgsList(input.acpArgs);
  const rawName = typeof input.acpEngineName === "string" ? input.acpEngineName.trim() : "";
  if (hasControlChars(rawName)) {
    throw createConfigError("acpEngineName must not contain control characters");
  }
  return {
    engineKind,
    acpCommand,
    acpArgs,
    acpEngineName: rawName || "acp-stdio",
  };
}

export function resolveEngineConfig({ store = null, env = process.env } = {}) {
  const saved = store && typeof store.getSetting === "function"
    ? store.getSetting(ENGINE_CONFIG_SETTING_KEY, null)
    : null;
  if (saved && typeof saved === "object" && (saved.engineKind === "codex-v2" || saved.engineKind === "acp-stdio")) {
    return {
      engineKind: saved.engineKind,
      acpCommand: typeof saved.acpCommand === "string" ? saved.acpCommand : "",
      acpArgs: Array.isArray(saved.acpArgs) ? saved.acpArgs.map(String) : [],
      acpEngineName:
        typeof saved.acpEngineName === "string" && saved.acpEngineName.trim()
          ? saved.acpEngineName.trim()
          : "acp-stdio",
      source: "store",
    };
  }

  const envKind = env?.CODEX_GATEWAY_ENGINE === "acp-stdio" ? "acp-stdio" : "codex-v2";
  const envCmd = typeof env?.ACP_ENGINE_CMD === "string" ? env.ACP_ENGINE_CMD.trim() : "";
  const envArgs = parseArgsList(env?.ACP_ENGINE_ARGS || "");
  const hasEnv = Boolean(env?.CODEX_GATEWAY_ENGINE || envCmd || envArgs.length > 0);
  return {
    engineKind: envKind,
    acpCommand: envCmd,
    acpArgs: envArgs,
    acpEngineName: "acp-stdio",
    source: hasEnv ? "env" : "default",
  };
}

export function createEngineAdapter({
  engineKind = process.env.CODEX_GATEWAY_ENGINE || "codex-v2",
  fallbackPort = 18099,
  acpCommand = process.env.ACP_ENGINE_CMD || "",
  acpArgs = process.env.ACP_ENGINE_ARGS || "",
  acpEngineName = "acp-stdio",
} = {}) {
  if (engineKind === "acp-stdio") {
    return new AcpStdioAdapter({
      command: acpCommand,
      args: parseArgsList(acpArgs),
      engineName: acpEngineName || "acp-stdio",
    });
  }
  return new CodexV2Adapter({ fallbackPort });
}
