export function isPolicyResolution(resolvedBy) {
  if (typeof resolvedBy !== "string" || resolvedBy.length === 0) return false;
  return (
    resolvedBy === "policy" ||
    resolvedBy === "policy-engine" ||
    resolvedBy.startsWith("policy:")
  );
}

export function normalizeTriggerWrite(input) {
  if (!input || typeof input !== "object") return input;
  const kind = input.kind === "fs_watch" ? "fs" : input.kind;
  if (kind !== "fs") {
    return kind === input.kind ? input : { ...input, kind };
  }
  const spec = input.spec && typeof input.spec === "object" ? { ...input.spec } : {};
  const watchPath = typeof spec.watchPath === "string" ? spec.watchPath.trim() : "";
  const path = typeof spec.path === "string" && spec.path.trim() ? spec.path.trim() : watchPath;
  if (path) spec.path = path;
  delete spec.watchPath;
  return { ...input, kind, spec };
}

export function filesystemWatchTarget(trigger) {
  if (!trigger || trigger.enabled === false) return null;
  if (trigger.kind !== "fs" && trigger.kind !== "fs_watch") return null;
  const spec = trigger.spec && typeof trigger.spec === "object" ? trigger.spec : {};
  const path =
    typeof spec.path === "string" && spec.path.trim()
      ? spec.path.trim()
      : typeof spec.watchPath === "string" && spec.watchPath.trim()
        ? spec.watchPath.trim()
        : "";
  if (!path) return null;
  return {
    path,
    recursive: Boolean(spec.recursive),
    matchRegex: spec.matchRegex,
    debounceMs: spec.debounceMs,
  };
}
