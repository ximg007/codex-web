/**
 * Ordered model candidates for small side-task calls that go through the
 * Magpie gateway (Tab completion, config intent parsing).
 *
 * Magpie delists models without notice. A model that answers 403/404 is
 * skipped for a while and the next candidate is tried, so one delisting no
 * longer silently disables the feature.
 */
export const UNAVAILABLE_STATUSES = new Set([403, 404]);
export const DEFAULT_UNAVAILABLE_TTL_MS = 10 * 60 * 1000;
/** A model that timed out is skipped this long, so the next call uses a fallback. */
export const SLOW_MODEL_TTL_MS = 60 * 1000;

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

export function createModelAvailability({ ttlMs = DEFAULT_UNAVAILABLE_TTL_MS, now = Date.now } = {}) {
  const downUntil = new Map();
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
    /** Candidates still worth trying; if all are marked down, retry them all. */
    pick(candidates) {
      const live = candidates.filter((candidate) => isAvailable(candidate.model));
      return live.length > 0 ? live : candidates;
    },
  };
}
