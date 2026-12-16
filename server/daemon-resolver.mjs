import { execFile } from "node:child_process";
import { existsSync, accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function isExecutable(filePath) {
  if (!filePath || !existsSync(filePath)) return false;
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function getCodexHomeCandidates() {
  const candidates = [];
  if (process.env.CODEX_HOME) candidates.push(process.env.CODEX_HOME);
  candidates.push(join(homedir(), ".local", "share", "codex"));
  candidates.push(join(homedir(), ".codex"));
  return Array.from(new Set(candidates));
}

export function findManagedCodexBinary() {
  for (const home of getCodexHomeCandidates()) {
    const candidate = join(home, "packages", "app-server-daemon", "current", "bin", "codex");
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

export function findManagedDaemonSocket() {
  for (const home of getCodexHomeCandidates()) {
    const sock = join(home, "app-server-control", "app-server-control.sock");
    if (existsSync(sock)) return sock;
  }
  return null;
}

export async function probeManagedDaemon(codexBin = process.env.CODEX_BIN || "codex") {
  const probeBins = Array.from(
    new Set([codexBin, findManagedCodexBinary()].filter(Boolean)),
  );
  for (const bin of probeBins) {
    try {
      const { stdout } = await execFileAsync(bin, ["app-server", "daemon", "version"], {
        timeout: 4_000,
        encoding: "utf8",
      });
      const parsed = JSON.parse(stdout.trim());
      return {
        status: parsed.status || "unknown",
        socketPath: parsed.socketPath || findManagedDaemonSocket(),
        managedCodexPath: parsed.managedCodexPath || findManagedCodexBinary(),
        managedCodexVersion: parsed.managedCodexVersion || null,
        cliVersion: bin === codexBin ? parsed.cliVersion || null : null,
        appServerVersion: parsed.appServerVersion || parsed.managedCodexVersion || null,
      };
    } catch {
      // Try next candidate binary
    }
  }
  const fallbackSock = findManagedDaemonSocket();
  const fallbackBin = findManagedCodexBinary();
  if (fallbackSock || fallbackBin) {
    const ver = fallbackBin ? await probeCliVersion(fallbackBin) : null;
    return {
      status: fallbackSock ? "running" : "stopped",
      socketPath: fallbackSock,
      managedCodexPath: fallbackBin,
      managedCodexVersion: ver,
      cliVersion: null,
      appServerVersion: ver,
    };
  }
  return null;
}

export async function probeCliVersion(codexBin = process.env.CODEX_BIN || "codex") {
  try {
    const { stdout } = await execFileAsync(codexBin, ["--version"], {
      timeout: 3_000,
      encoding: "utf8",
    });
    const match = stdout.trim().match(/([0-9]+\.[0-9]+\.[0-9]+[^\s]*)/);
    return match ? match[1] : stdout.trim();
  } catch {
    return null;
  }
}

/** 说明为什么没有挂到托管守护进程；能挂上时返回 null。 */
export function describeFallbackReason({ forcedMode = "auto", daemon = null, socketExists = false } = {}) {
  if (forcedMode === "spawn") return "CODEX_GATEWAY_MODE=spawn";
  if (!daemon) return "managed daemon not found (daemon version probe failed, no managed binary or socket)";
  if (daemon.status !== "running") return `managed daemon status=${daemon.status || "unknown"}`;
  if (!daemon.socketPath) return "managed daemon socketPath missing";
  if (!socketExists) return `managed daemon socket not found: ${daemon.socketPath}`;
  return null;
}

/**
 * Resolves how codex-gateway connects to its upstream Codex execution kernel:
 * 1. Preferred: attach directly to the running managed `codex app-server daemon`
 *    over Unix Domain Socket WebSocket (`ws+unix://<socketPath>:/`).
 *    This eliminates the CLI 0.177.1 vs managed daemon 0.177.3 version split.
 * 2. Fallback: spawn an authenticated loopback app-server preferring managedCodexPath
 *    (when executable) over PATH `codex`.
 */
export async function resolveUpstreamTarget({
  codexBin = process.env.CODEX_BIN || "codex",
  forcedMode = process.env.CODEX_GATEWAY_MODE || "auto",
  fallbackPort = parseInt(process.env.APP_SERVER_PORT || "18099", 10),
} = {}) {
  const daemon = await probeManagedDaemon(codexBin);
  const cliVersion = daemon?.cliVersion ?? (await probeCliVersion(codexBin));

  if (
    forcedMode !== "spawn" &&
    daemon &&
    daemon.status === "running" &&
    daemon.socketPath &&
    existsSync(daemon.socketPath)
  ) {
    const appServerVersion = daemon.appServerVersion || daemon.managedCodexVersion || cliVersion;
    const binaryPath = isExecutable(daemon.managedCodexPath) ? daemon.managedCodexPath : codexBin;
    return {
      mode: "managed-daemon",
      endpoint: `ws+unix://${daemon.socketPath}:/`,
      binaryPath,
      cliVersion,
      appServerVersion,
      versionSkew: Boolean(cliVersion && appServerVersion && cliVersion !== appServerVersion),
      socketPath: daemon.socketPath,
      fallbackReason: null,
    };
  }

  const fallbackReason = describeFallbackReason({
    forcedMode,
    daemon,
    socketExists: Boolean(daemon?.socketPath && existsSync(daemon.socketPath)),
  });
  const preferredBin = isExecutable(daemon?.managedCodexPath) ? daemon.managedCodexPath : codexBin;
  const appServerVersion =
    preferredBin === daemon?.managedCodexPath
      ? daemon?.managedCodexVersion || cliVersion
      : cliVersion;

  return {
    mode: "spawned-fallback",
    endpoint: `ws://127.0.0.1:${fallbackPort}`,
    binaryPath: preferredBin,
    cliVersion,
    appServerVersion,
    versionSkew: Boolean(cliVersion && appServerVersion && cliVersion !== appServerVersion),
    socketPath: null,
    fallbackPort,
    fallbackReason,
  };
}
