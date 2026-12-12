import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Minimize2,
  GitFork,
  X,
  Target,
  Check,
  Trash2,
  ListOrdered,
  CornerDownRight,
  Pencil,
  Search,
  ChevronUp,
  ChevronDown,
  Loader2,
  Shield,
  Webhook,
  Sparkles,
  CheckCircle2,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type {
  GuardianReviewView,
  HookRunView,
  QueuedPrompt,
  ThreadPredictionState,
} from "@/lib/thread-reducer";
import type { ThreadGoal, ThreadGoalStatus } from "@/lib/types";

function formatCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

// ── Context Pressure Banner (Hermes MemoryPressureBanner pattern) ─────

export function MemoryPressureBanner({
  used,
  windowSize,
  pct,
  compacting,
  forking,
  turnActive,
  onCompact,
  onFork,
  onDismiss,
}: {
  used: number;
  windowSize: number;
  pct: number;
  compacting: boolean;
  forking: boolean;
  turnActive: boolean;
  onCompact: () => void;
  onFork: () => void;
  onDismiss: () => void;
}) {
  const critical = pct >= 90;
  return (
    <div
      role="status"
      aria-label="Context window pressure"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs",
        critical
          ? "border-danger/30 bg-danger/10 text-danger"
          : "border-warning/30 bg-warning/10 text-warning",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">
          Context at <strong className="font-mono">{pct}%</strong> ({formatCompact(used)} /{" "}
          {formatCompact(windowSize)} tokens). Compact or fork to keep quality sharp.
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onCompact}
          disabled={compacting || turnActive}
          className="flex items-center gap-1 rounded bg-bg-surface/80 px-2 py-0.5 text-[11px] text-text-primary hover:bg-bg-elevated disabled:opacity-40"
        >
          <Minimize2 className="h-3 w-3" />
          {compacting ? "Compacting..." : "Compact"}
        </button>
        <button
          type="button"
          onClick={onFork}
          disabled={forking}
          className="flex items-center gap-1 rounded bg-bg-surface/80 px-2 py-0.5 text-[11px] text-text-primary hover:bg-bg-elevated disabled:opacity-40"
        >
          <GitFork className="h-3 w-3" />
          Fork
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded p-0.5 hover:bg-bg-elevated"
          aria-label="Dismiss context pressure notice"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}

// ── Server-Persisted Thread Goal Pin Bar ──────────────────────────────

const GOAL_STATUSES: ThreadGoalStatus[] = ["active", "paused", "blocked", "complete"];

export function GoalPinBar({
  goal,
  editing,
  ephemeral,
  saving,
  onStartEdit,
  onCancelEdit,
  onSave,
  onClear,
}: {
  goal: ThreadGoal | null;
  editing: boolean;
  ephemeral: boolean;
  saving: boolean;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSave: (payload: { objective: string; status: ThreadGoalStatus; tokenBudget: number | null }) => void;
  onClear: () => void;
}) {
  const [objective, setObjective] = useState(goal?.objective ?? "");
  const [status, setStatus] = useState<ThreadGoalStatus>(goal?.status ?? "active");
  const [budgetText, setBudgetText] = useState(
    goal?.tokenBudget ? String(goal.tokenBudget) : "",
  );

  useEffect(() => {
    if (editing) {
      setObjective(goal?.objective ?? "");
      setStatus(goal?.status ?? "active");
      setBudgetText(goal?.tokenBudget ? String(goal.tokenBudget) : "");
    }
  }, [editing, goal]);

  if (!goal && !editing) return null;

  if (editing) {
    const handleSubmit = (e: FormEvent) => {
      e.preventDefault();
      const trimmed = objective.trim();
      if (!trimmed) return;
      const parsed = budgetText.trim() ? Number.parseInt(budgetText.trim(), 10) : null;
      const tokenBudget = parsed && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
      onSave({ objective: trimmed, status, tokenBudget });
    };

    return (
      <form
        onSubmit={handleSubmit}
        className="border-b border-accent/30 bg-bg-surface/90 px-4 py-2.5 text-xs"
      >
        <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2">
          <Target className="h-3.5 w-3.5 shrink-0 text-accent" />
          {ephemeral ? (
            <span className="flex-1 text-text-tertiary">
              Ephemeral threads do not support server-persisted goals.
            </span>
          ) : (
            <>
              <input
                type="text"
                aria-label="Thread goal objective"
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                placeholder="Pin thread objective..."
                autoFocus
                className="min-w-[200px] flex-1 rounded border border-border-default bg-bg-base px-2 py-1 text-xs text-text-primary focus:border-accent/60 focus:outline-none"
              />
              <select
                aria-label="Goal status"
                value={status}
                onChange={(e) => setStatus(e.target.value as ThreadGoalStatus)}
                className="rounded border border-border-default bg-bg-base px-2 py-1 text-xs text-text-secondary focus:outline-none"
              >
                {GOAL_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
              <input
                type="number"
                aria-label="Token budget"
                min={1000}
                step={1000}
                value={budgetText}
                onChange={(e) => setBudgetText(e.target.value)}
                placeholder="Token budget"
                className="w-28 rounded border border-border-default bg-bg-base px-2 py-1 font-mono text-xs text-text-primary focus:border-accent/60 focus:outline-none"
              />
              <button
                type="submit"
                disabled={saving || !objective.trim()}
                className="flex items-center gap-1 rounded bg-accent/20 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/30 disabled:opacity-40"
              >
                {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                Save
              </button>
              {goal && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={onClear}
                  className="flex items-center gap-1 rounded bg-danger/15 px-2 py-1 text-xs text-danger hover:bg-danger/25 disabled:opacity-40"
                  title="Clear pinned goal"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={onCancelEdit}
            className="rounded p-1 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary"
            aria-label="Cancel editing goal"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </form>
    );
  }

  const budgetPct =
    goal && goal.tokenBudget && goal.tokenBudget > 0
      ? Math.min(100, Math.round((goal.tokensUsed / goal.tokenBudget) * 100))
      : null;

  return (
    <div className="border-b border-border-subtle bg-bg-surface/60 px-4 py-1.5 text-xs">
      <div className="mx-auto flex max-w-3xl items-center gap-2">
        <Target className="h-3.5 w-3.5 shrink-0 text-accent" />
        <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] uppercase text-accent">
          {goal!.status}
        </span>
        <span className="min-w-0 flex-1 truncate text-text-primary" title={goal!.objective}>
          {goal!.objective}
        </span>
        {goal!.tokenBudget && (
          <span className="shrink-0 font-mono text-[10px] text-text-tertiary">
            {formatCompact(goal!.tokensUsed)} / {formatCompact(goal!.tokenBudget)}
            {budgetPct !== null ? ` (${budgetPct}%)` : ""}
          </span>
        )}
        <button
          type="button"
          onClick={onStartEdit}
          className="rounded px-1.5 py-0.5 text-[10px] text-text-tertiary hover:bg-bg-elevated hover:text-text-primary"
        >
          Edit
        </button>
      </div>
    </div>
  );
}

// ── In-Flight Queue & Steer Strip (OpenClaw lifecycle pattern) ────────

export function QueuedSubmissionsStrip({
  items,
  canPromoteSteer,
  pausedOnError,
  onPromoteSteer,
  onEdit,
  onRemove,
  onDispatchNext,
}: {
  items: QueuedPrompt[];
  canPromoteSteer: boolean;
  pausedOnError: boolean;
  onPromoteSteer: (item: QueuedPrompt) => void;
  onEdit: (id: string, nextText: string) => void;
  onRemove: (id: string) => void;
  onDispatchNext: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  if (items.length === 0) return null;

  return (
    <div
      aria-label="Queued follow-up prompts"
      className="shrink-0 border-t border-border-subtle bg-bg-surface/80 px-4 py-2"
    >
      <div className="mx-auto max-w-3xl space-y-1.5">
        <div className="flex items-center justify-between text-[11px] text-text-tertiary">
          <span className="flex items-center gap-1.5 font-medium text-text-secondary">
            <ListOrdered className="h-3.5 w-3.5 text-accent" />
            Queued ({items.length})
            {pausedOnError && (
              <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[10px] text-warning">
                Paused after error
              </span>
            )}
          </span>
          {pausedOnError && (
            <button
              type="button"
              onClick={onDispatchNext}
              className="rounded bg-accent/20 px-2 py-0.5 text-[10px] text-accent hover:bg-accent/30"
            >
              Run next now
            </button>
          )}
        </div>

        <div className="space-y-1">
          {items.map((item, idx) => (
            <div
              key={item.id}
              className="flex items-center gap-2 rounded-md border border-border-subtle bg-bg-base/80 px-2.5 py-1.5 text-xs"
            >
              <span className="shrink-0 font-mono text-[10px] text-text-tertiary">#{idx + 1}</span>
              {editingId === item.id ? (
                <input
                  type="text"
                  aria-label="Edit queued prompt"
                  value={draft}
                  autoFocus
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => {
                    if (draft.trim()) onEdit(item.id, draft.trim());
                    setEditingId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (draft.trim()) onEdit(item.id, draft.trim());
                      setEditingId(null);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setEditingId(null);
                    }
                  }}
                  className="min-w-0 flex-1 rounded border border-accent/60 bg-bg-surface px-1.5 py-0.5 text-xs text-text-primary focus:outline-none"
                />
              ) : (
                <span className="min-w-0 flex-1 truncate text-text-primary" title={item.displayText}>
                  {item.displayText}
                </span>
              )}
              <div className="flex shrink-0 items-center gap-1">
                {canPromoteSteer && (
                  <button
                    type="button"
                    onClick={() => onPromoteSteer(item)}
                    className="flex items-center gap-1 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent hover:bg-accent/25"
                    title="Promote to immediate turn/steer"
                  >
                    <CornerDownRight className="h-2.5 w-2.5" />
                    Steer now
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setDraft(item.displayText);
                    setEditingId(item.id);
                  }}
                  className="rounded p-1 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary"
                  title="Edit queued prompt"
                  aria-label={`Edit queued prompt ${idx + 1}`}
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onRemove(item.id)}
                  className="rounded p-1 text-text-tertiary hover:bg-bg-elevated hover:text-danger"
                  title="Remove queued prompt"
                  aria-label={`Remove queued prompt ${idx + 1}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── In-Thread Search & Jump Bar ───────────────────────────────────────

export function ThreadSearchBar({
  open,
  query,
  matchCount,
  activeMatchIndex,
  onQueryChange,
  onPrev,
  onNext,
  onClose,
}: {
  open: boolean;
  query: string;
  matchCount: number;
  activeMatchIndex: number;
  onQueryChange: (q: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [open]);

  if (!open) return null;

  return (
    <div className="shrink-0 border-b border-border-subtle bg-bg-surface/95 px-4 py-2">
      <div className="mx-auto flex max-w-3xl items-center gap-2 text-xs">
        <Search className="h-3.5 w-3.5 shrink-0 text-text-tertiary" />
        <input
          ref={inputRef}
          type="text"
          aria-label="Search in conversation"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            } else if (e.key === "Enter" && e.shiftKey) {
              e.preventDefault();
              onPrev();
            } else if (e.key === "Enter") {
              e.preventDefault();
              onNext();
            }
          }}
          placeholder="Search messages, commands, diffs..."
          className="min-w-0 flex-1 bg-transparent text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none"
        />
        <span className="shrink-0 font-mono text-[11px] text-text-tertiary">
          {query.trim()
            ? matchCount > 0
              ? `${activeMatchIndex + 1} / ${matchCount}`
              : "0 / 0"
            : ""}
        </span>
        <button
          type="button"
          onClick={onPrev}
          disabled={matchCount === 0}
          className="rounded p-1 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary disabled:opacity-30"
          aria-label="Previous match"
        >
          <ChevronUp className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onNext}
          disabled={matchCount === 0}
          className="rounded p-1 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary disabled:opacity-30"
          aria-label="Next match"
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary"
          aria-label="Close search"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

// ── P3-2: Hook Execution & Guardian Auto-Review Telemetry Strip ──────

export function TurnTelemetryStrip({
  hookRuns,
  guardianReviews,
  strictReviewRequired,
}: {
  hookRuns: HookRunView[];
  guardianReviews: GuardianReviewView[];
  strictReviewRequired: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  if (hookRuns.length === 0 && guardianReviews.length === 0 && !strictReviewRequired) {
    return null;
  }

  const runningHooks = hookRuns.filter((h) => h.status === "running").length;
  const failedHooks = hookRuns.filter((h) => h.status === "failed" || h.status === "blocked").length;
  const activeReviews = guardianReviews.filter((r) => r.status === "inProgress").length;
  const deniedReviews = guardianReviews.filter((r) => r.status === "denied").length;

  return (
    <div
      role="status"
      aria-label="Execution telemetry"
      className="border-b border-border-subtle bg-bg-surface/60 px-4 py-1.5 text-xs"
    >
      <div className="mx-auto max-w-3xl space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {strictReviewRequired && (
              <span className="inline-flex items-center gap-1 rounded bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning">
                <Shield className="h-3 w-3" />
                Strict Guardian Review
              </span>
            )}
            {hookRuns.length > 0 && (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-mono",
                  failedHooks > 0
                    ? "bg-danger/15 text-danger"
                    : runningHooks > 0
                      ? "bg-accent/15 text-accent"
                      : "bg-bg-elevated text-text-secondary",
                )}
              >
                {runningHooks > 0 ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Webhook className="h-3 w-3" />
                )}
                Hooks: {hookRuns.length}
                {runningHooks > 0 ? ` (${runningHooks} running)` : ""}
                {failedHooks > 0 ? ` · ${failedHooks} failed` : ""}
              </span>
            )}
            {guardianReviews.length > 0 && (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-mono",
                  deniedReviews > 0
                    ? "bg-danger/15 text-danger"
                    : activeReviews > 0
                      ? "bg-info/15 text-info"
                      : "bg-success/15 text-success",
                )}
              >
                {activeReviews > 0 ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Shield className="h-3 w-3" />
                )}
                Guardian: {guardianReviews.length}
                {activeReviews > 0 ? ` (${activeReviews} reviewing)` : ""}
                {deniedReviews > 0 ? ` · ${deniedReviews} denied` : ""}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="text-[10px] text-text-tertiary hover:text-text-primary"
          >
            {expanded ? "Hide details" : "Details"}
          </button>
        </div>

        {expanded && (
          <div className="space-y-1 border-t border-border-subtle/70 pt-1.5 text-[11px]">
            {hookRuns.map((hook) => (
              <div
                key={hook.id}
                className="flex items-center justify-between gap-2 rounded bg-bg-base/70 px-2 py-1"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  {hook.status === "running" ? (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin text-accent" />
                  ) : hook.status === "completed" ? (
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-success" />
                  ) : (
                    <XCircle className="h-3 w-3 shrink-0 text-danger" />
                  )}
                  <span className="font-mono text-text-primary">{hook.eventName}</span>
                  {(hook.statusMessage || hook.outputSummary) && (
                    <span className="truncate text-text-tertiary">
                      — {hook.statusMessage || hook.outputSummary}
                    </span>
                  )}
                </div>
                <span className="shrink-0 font-mono text-[10px] text-text-tertiary">
                  {hook.durationMs !== null ? `${hook.durationMs}ms` : hook.status}
                </span>
              </div>
            ))}
            {guardianReviews.map((review) => (
              <div
                key={review.reviewId}
                className="flex items-center justify-between gap-2 rounded bg-bg-base/70 px-2 py-1"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <Shield
                    className={cn(
                      "h-3 w-3 shrink-0",
                      review.status === "denied"
                        ? "text-danger"
                        : review.status === "approved"
                          ? "text-success"
                          : "text-info",
                    )}
                  />
                  <span className="truncate font-mono text-text-primary">{review.actionLabel}</span>
                  {review.rationale && (
                    <span className="truncate text-text-tertiary">— {review.rationale}</span>
                  )}
                </div>
                <span className="shrink-0 font-mono text-[10px] text-text-tertiary">
                  {review.riskLevel ? `${review.riskLevel} · ` : ""}
                  {review.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── P3-3: Next-Step Prediction Capsule ────────────────────────────────

export function PredictionCapsule({
  prediction,
  onAccept,
  onDismiss,
}: {
  prediction: ThreadPredictionState | null;
  onAccept: (text: string) => void;
  onDismiss: () => void;
}) {
  if (!prediction?.text) return null;
  return (
    <div className="border-t border-border-subtle/70 bg-bg-surface/60 px-4 py-1.5">
      <div className="mx-auto flex max-w-3xl items-center gap-2 text-xs">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
        <button
          type="button"
          onClick={() => onAccept(prediction.text)}
          className="min-w-0 flex-1 truncate rounded-md border border-accent/25 bg-accent/5 px-2.5 py-1 text-left text-text-secondary hover:border-accent/50 hover:text-text-primary transition-colors"
          title="Insert suggested follow-up into composer"
        >
          <span className="mr-1.5 text-[10px] font-medium uppercase tracking-wide text-accent">
            Next
          </span>
          {prediction.text}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded p-1 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary"
          aria-label="Dismiss prediction"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

// ── P5-3: DeepSeek-Harness Style Context Overflow Recovery Bar ────────

export function ContextOverflowBanner({
  message,
  compacting,
  forking,
  turnActive,
  onCompact,
  onFork,
  onDismiss,
}: {
  message: string;
  compacting: boolean;
  forking: boolean;
  turnActive: boolean;
  onCompact: () => void;
  onFork: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      aria-label="Context window overflow"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-danger/40 bg-danger/15 px-4 py-2 text-xs text-danger"
    >
      <div className="flex min-w-0 items-center gap-2">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">
          <strong>Context overflow:</strong> {message}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onCompact}
          disabled={compacting || turnActive}
          className="flex items-center gap-1 rounded bg-bg-surface/90 px-2 py-0.5 text-[11px] text-text-primary hover:bg-bg-elevated disabled:opacity-40"
        >
          <Minimize2 className="h-3 w-3" />
          {compacting ? "Compacting..." : "Compact & recover"}
        </button>
        <button
          type="button"
          onClick={onFork}
          disabled={forking}
          className="flex items-center gap-1 rounded bg-bg-surface/90 px-2 py-0.5 text-[11px] text-text-primary hover:bg-bg-elevated disabled:opacity-40"
        >
          <GitFork className="h-3 w-3" />
          Fork
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded p-0.5 hover:bg-bg-elevated"
          aria-label="Dismiss context overflow notice"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}
