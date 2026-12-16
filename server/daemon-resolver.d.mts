import type { UpstreamRuntimeInfo } from "./types.d.mts";

export function findManagedCodexBinary(): string | null;
export function findManagedDaemonSocket(): string | null;
export function probeManagedDaemon(codexBin?: string): Promise<{
  status: string;
  socketPath: string | null;
  managedCodexPath: string | null;
  managedCodexVersion: string | null;
  cliVersion: string | null;
  appServerVersion: string | null;
} | null>;
export function probeCliVersion(codexBin?: string): Promise<string | null>;
export function describeFallbackReason(opts?: {
  forcedMode?: string;
  daemon?: { status?: string | null; socketPath?: string | null } | null;
  socketExists?: boolean;
}): string | null;
export function resolveUpstreamTarget(opts?: {
  codexBin?: string;
  forcedMode?: string;
  fallbackPort?: number;
}): Promise<UpstreamRuntimeInfo & { fallbackPort?: number }>;
