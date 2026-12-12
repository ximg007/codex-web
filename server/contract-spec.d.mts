import type { CapabilityManifest, ContractEvaluationResult } from "./types.d.mts";

export interface SchemaSummary {
  clientMethods: string[];
  serverNotifications: string[];
  serverRequests: string[];
  approvalDecisionLiterals?: string[];
  fileUpdateChangeProperties?: string[];
}

export const REQUIRED_CLIENT_METHODS: string[];
export const OPTIONAL_CLIENT_METHODS: string[];
export const REQUIRED_SERVER_NOTIFICATIONS: string[];
export const REQUIRED_SERVER_REQUESTS: string[];
export const OPTIONAL_SERVER_REQUESTS: string[];
export const DEGRADATION_RULES: Array<{
  feature: string;
  preferredMethod: string;
  source: "client" | "serverRequest";
  fallbackBehavior: string;
}>;

export function extractSchemaSummaryFromDir(schemaDir: string): SchemaSummary;
export function extractSchemaSummaryFromBinary(binaryPath: string): {
  binaryPath: string;
  version: string | null;
  summary: SchemaSummary;
};
export function evaluateContract(input: {
  binaryPath?: string;
  version?: string | null;
  summary: SchemaSummary;
}): ContractEvaluationResult;
export function buildCapabilityManifest(input?: {
  engine?: "codex-v2" | "acp-stdio";
  appServerVersion?: string | null;
  cliVersion?: string | null;
  userAgent?: string | null;
  summary?: SchemaSummary | null;
}): CapabilityManifest;
