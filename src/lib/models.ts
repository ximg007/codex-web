/**
 * Model capability registry.
 *
 * Codex app-server supports many model providers and model names. Not all
 * models support the same parameters (e.g. `reasoning`). This module tracks
 * known capabilities and provides helpers for picking safe defaults.
 */

export interface ModelInfo {
  id: string;
  label: string;
  provider: string;
  supportsReasoning: boolean;
  description?: string;
}

export interface ProviderInfo {
  id: string;
  label: string;
  models: ModelInfo[];
}

// Known models. This is a curated list; users can still type arbitrary model
// names for custom providers.
const KNOWN_MODELS: ModelInfo[] = [
  // OpenAI
  { id: "o3-mini", label: "o3-mini", provider: "openai", supportsReasoning: true },
  { id: "o3-mini-high", label: "o3-mini-high", provider: "openai", supportsReasoning: true },
  { id: "o1", label: "o1", provider: "openai", supportsReasoning: true },
  { id: "o1-mini", label: "o1-mini", provider: "openai", supportsReasoning: true },
  { id: "gpt-4o", label: "GPT-4o", provider: "openai", supportsReasoning: false },
  { id: "gpt-4o-mini", label: "GPT-4o mini", provider: "openai", supportsReasoning: false },
  { id: "gpt-4.1", label: "GPT-4.1", provider: "openai", supportsReasoning: false },
  { id: "gpt-4.1-mini", label: "GPT-4.1 mini", provider: "openai", supportsReasoning: false },
  { id: "gpt-4.1-nano", label: "GPT-4.1 nano", provider: "openai", supportsReasoning: false },
  // Anthropic
  { id: "claude-opus-4-1-20250801", label: "Claude Opus 4.1", provider: "anthropic", supportsReasoning: false },
  { id: "claude-sonnet-4-20250514", label: "Claude Sonnet 4", provider: "anthropic", supportsReasoning: false },
  { id: "claude-sonnet-4-1-20250801", label: "Claude Sonnet 4.1", provider: "anthropic", supportsReasoning: false },
  { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", provider: "anthropic", supportsReasoning: false },
  // Google
  { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", provider: "google", supportsReasoning: false },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", provider: "google", supportsReasoning: false },
  // ARK / Custom
  { id: "glm-5.2", label: "GLM-5.2", provider: "custom", supportsReasoning: true },
  { id: "kimi-k2.7-code", label: "Kimi K2.7 Code", provider: "custom", supportsReasoning: true },
  { id: "kimi-k2.6", label: "Kimi K2.6", provider: "custom", supportsReasoning: true },
  { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", provider: "custom", supportsReasoning: true },
  { id: "deepseek-v4-flash", label: "DeepSeek V4 Flash", provider: "custom", supportsReasoning: true },
  { id: "minimax-m3", label: "MiniMax M3", provider: "custom", supportsReasoning: true },
  { id: "ark-code-latest", label: "Ark Code Latest", provider: "custom", supportsReasoning: true },
  // Experiential (Free tier, strict quota guarded)
  {
    id: "experiential/gpt-6.3-astra:free",
    label: "GPT-6.3 Astra (Free)",
    provider: "experiential",
    supportsReasoning: true,
    description: "Experiential 免费版（严格限额）",
  },
];

const PROVIDERS: ProviderInfo[] = [
  { id: "openai", label: "OpenAI", models: KNOWN_MODELS.filter((m) => m.provider === "openai") },
  { id: "anthropic", label: "Anthropic", models: KNOWN_MODELS.filter((m) => m.provider === "anthropic") },
  { id: "google", label: "Google", models: KNOWN_MODELS.filter((m) => m.provider === "google") },
  { id: "experiential", label: "Experiential (Free)", models: KNOWN_MODELS.filter((m) => m.provider === "experiential") },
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
  return KNOWN_MODELS.find((m) => m.id === modelId);
}

/**
 * Heuristic: does this model likely support reasoning?
 *
 * Known reasoning models return true. Unknown/custom models are assumed to NOT
 * support reasoning to avoid the common "reasoning is not supported" error.
 */
export function supportsReasoning(modelId: string): boolean {
  const known = getModelInfo(modelId);
  if (known) return known.supportsReasoning;
  // Conservative default: custom/unknown models often fail with reasoning.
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
    description: "自定义模型",
  };
}
