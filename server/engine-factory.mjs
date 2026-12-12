import { CodexV2Adapter } from "./codex-v2-adapter.mjs";
import { AcpStdioAdapter } from "./acp-engine-adapter.mjs";

export function createEngineAdapter({
  engineKind = process.env.CODEX_GATEWAY_ENGINE || "codex-v2",
  fallbackPort = 18099,
} = {}) {
  if (engineKind === "acp-stdio") {
    const rawArgs = process.env.ACP_ENGINE_ARGS || "";
    const args = rawArgs.trim() ? rawArgs.trim().split(/\s+/) : [];
    return new AcpStdioAdapter({
      command: process.env.ACP_ENGINE_CMD,
      args,
    });
  }
  return new CodexV2Adapter({ fallbackPort });
}
