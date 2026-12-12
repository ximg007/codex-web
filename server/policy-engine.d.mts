import type { GatewayStore } from "./store.d.mts";

export interface PolicyEvaluation {
  action: "allow" | "deny" | "ask";
  ruleId: string;
  ruleName: string;
  reason: string;
}

export class PolicyEngine {
  constructor(opts: { store: GatewayStore });
  evaluate(input: {
    method: string;
    params: unknown;
    run?: Record<string, unknown> | null;
    trigger?: Record<string, unknown> | null;
  }): PolicyEvaluation;
  buildAutoResponsePayload(method: string, action: "allow" | "deny"): Record<string, unknown>;
}
