/**
 * Model capability registry.
 *
 * The catalog is synced from the local Magpie gateway (`npm run models:sync`
 * writes `magpie-models.generated.ts`). The live `model/list` catalog from
 * app-server stays authoritative; this list covers the offline case and
 * resolves labels, reasoning efforts and the Fast tier for stored model ids.
 */
import type { ModelServiceTier } from "./protocol/generated/v2/ModelServiceTier";
import type { ReasoningEffortOption } from "./protocol/generated/v2/ReasoningEffortOption";
import { MAGPIE_GROUPS, MAGPIE_MODELS, MAGPIE_MODELS_SYNCED_AT } from "./magpie-models.generated";

export interface ModelInfo {
  id: string;
  label: string;
  /** Catalog group: the Magpie provider prefix (`auto`, `cursor`, `vertex-ai`, ...). */
  provider: string;
  supportsReasoning: boolean;
  /** Reasoning efforts Magpie accepts for this model, in display order. */
  reasoningEfforts: string[];
  /** Fast service tier (`priority`), when Magpie offers one for this model. */
  fastTier: ModelServiceTier | null;
  contextWindow: number | null;
  description?: string;
}

export interface ProviderInfo {
  id: string;
  label: string;
  models: ModelInfo[];
}

/** When the synced catalog was last regenerated from Magpie. */
export const KNOWN_MODELS_SYNCED_AT = MAGPIE_MODELS_SYNCED_AT;

const KNOWN_MODELS: ModelInfo[] = MAGPIE_MODELS.map((entry) => ({
  id: entry.id,
  label: entry.label,
  provider: entry.group,
  supportsReasoning: entry.reasoning,
  reasoningEfforts: [...entry.efforts],
  fastTier: entry.fastTier ? { ...entry.fastTier } : null,
  contextWindow: entry.contextWindow,
}));

const MODEL_INDEX = new Map<string, ModelInfo>(KNOWN_MODELS.map((model) => [model.id, model]));

const PROVIDERS: ProviderInfo[] = [
  ...MAGPIE_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    models: KNOWN_MODELS.filter((model) => model.provider === group.id),
  })),
  { id: "custom", label: "自定义", models: [] },
];

/**
 * Return all known provider groups.
 */
export function getKnownProviders(): ProviderInfo[] {
  return PROVIDERS;
}

/**
 * Return all known models.
 */
export function getKnownModels(): ModelInfo[] {
  return KNOWN_MODELS;
}

/**
 * Look up a known model by id. Returns undefined for unknown/custom models.
 */
export function getModelInfo(modelId: string): ModelInfo | undefined {
  return MODEL_INDEX.get(modelId);
}

/**
 * Reasoning efforts for a catalog model, shaped like app-server's
 * `supportedReasoningEfforts`. Unknown models return an empty list.
 */
export function getModelEffortOptions(modelId: string): ReasoningEffortOption[] {
  return (getModelInfo(modelId)?.reasoningEfforts ?? []).map((reasoningEffort) => ({
    reasoningEffort,
    description: "",
  }));
}

/**
 * Fast tier for a catalog model, or null when Magpie offers none.
 */
export function getModelFastTier(modelId: string): ModelServiceTier | null {
  return getModelInfo(modelId)?.fastTier ?? null;
}

/**
 * Heuristic: does this model likely support reasoning?
 *
 * Known models follow the Magpie catalog. Unknown/custom models are assumed to
 * NOT support reasoning to avoid the common "reasoning is not supported" error.
 */
export function supportsReasoning(modelId: string): boolean {
  const known = getModelInfo(modelId);
  if (known) return known.supportsReasoning;
  return false;
}

/**
 * Derive a provider label from a provider id.
 */
export function getProviderLabel(providerId: string): string {
  return PROVIDERS.find((p) => p.id === providerId)?.label ?? providerId;
}

/**
 * Build a ModelInfo for an arbitrary custom model.
 */
export function customModelInfo(modelId: string, provider = "custom"): ModelInfo {
  return {
    id: modelId,
    label: modelId,
    provider,
    supportsReasoning: false,
    reasoningEfforts: [],
    fastTier: null,
    contextWindow: null,
    description: "自定义模型",
  };
}
