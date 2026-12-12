#!/usr/bin/env node
/**
 * Upgrade Survival Contract Gate (`npm run verify:contract`).
 *
 * Extracts live JSON Schemas from both the managed Codex daemon binary (if present)
 * and the PATH `codex` CLI binary, then verifies all required and optional
 * AgentEnginePort contracts.
 */
import { existsSync } from "node:fs";
import { probeCliVersion, probeManagedDaemon } from "./daemon-resolver.mjs";
import {
  evaluateContract,
  extractSchemaSummaryFromBinary,
} from "./contract-spec.mjs";

const jsonOutput = process.argv.includes("--json");

async function main() {
  const cliBin = process.env.CODEX_BIN || "codex";
  const daemon = await probeManagedDaemon(cliBin);
  const cliAvailable = (await probeCliVersion(cliBin)) !== null;

  const targets = [];
  if (daemon?.managedCodexPath && existsSync(daemon.managedCodexPath)) {
    targets.push({ label: "managed-daemon", binaryPath: daemon.managedCodexPath });
  }
  if (cliAvailable && !targets.some((t) => t.binaryPath === cliBin)) {
    targets.push({ label: "cli", binaryPath: cliBin });
  }
  if (targets.length === 0) {
    throw new Error(
      `No Codex binary found (checked managed daemon under $CODEX_HOME and CLI '${cliBin}')`,
    );
  }

  const reports = [];
  let allOk = true;

  for (const target of targets) {
    const extracted = extractSchemaSummaryFromBinary(target.binaryPath);
    const result = evaluateContract(extracted);
    reports.push({ label: target.label, ...result });
    if (!result.ok) allOk = false;
  }

  const versionSkew = Boolean(
    daemon?.cliVersion &&
      daemon?.appServerVersion &&
      daemon.cliVersion !== daemon.appServerVersion,
  );

  if (jsonOutput) {
    console.log(JSON.stringify({ ok: allOk, versionSkew, daemon, reports }, null, 2));
  } else {
    console.log("\nCodex Gateway Upgrade Contract Verification");
    console.log("===========================================");
    if (daemon) {
      console.log(
        `Managed daemon : status=${daemon.status} appServer=${daemon.appServerVersion || "unknown"} cli=${daemon.cliVersion || "unknown"}`,
      );
      if (versionSkew) {
        console.log(
          `Note           : CLI (${daemon.cliVersion}) != managed daemon (${daemon.appServerVersion}); codex-gateway attaches directly to the managed daemon.`,
        );
      }
    }
    for (const report of reports) {
      const badge = report.ok ? "PASS" : "FAIL";
      console.log(
        `\n[${badge}] ${report.label} (${report.version || "unknown"}) -> ${report.binaryPath}`,
      );
      console.log(
        `  Methods      : ${report.counts.clientMethods} client / ${report.counts.serverNotifications} notifications / ${report.counts.serverRequests} serverRequests`,
      );
      if (report.missingRequiredClientMethods.length) {
        console.log(`  MISSING REQ  : client=${report.missingRequiredClientMethods.join(", ")}`);
      }
      if (report.missingRequiredNotifications.length) {
        console.log(`  MISSING REQ  : notif=${report.missingRequiredNotifications.join(", ")}`);
      }
      if (report.missingRequiredServerRequests.length) {
        console.log(`  MISSING REQ  : serverReq=${report.missingRequiredServerRequests.join(", ")}`);
      }
      if (report.schemaInvariantFailures.length) {
        console.log(`  SCHEMA FAIL  : ${report.schemaInvariantFailures.join("; ")}`);
      }
      if (report.missingOptionalMethods.length) {
        console.log(
          `  DEGRADED OPT : ${report.missingOptionalMethods.join(", ")} (auto-degraded by CapabilityManifest)`,
        );
      } else {
        console.log("  Optional     : all optional capabilities supported");
      }
    }
    console.log("");
  }

  process.exit(allOk ? 0 : 1);
}

main().catch((err) => {
  console.error("[verify:contract] Fatal error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
