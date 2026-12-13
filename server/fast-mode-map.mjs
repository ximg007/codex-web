import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const LOGICAL_FAST_TIER = "fast";
export const FALLBACK_FAST_WIRE = "priority";

const FAST_METHODS = new Set(["turn/start", "thread/start", "thread/resume", "thread/fork"]);

function isFastBody(body) {
  if (!body || typeof body !== "object") return false;
  if (body.speed === "fast") return true;
  if (body.service_tier === "priority" || body.service_tier === "fast" || body.service_tier === "ultrafast") {
    return true;
  }
  const nested = body.additionalModelRequestFields?.service_tier;
  return nested === "priority" || nested === "fast" || nested === "ultrafast";
}

function pickFastMode(modes) {
  if (!modes || typeof modes !== "object") return null;
  if (modes.fast?.provider?.body) {
    return { name: "fast", provider: modes.fast.provider };
  }
  if (isFastBody(modes.priority?.provider?.body)) {
    return { name: "priority", provider: modes.priority.provider };
  }
  for (const [name, spec] of Object.entries(modes)) {
    if (isFastBody(spec?.provider?.body)) {
      return { name, provider: spec.provider };
    }
  }
  return null;
}

export function wireTierFromMode(mode) {
  const body = mode?.provider?.body;
  if (!body || typeof body !== "object") return FALLBACK_FAST_WIRE;
  if (typeof body.service_tier === "string" && body.service_tier) return body.service_tier;
  const nested = body.additionalModelRequestFields?.service_tier;
  if (typeof nested === "string" && nested) return nested;
  if (body.speed === "fast") return LOGICAL_FAST_TIER;
  return FALLBACK_FAST_WIRE;
}

function remember(index, key, record) {
  if (!key || typeof key !== "string") return;
  if (!index.has(key)) {
    index.set(key, record);
    return;
  }
  const previous = index.get(key);
  if (previous && previous.serviceTier !== record.serviceTier) index.set(key, null);
}

export function indexFastModes(catalog) {
  const index = new Map();
  if (!catalog || typeof catalog !== "object") return index;
  for (const [providerId, info] of Object.entries(catalog)) {
    const models = info?.models;
    if (!models || typeof models !== "object") continue;
    for (const [modelId, model] of Object.entries(models)) {
      const mode = pickFastMode(model?.experimental?.modes);
      if (!mode) continue;
      const record = {
        serviceTier: wireTierFromMode(mode),
        body: mode.provider.body,
        headers: mode.provider.headers && typeof mode.provider.headers === "object" ? mode.provider.headers : null,
        mode: mode.name,
      };
      remember(index, `${providerId}/${modelId}`, record);
      remember(index, modelId, record);
      if (typeof model?.canonical_model_id === "string") remember(index, model.canonical_model_id, record);
      if (typeof model?.id === "string") remember(index, model.id, record);
    }
  }
  return index;
}

export function resolveFastWire(modelId, index) {
  if (typeof modelId === "string" && index?.has(modelId)) {
    const hit = index.get(modelId);
    if (hit?.serviceTier) return hit.serviceTier;
  }
  return FALLBACK_FAST_WIRE;
}

export function mapLogicalServiceTier(modelId, serviceTier, index) {
  if (serviceTier !== LOGICAL_FAST_TIER) return serviceTier;
  return resolveFastWire(modelId, index);
}

export function applyFastTierToParams(params, index, modelId) {
  if (!params || typeof params !== "object" || params.serviceTier !== LOGICAL_FAST_TIER) return params;
  const serviceTier = mapLogicalServiceTier(modelId || params.model, LOGICAL_FAST_TIER, index);
  if (serviceTier === params.serviceTier) return params;
  return { ...params, serviceTier };
}

export function shouldMapFastMethod(method) {
  return FAST_METHODS.has(method);
}

export function defaultFastModeCatalogPath(env = process.env, home = homedir()) {
  const explicit = env.MAGPIE_MODELS_JSON?.trim();
  if (explicit) return explicit;
  return join(home, ".cache", "magpie", "models.json");
}

export function createFastModeCatalog(filePath = defaultFastModeCatalogPath()) {
  let cached = { mtimeMs: -1, index: new Map() };
  return {
    path: filePath,
    getIndex() {
      try {
        const stat = statSync(filePath);
        if (stat.mtimeMs === cached.mtimeMs && cached.index) return cached.index;
        const catalog = JSON.parse(readFileSync(filePath, "utf8"));
        cached = { mtimeMs: stat.mtimeMs, index: indexFastModes(catalog) };
      } catch {
        // Keep the last good index when the catalog is missing or mid-write.
      }
      return cached.index;
    },
  };
}
