/**
 * In-memory window of recent side-task LLM calls (Tab completion, config
 * intent parsing) for /api/gateway/telemetry. Nothing is persisted; the
 * window resets when the gateway restarts.
 *
 * Entry: { outcome, success, latencyMs, model, attempts, cached?, shared?, busy? }.
 * Cache hits, shared in-flight requests and requests turned away by the
 * concurrency limit (busy) are counted but kept out of the live latency,
 * success and fallback figures.
 */
export const DEFAULT_SIDE_TASK_WINDOW = 500;
const RECENT_WINDOW = 50;

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

function tally(entries, key) {
  const out = {};
  for (const entry of entries) {
    const name = key(entry) ?? "none";
    out[name] = (out[name] ?? 0) + 1;
  }
  return out;
}

export function summarizeSideTask(entries) {
  const live = entries.filter((entry) => !entry.cached && !entry.shared && !entry.busy);
  const latencies = live
    .map((entry) => entry.latencyMs)
    .filter((ms) => Number.isFinite(ms))
    .sort((a, b) => a - b);
  return {
    total: entries.length,
    live: live.length,
    cached: entries.filter((entry) => entry.cached).length,
    shared: entries.filter((entry) => entry.shared).length,
    busy: entries.filter((entry) => entry.busy).length,
    successRate: live.length > 0 ? live.filter((entry) => entry.success).length / live.length : null,
    fallbackRate: live.length > 0 ? live.filter((entry) => (entry.attempts ?? 0) > 1).length / live.length : null,
    outcomes: tally(live, (entry) => entry.outcome),
    models: tally(live, (entry) => entry.model),
    latencyMs: {
      p50: percentile(latencies, 0.5),
      p95: percentile(latencies, 0.95),
      max: latencies.length > 0 ? latencies[latencies.length - 1] : null,
    },
    since: entries.length > 0 ? entries[0].at : null,
  };
}

export function createSideTaskTelemetry({ limit = DEFAULT_SIDE_TASK_WINDOW, now = Date.now } = {}) {
  const buffers = new Map();
  return {
    record(kind, entry) {
      const buffer = buffers.get(kind) ?? [];
      buffer.push({ at: now(), ...entry });
      if (buffer.length > limit) buffer.splice(0, buffer.length - limit);
      buffers.set(kind, buffer);
    },
    entries(kind) {
      return [...(buffers.get(kind) ?? [])];
    },
    /** Whole window plus the last 50 calls, per kind. */
    summary() {
      const out = {};
      for (const kind of new Set(["completion", "intent", ...buffers.keys()])) {
        const buffer = buffers.get(kind) ?? [];
        out[kind] = { ...summarizeSideTask(buffer), recent: summarizeSideTask(buffer.slice(-RECENT_WINDOW)) };
      }
      return out;
    },
  };
}
