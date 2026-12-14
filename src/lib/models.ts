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
import {
  MAGPIE_GROUPS,
  MAGPIE_MODELS,
  MAGPIE_MODELS_SYNCED_AT,
  type MagpieGroupEntry,
  type MagpieModelEntry,
} from "./magpie-models.generated";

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
  /** The live app-server catalog marks its default model. */
  isDefault?: boolean;
}

export interface ProviderInfo {
  id: string;
  label: string;
  models: ModelInfo[];
}

/** When the synced catalog was last regenerated from Magpie. */
export const KNOWN_MODELS_SYNCED_AT = MAGPIE_MODELS_SYNCED_AT;

/** Default model id used when starting a brand-new conversation thread. */
export const DEFAULT_NEW_THREAD_MODEL = "gemini-web/gemini-4-hydrogen";

function readViteDefaultModel(): string {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
  return typeof env?.VITE_DEFAULT_MODEL === "string" ? env.VITE_DEFAULT_MODEL.trim() : "";
}

/**
 * Resolve the preferred default model for new threads, honoring VITE_DEFAULT_MODEL
 * (or an explicit override) when non-empty and not hidden.
 */
export function getDefaultNewThreadModel(override?: string | null): string {
  const candidate = (override ?? (runtimeDefaultModel || readViteDefaultModel())).trim();
  if (candidate && !isHiddenModel(candidate)) return candidate;
  return DEFAULT_NEW_THREAD_MODEL;
}

/**
 * Models kept in the picker although Magpie reports no reasoning levels for
 * them. Both were verified to work end to end (3/3 calls, continuation OK).
 */
export const REASONING_FILTER_EXEMPT: ReadonlySet<string> = new Set([
  "vertex-ai/deepseek-v4.1-flash-1017-maas",
  "vertex-ai/deepseek-v4.1-flash-maas",
]);

function toModelInfo(entry: MagpieModelEntry): ModelInfo {
  return {
    id: entry.id,
    label: entry.label,
    provider: entry.group,
    supportsReasoning: entry.reasoning,
    reasoningEfforts: [...entry.efforts],
    fastTier: entry.fastTier ? { ...entry.fastTier } : null,
    contextWindow: entry.contextWindow,
  };
}

// The bundled snapshot, replaced at runtime by 配置 → Magpie 模型同步 (see applyRuntimeCatalog).
let KNOWN_MODELS: ModelInfo[] = [];
let MODEL_INDEX = new Map<string, ModelInfo>();
let PROVIDERS: ProviderInfo[] = [];
let PROVIDER_ORDER = new Map<string, number>();
let runtimeDefaultModel = "";
let catalogVersion = 0;
const catalogListeners = new Set<() => void>();

function installCatalog(models: readonly MagpieModelEntry[], groups: readonly MagpieGroupEntry[]) {
  KNOWN_MODELS = models.map(toModelInfo);
  MODEL_INDEX = new Map(KNOWN_MODELS.map((model) => [model.id, model]));
  PROVIDERS = [
    ...groups.map((group) => ({
      id: group.id,
      label: group.label,
      models: KNOWN_MODELS.filter((model) => model.provider === group.id),
    })),
    { id: "custom", label: "自定义", models: [] },
  ];
  PROVIDER_ORDER = new Map(PROVIDERS.map((provider, index) => [provider.id, index]));
}

installCatalog(MAGPIE_MODELS, MAGPIE_GROUPS);

/**
 * Swap in the catalog the gateway synced from Magpie, or go back to the
 * bundled snapshot when `catalog` is null/empty (sync off, Magpie unreachable).
 * `defaultModel` is the gateway's new-thread default; it wins over VITE_DEFAULT_MODEL.
 */
export function applyRuntimeCatalog(
  catalog: { models: readonly MagpieModelEntry[]; groups: readonly MagpieGroupEntry[] } | null,
  defaultModel?: string | null,
): void {
  const runtime = catalog && catalog.models.length > 0 ? catalog : null;
  installCatalog(runtime?.models ?? MAGPIE_MODELS, runtime?.groups ?? MAGPIE_GROUPS);
  runtimeDefaultModel = defaultModel?.trim() ?? "";
  catalogVersion += 1;
  for (const listener of catalogListeners) listener();
}

export function subscribeModelCatalog(listener: () => void): () => void {
  catalogListeners.add(listener);
  return () => {
    catalogListeners.delete(listener);
  };
}

export function getModelCatalogVersion(): number {
  return catalogVersion;
}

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
  })) as ReasoningEffortOption[];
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
 * Provider group of a model id: the catalog group when known, otherwise the
 * `provider/` prefix of the id, otherwise `fallback`.
 */
export function providerOfModelId(modelId: string, fallback = "custom"): string {
  const known = getModelInfo(modelId);
  if (known) return known.provider;
  const slash = modelId.indexOf("/");
  return slash > 0 ? modelId.slice(0, slash) : fallback;
}

/** Provider groups removed from the picker. `experiential` only contained the delisted free Astra model. */
export const HIDDEN_PROVIDER_GROUPS: ReadonlySet<string> = new Set(["experiential"]);

/** Delisted model ids hidden everywhere in the UI, including bare ids without a provider prefix. */
const HIDDEN_MODEL_IDS: ReadonlySet<string> = new Set(["gpt-6.3-astra:free"]);

/**
 * Is this model id delisted from the UI? Stored preferences, the configured
 * default and live catalogs that still carry it are ignored.
 */
export function isHiddenModel(modelId: string | null | undefined): boolean {
  if (typeof modelId !== "string") return false;
  const id = modelId.trim();
  if (!id) return false;
  const slash = id.indexOf("/");
  if (slash > 0 && HIDDEN_PROVIDER_GROUPS.has(id.slice(0, slash))) return true;
  return HIDDEN_MODEL_IDS.has(id);
}

export interface ResolveDefaultModelOptions {
  serverModels?: ReadonlyArray<{ model: string; isDefault?: boolean }>;
  configuredModel?: string | null;
  configuredProvider?: string | null;
  preferredModel?: string | null;
}

/**
 * Resolve the model and provider to use when creating a brand-new thread.
 * Prefers DEFAULT_NEW_THREAD_MODEL (or VITE_DEFAULT_MODEL override), then falls
 * back to configured config.model and the live server default.
 */
export function resolveNewThreadModel(options: ResolveDefaultModelOptions = {}): {
  model: string;
  modelProvider: string;
} {
  const visible = (options.serverModels ?? []).filter((entry) => !isHiddenModel(entry.model));
  const serverDefault = visible.find((entry) => entry.isDefault) ?? visible[0];
  const preferred = getDefaultNewThreadModel(options.preferredModel);
  const candidates = [preferred, options.configuredModel ?? "", serverDefault?.model ?? ""];
  return {
    model: candidates.find((id) => Boolean(id) && !isHiddenModel(id)) || DEFAULT_NEW_THREAD_MODEL,
    modelProvider: options.configuredProvider?.trim() || "openai",
  };
}

/**
 * Resolve the fallback model for the active thread view: keep the current thread's
 * own model when present and visible, otherwise use resolveNewThreadModel.
 */
export function resolveThreadDefaultModel(
  options: ResolveDefaultModelOptions & {
    stateModel?: string | null;
    stateModelProvider?: string | null;
  } = {},
): { model: string; modelProvider: string } {
  const newThread = resolveNewThreadModel(options);
  const current = options.stateModel?.trim() || "";
  if (current && !isHiddenModel(current)) {
    return {
      model: current,
      modelProvider: options.stateModelProvider?.trim() || newThread.modelProvider,
    };
  }
  return {
    model: newThread.model,
    modelProvider: options.stateModelProvider?.trim() || newThread.modelProvider,
  };
}

/**
 * Does the picker offer this model? It needs selectable reasoning levels,
 * unless it is on the explicit allowlist. Hidden groups are never offered.
 */
export function hasReasoningLevels(
  model: Pick<ModelInfo, "id" | "provider" | "supportsReasoning" | "reasoningEfforts">,
): boolean {
  if (HIDDEN_PROVIDER_GROUPS.has(model.provider) || isHiddenModel(model.id)) return false;
  if (REASONING_FILTER_EXEMPT.has(model.id)) return true;
  return model.supportsReasoning && model.reasoningEfforts.length > 0;
}

/**
 * Build the provider -> model tree for the cascading picker.
 *
 * Drops models without reasoning levels (see `hasReasoningLevels`), applies
 * the search query to id/label/description, removes empty providers and keeps
 * Magpie's provider order (unknown providers after it, `custom` last).
 */
export function filterModels(models: readonly ModelInfo[], query = ""): ProviderInfo[] {
  const q = query.trim().toLowerCase();
  const buckets = new Map<string, ModelInfo[]>();
  for (const model of models) {
    if (!hasReasoningLevels(model)) continue;
    if (q && ![model.id, model.label, model.description ?? ""].some((text) => text.toLowerCase().includes(q))) {
      continue;
    }
    const bucket = buckets.get(model.provider);
    if (bucket) bucket.push(model);
    else buckets.set(model.provider, [model]);
  }
  const rank = (id: string) =>
    id === "custom" ? PROVIDER_ORDER.size + 1 : (PROVIDER_ORDER.get(id) ?? PROVIDER_ORDER.size);
  return Array.from(buckets.entries())
    .map(([id, list], index) => ({ id, list, index }))
    .sort((a, b) => rank(a.id) - rank(b.id) || a.index - b.index)
    .map(({ id, list }) => ({ id, label: getProviderLabel(id), models: list }));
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
