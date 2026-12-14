/**
 * Ordered model candidates for small side-task calls that go through the
 * Magpie gateway (Tab completion, config intent parsing).
 *
 * Magpie delists models without notice (the list can change between two
 * reads minutes apart). Two layers keep side tasks alive:
 *  - resolveLiveCandidates filters the defaults against the live synced
 *    catalog and, when too few survive, auto-picks fast models from it;
 *  - a model that answers 400/403/404/405/422, or spends its whole token
 *    budget reasoning without answering, is skipped for a while and the
 *    next candidate is tried.
 */
export const UNAVAILABLE_STATUSES = new Set([400, 403, 404, 405, 422]);
export const DEFAULT_UNAVAILABLE_TTL_MS = 10 * 60 * 1000;
/** How long a model that answered with nothing but reasoning stays parked. */
export const REASONING_EXHAUSTED_TTL_MS = 5 * 60 * 1000;
/** Consecutive timeouts before a model is parked, and how long it stays parked. */
export const SLOW_TIMEOUT_STREAK = 2;
export const SLOW_MODEL_TTL_MS = 20 * 1000;

/**
 * `envModel` (comma-separated) replaces the defaults; `envEffort` applies to
 * every env-provided model. Defaults keep their own reasoning effort and
 * timeout; env-provided models use the caller's default timeout.
 */
export function resolveModelCandidates(defaults, envModel, envEffort) {
  const explicit =
    typeof envModel === "string"
      ? envModel
          .split(",")
          .map((model) => model.trim())
          .filter(Boolean)
      : [];
  if (explicit.length > 0) {
    const effort = typeof envEffort === "string" && envEffort.trim() ? envEffort.trim() : null;
    return explicit.map((model) => ({ model, reasoningEffort: effort, timeoutMs: null }));
  }
  return defaults.map((candidate) => ({
    model: candidate.model,
    reasoningEffort: candidate.reasoningEffort ?? null,
    timeoutMs: candidate.timeoutMs ?? null,
  }));
}

export function isModelUnavailableStatus(status) {
  return UNAVAILABLE_STATUSES.has(status);
}

export function isTimeoutError(error) {
  return error?.name === "TimeoutError";
}

/** True when an env override names at least one model; it then wins outright (no catalog filtering). */
export function hasExplicitModels(envModel) {
  return typeof envModel === "string" && envModel.split(",").some((model) => model.trim());
}

/**
 * An empty answer cut off by max_tokens after the model spent the budget
 * thinking (reasoning models called without a low effort).
 */
export function isReasoningExhausted(payload) {
  const choice = payload?.choices?.[0];
  if (choice?.finish_reason !== "length") return false;
  const content = choice?.message?.content;
  const hasContent =
    typeof content === "string" ? content.trim().length > 0 : Array.isArray(content) && content.length > 0;
  if (hasContent) return false;
  const reasoningTokens = Number(payload?.usage?.completion_tokens_details?.reasoning_tokens ?? 0);
  return Boolean(choice?.message?.reasoning_content) || reasoningTokens > 0;
}

const LOW_EFFORTS = ["none", "minimal", "low"];
// Auto-pick preference, best first; ids matching AUTO_PICK_EXCLUDE never qualify.
// `\bmini\b`: a bare /mini/ also matched every "gemini" id.
const AUTO_PICK_TIERS = [/flash-lite/i, /flash/i, /fast|instant|lite|\bmini\b/i];
const AUTO_PICK_EXCLUDE = /trial|preview|reasoner|transcribe|image|tts|embed|veo/i;
export const MIN_LIVE_CANDIDATES = 2;
export const MAX_AUTO_PICKS = 3;

/** The lowest of none/minimal/low a catalog entry declares, else null. */
export function lowestEffort(entry) {
  const efforts = Array.isArray(entry?.efforts) ? entry.efforts : [];
  return LOW_EFFORTS.find((effort) => efforts.includes(effort)) ?? null;
}

/** Keeps a candidate's effort when the catalog allows it, else swaps in the entry's lowest one. */
function fitEffort(candidate, entry) {
  const efforts = Array.isArray(entry?.efforts) ? entry.efforts : [];
  if (!candidate.reasoningEffort || efforts.length === 0 || efforts.includes(candidate.reasoningEffort)) {
    return candidate;
  }
  return { ...candidate, reasoningEffort: lowestEffort(entry) };
}

/** Fast chat models from the catalog (flash-lite, then flash, then fast/instant/lite/mini). */
export function autoPickCandidates(catalogModels, { exclude = new Set(), limit = MAX_AUTO_PICKS } = {}) {
  const pool = (Array.isArray(catalogModels) ? catalogModels : []).filter(
    (entry) => typeof entry?.id === "string" && !exclude.has(entry.id) && !AUTO_PICK_EXCLUDE.test(entry.id),
  );
  const picked = [];
  for (const tier of AUTO_PICK_TIERS) {
    for (const entry of pool) {
      if (picked.length >= limit) return picked;
      if (tier.test(entry.id) && !picked.some((candidate) => candidate.model === entry.id)) {
        picked.push({ model: entry.id, reasoningEffort: lowestEffort(entry), timeoutMs: null });
      }
    }
  }
  return picked;
}

/**
 * Defaults that the live catalog still lists (with efforts it accepts), topped
 * up with auto-picked fast models when fewer than MIN_LIVE_CANDIDATES remain.
 * Without a catalog (sync off, never synced) the defaults pass through as is.
 */
export function resolveLiveCandidates(candidates, catalogModels) {
  if (!Array.isArray(catalogModels) || catalogModels.length === 0) return candidates;
  const byId = new Map(catalogModels.filter((entry) => typeof entry?.id === "string").map((entry) => [entry.id, entry]));
  const live = candidates
    .filter((candidate) => byId.has(candidate.model))
    .map((candidate) => fitEffort(candidate, byId.get(candidate.model)));
  if (live.length >= MIN_LIVE_CANDIDATES) return live;
  const extra = autoPickCandidates(catalogModels, { exclude: new Set(live.map((candidate) => candidate.model)) });
  return [...live, ...extra];
}

/** Groups never used as a same-name stand-in: gcp-ai answered 429 or timed out for gemini-4-* (2026-12-14). */
export const STAND_IN_SKIP_GROUPS = new Set(["gcp-ai"]);

function groupOfId(id) {
  const slash = id.indexOf("/");
  return slash > 0 ? id.slice(0, slash) : "";
}

function baseOfId(id) {
  const slash = id.indexOf("/");
  return slash > 0 ? id.slice(slash + 1) : id;
}

/**
 * The model a new thread should actually start with. The live catalog
 * flickers (a model can drop out for one sync and come back), so the
 * configured default is kept and only swapped per request: first the same
 * model via `auto/`, then via another group (never STAND_IN_SKIP_GROUPS),
 * then a fast catalog model with reasoning levels. Without a catalog, or
 * while the catalog still lists it, the configured model passes through.
 */
export function resolveEffectiveModel(configured, catalogModels, { skipGroups = STAND_IN_SKIP_GROUPS } = {}) {
  const id = typeof configured === "string" ? configured.trim() : "";
  if (!id || !Array.isArray(catalogModels) || catalogModels.length === 0) return configured;
  const entries = catalogModels.filter((entry) => typeof entry?.id === "string");
  if (entries.some((entry) => entry.id === id)) return id;
  const base = baseOfId(id);
  const sameName = entries.map((entry) => entry.id).filter((other) => baseOfId(other) === base);
  const viaAuto = sameName.find((other) => groupOfId(other) === "auto");
  if (viaAuto) return viaAuto;
  const viaOther = sameName.find((other) => !skipGroups.has(groupOfId(other)));
  if (viaOther) return viaOther;
  // Same-name ids were all rejected above (only skip-group ones remain); keep them out of the fast pick too.
  const others = entries.filter((entry) => baseOfId(entry.id) !== base);
  const withLevels = others.filter((entry) => Array.isArray(entry.efforts) && entry.efforts.length > 0);
  const pool = withLevels.length > 0 ? withLevels : others;
  const [fast] = autoPickCandidates(pool, { limit: 1 });
  return fast?.model ?? pool[0]?.id ?? id;
}

export function createModelAvailability({
  ttlMs = DEFAULT_UNAVAILABLE_TTL_MS,
  slowTtlMs = SLOW_MODEL_TTL_MS,
  slowStreak = SLOW_TIMEOUT_STREAK,
  now = Date.now,
} = {}) {
  const downUntil = new Map();
  const timeoutStreak = new Map();
  const isAvailable = (model) => {
    const until = downUntil.get(model);
    if (until === undefined) return true;
    if (now() >= until) {
      downUntil.delete(model);
      return true;
    }
    return false;
  };
  return {
    isAvailable,
    markUnavailable(model, ttl = ttlMs) {
      downUntil.set(model, now() + ttl);
    },
    /**
     * One timeout can be load noise; only `slowStreak` in a row park the
     * model for `slowTtlMs`. Returns true when the model was parked.
     */
    recordTimeout(model) {
      const count = (timeoutStreak.get(model) ?? 0) + 1;
      if (count >= slowStreak) {
        timeoutStreak.delete(model);
        downUntil.set(model, now() + slowTtlMs);
        return true;
      }
      timeoutStreak.set(model, count);
      return false;
    },
    recordSuccess(model) {
      timeoutStreak.delete(model);
    },
    /** Candidates still worth trying; if all are marked down, retry them all. */
    pick(candidates) {
      const live = candidates.filter((candidate) => isAvailable(candidate.model));
      return live.length > 0 ? live : candidates;
    },
  };
}
