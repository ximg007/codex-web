import { memo, useState, useCallback, useMemo } from "react";
import {
  ChevronRight,
  Terminal,
  FileCode,
  Brain,
  ListChecks,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertCircle,
  User,
  Bot,
  Plus,
  Minus,
  Pencil,
  Copy,
  Check,
  Clipboard,
  Globe,
  Wrench,
  Users,
  Minimize2,
  Image as ImageIcon,
  ShieldCheck,
  HelpCircle,
  FileDiff,
  ArrowRight,
  Sparkles,
  GitFork,
  RotateCcw,
  FileText,
} from "lucide-react";
import { cn, formatDuration } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { McpElicitationCard } from "@/components/McpElicitationCard";
import type {
  CommandExecutionApprovalDecision,
  CommandExecutionRequestApprovalParams,
  FileChangeApprovalDecision,
  FileChangeRequestApprovalParams,
  FileUpdateChange,
  PatchChangeKind,
  PendingServerRequest,
  PermissionsRequestApprovalParams,
  ThreadItem,
  ToolRequestUserInputParams,
  ToolRequestUserInputResponse,
  TurnPlanStep,
} from "@/lib/types";

// ── Message bubble ───────────────────────────────────────────────────

export const MessageItem = memo(function MessageItem({
  role,
  text,
  streaming = false,
  attachments = [],
  onForkHere,
  onRevertBefore,
  onContextMenu,
}: {
  role: "user" | "assistant";
  text: string;
  streaming?: boolean;
  attachments?: Array<{
    kind: "mention" | "skill" | "image" | "file";
    label: string;
    url?: string;
    path?: string;
  }>;
  onForkHere?: () => void;
  onRevertBefore?: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLDivElement>) => void;
}) {
  const isUser = role === "user";
  const [copied, setCopied] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [text]);

  const handleCopyMarkdown = useCallback(() => {
    const prefix = isUser ? "User" : "Assistant";
    navigator.clipboard.writeText(`**${prefix}:**\n\n${text}`).then(() => {
      setCopiedMd(true);
      setTimeout(() => setCopiedMd(false), 2000);
    });
  }, [isUser, text]);

  return (
    <div className="group fade-in py-2">
      <div className={cn("flex gap-3", isUser && "flex-row-reverse")}>
        <div
          className={cn(
            "flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-xs font-medium",
            isUser
              ? "bg-accent/15 text-accent"
              : "bg-bg-elevated text-accent",
          )}
        >
          {isUser ? <User className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
        </div>
        <div className={cn("min-w-0 max-w-[85%]", isUser && "flex flex-col items-end")}>
          {/* Copy actions (hover) */}
          <div className={cn("mb-0.5 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100", isUser ? "flex-row-reverse" : "")}>
            <button
              onClick={handleCopy}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-text-primary hover:bg-bg-elevated transition-colors"
              title="Copy message"
            >
              {copied ? (
                <>
                  <Check className="h-2.5 w-2.5 text-success" />
                  <span className="text-success">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-2.5 w-2.5" />
                  <span>Copy</span>
                </>
              )}
            </button>
            <button
              onClick={handleCopyMarkdown}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-text-primary hover:bg-bg-elevated transition-colors"
              title="Copy as Markdown (with role)"
            >
              {copiedMd ? (
                <>
                  <Check className="h-2.5 w-2.5 text-success" />
                  <span className="text-success">Copied</span>
                </>
              ) : (
                <>
                  <Clipboard className="h-2.5 w-2.5" />
                  <span>Markdown</span>
                </>
              )}
            </button>
            {onForkHere && !streaming && (
              <button
                type="button"
                onClick={onForkHere}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-accent hover:bg-bg-elevated transition-colors"
                title="Fork a new branch from this turn"
              >
                <GitFork className="h-2.5 w-2.5" />
                <span>Branch</span>
              </button>
            )}
            {onRevertBefore && !streaming && (
              <button
                type="button"
                onClick={onRevertBefore}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-warning hover:bg-bg-elevated transition-colors"
                title="Revert conversation history to before this turn"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                <span>Revert</span>
              </button>
            )}
          </div>
          <div
            onContextMenu={onContextMenu}
            className={cn(
              "min-w-0 rounded-lg px-3.5 py-2.5 text-sm leading-relaxed",
              isUser
                ? "bg-accent/10 text-text-primary"
                : "bg-bg-surface text-text-primary",
            )}
          >
            {isUser && attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {attachments.map((att, idx) =>
                  att.kind === "image" && att.url ? (
                    <img
                      key={`img-${idx}`}
                      src={att.url}
                      alt={att.label}
                      className="max-h-36 max-w-[220px] rounded border border-border-subtle object-contain"
                    />
                  ) : (
                    <span
                      key={`chip-${idx}`}
                      title={att.path || att.label}
                      className="inline-flex items-center gap-1 rounded border border-border-subtle bg-bg-elevated/80 px-1.5 py-0.5 font-mono text-[11px] text-text-secondary"
                    >
                      {att.kind === "skill" ? (
                        <Sparkles className="h-2.5 w-2.5 text-accent" />
                      ) : att.kind === "image" ? (
                        <ImageIcon className="h-2.5 w-2.5 text-info" />
                      ) : att.kind === "file" ? (
                        <FileText className="h-2.5 w-2.5 text-accent" />
                      ) : (
                        <FileCode className="h-2.5 w-2.5 text-info" />
                      )}
                      <span>{att.label}</span>
                    </span>
                  ),
                )}
              </div>
            )}
            {isUser ? (
              text || attachments.length === 0 ? (
                <p className="whitespace-pre-wrap break-words">{text}</p>
              ) : null
            ) : (
              <MarkdownRenderer
                content={text}
                streaming={streaming}
                className={cn(streaming && !text.endsWith("\n") && "blink-cursor")}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

// ── Reasoning ─────────────────────────────────────────────────────────

export const ReasoningItem = memo(function ReasoningItem({
  summary,
  content = [],
  streaming = false,
  durationMs = null,
}: {
  summary: string[];
  content?: string[];
  streaming?: boolean;
  durationMs?: number | null;
}) {
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const expanded = manualExpanded ?? streaming;
  const hasSummary = summary.some((line) => line.trim().length > 0);
  const hasContent = content.some((line) => line.trim().length > 0);
  if (!hasSummary && !hasContent && !streaming) return null;

  return (
    <div className="fade-in py-1">
      <button
        onClick={() => setManualExpanded(!expanded)}
        className="flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
      >
        <div
          className={cn(
            "flex h-5 w-5 items-center justify-center rounded transition-colors",
            expanded || streaming ? "bg-accent/15 text-accent" : "text-text-tertiary",
          )}
        >
          {streaming ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Brain className="h-3 w-3" />
          )}
        </div>
        <span>{streaming ? "Thinking..." : "Reasoning"}</span>
        {durationMs !== null && durationMs > 0 && !streaming && (
          <span className="font-mono text-[10px] text-text-tertiary">
            {formatDuration(durationMs)}
          </span>
        )}
        <ChevronRight
          className={cn("h-3 w-3 transition-transform duration-200", expanded && "rotate-90")}
        />
      </button>
      {expanded && (
        <div className="ml-6 mt-1.5 space-y-2 border-l border-border-subtle pl-3 text-xs text-text-secondary">
          {summary.map((entry, idx) =>
            entry.trim() ? (
              <div key={`summary-${idx}`} className="leading-relaxed">
                <MarkdownRenderer content={entry} streaming={streaming} className="text-xs text-text-secondary" />
              </div>
            ) : null,
          )}
          {content.map((entry, idx) =>
            entry.trim() ? (
              <pre
                key={`content-${idx}`}
                className="overflow-x-auto whitespace-pre-wrap rounded border border-border-subtle bg-bg-base/70 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-text-tertiary"
              >
                {entry}
              </pre>
            ) : null,
          )}
        </div>
      )}
    </div>
  );
});

// ── Plan ──────────────────────────────────────────────────────────────

export const PlanItem = memo(function PlanItem({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="fade-in py-1">
      <button
        onClick={() => setExpanded((p) => !p)}
        className="flex items-center gap-1.5 text-xs text-info hover:text-text-secondary"
      >
        <ListChecks className="h-3 w-3" />
        <span>{streaming ? "Planning..." : "Plan"}</span>
        <ChevronRight className={cn("h-3 w-3 transition-transform", expanded && "rotate-90")} />
      </button>
      {(expanded || streaming) && (
        <div className="ml-4 mt-1 border-l border-border-subtle pl-3 text-xs text-text-secondary">
          <MarkdownRenderer content={text} streaming={streaming} className="text-xs text-text-secondary" />
        </div>
      )}
    </div>
  );
});

// ── Live Turn Plan Strip ──────────────────────────────────────────────

export const TurnPlanStrip = memo(function TurnPlanStrip({
  explanation,
  plan,
}: {
  explanation: string | null;
  plan: TurnPlanStep[];
}) {
  const [collapsed, setCollapsed] = useState(false);
  if (!plan.length) return null;
  const completedCount = plan.filter((entry) => entry.status === "completed").length;

  return (
    <div className="rounded-lg border border-border-subtle bg-bg-surface/90 px-3 py-2 text-xs">
      <button
        onClick={() => setCollapsed((prev) => !prev)}
        className="flex w-full items-center gap-2 text-left"
      >
        <ListChecks className="h-3.5 w-3.5 shrink-0 text-info" />
        <span className="font-medium text-text-primary">
          Plan ({completedCount}/{plan.length})
        </span>
        {explanation && (
          <span className="truncate text-[11px] text-text-tertiary">{explanation}</span>
        )}
        <ChevronRight
          className={cn(
            "ml-auto h-3 w-3 shrink-0 text-text-tertiary transition-transform",
            !collapsed && "rotate-90",
          )}
        />
      </button>
      {!collapsed && (
        <ul className="mt-2 space-y-1 border-t border-border-subtle pt-2">
          {plan.map((step, idx) => (
            <li key={idx} className="flex items-start gap-2 text-[11px]">
              {step.status === "completed" ? (
                <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-success" />
              ) : step.status === "inProgress" ? (
                <Loader2 className="mt-0.5 h-3 w-3 shrink-0 animate-spin text-accent" />
              ) : (
                <span className="mt-1 h-2 w-2 shrink-0 rounded-full border border-text-tertiary" />
              )}
              <span
                className={cn(
                  step.status === "completed"
                    ? "text-text-tertiary line-through"
                    : step.status === "inProgress"
                      ? "text-text-primary font-medium"
                      : "text-text-secondary",
                )}
              >
                {step.step}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});

// ── Command execution ────────────────────────────────────────────────

const STATUS_BADGE: Record<string, { label: string; className: string }> = {
  completed: { label: "Completed", className: "bg-success/15 text-success" },
  failed: { label: "Failed", className: "bg-danger/15 text-danger" },
  declined: { label: "Declined", className: "bg-danger/15 text-danger" },
  inProgress: { label: "Running", className: "bg-warning/15 text-warning" },
  pending: { label: "Pending", className: "bg-text-tertiary/15 text-text-tertiary" },
  interrupted: { label: "Interrupted", className: "bg-warning/15 text-warning" },
};

export const CommandItem = memo(function CommandItem({
  item,
  liveOutput,
}: {
  item: Extract<ThreadItem, { type: "commandExecution" }>;
  liveOutput?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const outputText = liveOutput ?? item.aggregatedOutput ?? "";
  const isRunning = item.status === "inProgress";

  const actionSummary = useMemo(() => {
    if (!item.commandActions?.length) return null;
    const labels = item.commandActions
      .map((action) => {
        if (action.type === "read") return `read ${action.name}`;
        if (action.type === "search") return `search ${action.query ?? ""}`.trim();
        if (action.type === "listFiles") return `list ${action.path ?? "."}`;
        return null;
      })
      .filter((label): label is string => Boolean(label));
    return labels.length ? labels.slice(0, 3).join(" · ") : null;
  }, [item.commandActions]);

  const statusIcon = (() => {
    switch (item.status) {
      case "completed":
        return item.exitCode === 0 || item.exitCode === null ? (
          <CheckCircle2 className="h-3.5 w-3.5 text-success" />
        ) : (
          <XCircle className="h-3.5 w-3.5 text-danger" />
        );
      case "failed":
      case "declined":
        return <XCircle className="h-3.5 w-3.5 text-danger" />;
      case "inProgress":
        return <Loader2 className="h-3.5 w-3.5 animate-spin text-warning" />;
      default:
        return <AlertCircle className="h-3.5 w-3.5 text-text-tertiary" />;
    }
  })();

  const badge = STATUS_BADGE[item.status] ?? STATUS_BADGE.pending;

  return (
    <div className="fade-in py-1.5">
      <button
        onClick={() => setExpanded((p) => !p)}
        className="w-full rounded-lg border border-border-subtle bg-bg-surface px-3 py-2.5 text-left hover:border-border-default hover:bg-bg-elevated/50 transition-all duration-150"
      >
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent/10">
            <Terminal className="h-3.5 w-3.5 text-accent" />
          </div>
          <code className="flex-1 truncate font-mono text-xs text-text-primary">
            {item.command}
          </code>
          {statusIcon}
          <ChevronRight className={cn("h-3 w-3 text-text-tertiary transition-transform duration-200", expanded && "rotate-90")} />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium", badge.className)}>
            {badge.label}
          </span>
          {item.exitCode !== null && (
            <span className="text-[10px] text-text-tertiary font-mono">
              exit: {item.exitCode}
            </span>
          )}
          {item.durationMs !== null && (
            <span className="text-[10px] text-text-tertiary">
              {formatDuration(item.durationMs)}
            </span>
          )}
          {actionSummary && (
            <span className="truncate text-[10px] text-text-tertiary">{actionSummary}</span>
          )}
        </div>
      </button>
      {(expanded || (isRunning && outputText.length > 0)) && outputText && (
        <div className="mt-1.5 ml-8">
          <pre className="max-h-64 overflow-auto rounded-md border border-border-subtle bg-bg-base p-3 font-mono text-xs text-text-secondary whitespace-pre-wrap break-words">
            {isRunning && !expanded && outputText.length > 1600
              ? `...\n${outputText.slice(-1600)}`
              : outputText}
          </pre>
        </div>
      )}
    </div>
  );
});

// ── Unified Diff viewer ───────────────────────────────────────────────

function countDiffLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

export const UnifiedDiffView = memo(function UnifiedDiffView({ diff }: { diff: string }) {
  const lines = useMemo(() => diff.split("\n"), [diff]);
  return (
    <pre className="max-h-72 overflow-auto rounded-md border border-border-subtle bg-bg-base p-2 font-mono text-[11px] leading-relaxed">
      {lines.map((line, idx) => {
        const lineClass =
          line.startsWith("+") && !line.startsWith("+++")
            ? "bg-success/10 text-success"
            : line.startsWith("-") && !line.startsWith("---")
              ? "bg-danger/10 text-danger"
              : line.startsWith("@@")
                ? "text-info"
                : "text-text-secondary";
        return (
          <div key={idx} className={cn("px-1.5 whitespace-pre", lineClass)}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
});

// ── File changes ──────────────────────────────────────────────────────

const CHANGE_KIND_CONFIG: Record<string, { icon: typeof Plus; label: string; className: string }> = {
  add: { icon: Plus, label: "Add", className: "text-success" },
  create: { icon: Plus, label: "Create", className: "text-success" },
  delete: { icon: Minus, label: "Delete", className: "text-danger" },
  remove: { icon: Minus, label: "Remove", className: "text-danger" },
  update: { icon: Pencil, label: "Update", className: "text-info" },
  edit: { icon: Pencil, label: "Edit", className: "text-info" },
  modify: { icon: Pencil, label: "Modify", className: "text-info" },
};

export type CompatibleFileChange =
  | FileUpdateChange
  | { path: string; kind?: PatchChangeKind; changeKind?: string; diff?: string };

function resolveChangeMeta(change: CompatibleFileChange): {
  kindType: string;
  movePath: string | null;
  diff: string;
} {
  if ("kind" in change && change.kind && typeof change.kind === "object") {
    return {
      kindType: change.kind.type,
      movePath: change.kind.type === "update" ? change.kind.move_path : null,
      diff: typeof change.diff === "string" ? change.diff : "",
    };
  }
  return {
    kindType: ("changeKind" in change && change.changeKind) || "update",
    movePath: null,
    diff: "diff" in change && typeof change.diff === "string" ? change.diff : "",
  };
}

export const FileChangeItem = memo(function FileChangeItem({
  changes,
  status,
}: {
  changes: CompatibleFileChange[];
  status: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [openDiffs, setOpenDiffs] = useState<Record<number, boolean>>({});
  if (!changes.length) return null;

  const totals = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const entry of changes) {
      const { diff } = resolveChangeMeta(entry);
      if (diff) {
        const stats = countDiffLines(diff);
        added += stats.added;
        removed += stats.removed;
      }
    }
    return { added, removed };
  }, [changes]);

  return (
    <div className="fade-in py-1.5">
      <button
        onClick={() => setExpanded((p) => !p)}
        className="w-full rounded-lg border border-border-subtle bg-bg-surface px-3 py-2.5 text-left hover:border-border-default hover:bg-bg-elevated/50 transition-all duration-150"
      >
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-info/10">
            <FileCode className="h-3.5 w-3.5 text-info" />
          </div>
          <span className="text-xs text-text-primary font-medium">
            {changes.length} file{changes.length > 1 ? "s" : ""} changed
          </span>
          <span className="text-[10px] text-text-tertiary">({status})</span>
          {(totals.added > 0 || totals.removed > 0) && (
            <span className="flex items-center gap-1 font-mono text-[10px]">
              {totals.added > 0 && <span className="text-success">+{totals.added}</span>}
              {totals.removed > 0 && <span className="text-danger">-{totals.removed}</span>}
            </span>
          )}
          <ChevronRight className={cn("ml-auto h-3 w-3 text-text-tertiary transition-transform duration-200", expanded && "rotate-90")} />
        </div>
      </button>
      {expanded && (
        <div className="mt-1.5 ml-8 space-y-1.5">
          {changes.map((entry, idx) => {
            const { kindType, movePath, diff } = resolveChangeMeta(entry);
            const config = CHANGE_KIND_CONFIG[kindType];
            const Icon = config?.icon ?? Pencil;
            const stats = diff ? countDiffLines(diff) : null;
            const diffOpen = Boolean(openDiffs[idx]);
            return (
              <div key={idx} className="space-y-1">
                <div className="flex items-center gap-2 rounded-md border border-border-subtle bg-bg-surface px-3 py-1.5 font-mono text-xs">
                  {config ? (
                    <Icon className={cn("h-3.5 w-3.5 shrink-0", config.className)} />
                  ) : (
                    <span className="rounded bg-text-tertiary/15 px-1 py-0.5 text-[10px] font-medium uppercase text-text-tertiary">
                      {kindType}
                    </span>
                  )}
                  <span className="truncate text-text-secondary">
                    {entry.path}
                    {movePath ? (
                      <span className="inline-flex items-center gap-1 text-text-tertiary">
                        <ArrowRight className="mx-1 inline h-3 w-3" />
                        {movePath}
                      </span>
                    ) : null}
                  </span>
                  {stats && (stats.added > 0 || stats.removed > 0) && (
                    <span className="ml-auto flex shrink-0 items-center gap-1 text-[10px]">
                      {stats.added > 0 && <span className="text-success">+{stats.added}</span>}
                      {stats.removed > 0 && <span className="text-danger">-{stats.removed}</span>}
                    </span>
                  )}
                  {diff && (
                    <button
                      onClick={() => setOpenDiffs((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                      className="flex shrink-0 items-center gap-1 rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-text-primary"
                    >
                      <FileDiff className="h-3 w-3" />
                      {diffOpen ? "Hide diff" : "Diff"}
                    </button>
                  )}
                </div>
                {diffOpen && diff && <UnifiedDiffView diff={diff} />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

// ── Additional v2 ThreadItems (zero silent drops) ─────────────────────

export const McpToolCallItem = memo(function McpToolCallItem({
  item,
  progress = [],
}: {
  item: Extract<ThreadItem, { type: "mcpToolCall" }>;
  progress?: string[];
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="fade-in py-1.5">
      <button
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full rounded-lg border border-border-subtle bg-bg-surface px-3 py-2 text-left hover:border-border-default transition-colors"
      >
        <div className="flex items-center gap-2">
          <Wrench className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span className="font-mono text-xs text-text-primary truncate">
            {item.server}/{item.tool}
          </span>
          <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-tertiary">
            {item.status}
          </span>
          {item.durationMs !== null && (
            <span className="text-[10px] text-text-tertiary">{formatDuration(item.durationMs)}</span>
          )}
          <ChevronRight className={cn("ml-auto h-3 w-3 text-text-tertiary transition-transform", expanded && "rotate-90")} />
        </div>
        {progress.length > 0 && item.status === "inProgress" && (
          <p className="mt-1 truncate text-[11px] text-text-tertiary">
            {progress[progress.length - 1]}
          </p>
        )}
      </button>
      {expanded && (
        <div className="mt-1.5 ml-8 space-y-2 text-xs">
          <pre className="max-h-40 overflow-auto rounded border border-border-subtle bg-bg-base p-2 font-mono text-[11px] text-text-secondary">
            {JSON.stringify(item.arguments, null, 2)}
          </pre>
          {item.error && (
            <div className="rounded border border-danger/30 bg-danger/10 p-2 text-danger">
              {item.error.message}
            </div>
          )}
          {item.result && (
            <pre className="max-h-48 overflow-auto rounded border border-border-subtle bg-bg-base p-2 font-mono text-[11px] text-text-secondary">
              {JSON.stringify(item.result, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
});

export const WebSearchThreadItem = memo(function WebSearchThreadItem({
  item,
}: {
  item: Extract<ThreadItem, { type: "webSearch" }>;
}) {
  return (
    <div className="fade-in flex items-center gap-2 rounded-lg border border-border-subtle bg-bg-surface px-3 py-2 text-xs">
      <Globe className="h-3.5 w-3.5 shrink-0 text-info" />
      <span className="text-text-tertiary">Web search:</span>
      <span className="truncate font-mono text-text-primary">{item.query}</span>
    </div>
  );
});

export const CollabAgentItem = memo(function CollabAgentItem({
  item,
}: {
  item: Extract<ThreadItem, { type: "collabAgentToolCall" }>;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="fade-in py-1.5">
      <button
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full rounded-lg border border-border-subtle bg-bg-surface px-3 py-2 text-left hover:border-border-default"
      >
        <div className="flex items-center gap-2 text-xs">
          <Users className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span className="font-mono text-text-primary">{item.tool}</span>
          <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-tertiary">
            {item.status}
          </span>
          {item.model && (
            <span className="font-mono text-[10px] text-text-tertiary">{item.model}</span>
          )}
          <ChevronRight className={cn("ml-auto h-3 w-3 text-text-tertiary transition-transform", expanded && "rotate-90")} />
        </div>
      </button>
      {expanded && item.prompt && (
        <div className="mt-1.5 ml-8 rounded border border-border-subtle bg-bg-base p-2.5 text-xs text-text-secondary whitespace-pre-wrap">
          {item.prompt}
        </div>
      )}
    </div>
  );
});

export const ContextCompactionItem = memo(function ContextCompactionItem() {
  return (
    <div className="fade-in my-2 flex items-center gap-2 text-xs text-text-tertiary">
      <div className="h-px flex-1 bg-border-subtle" />
      <Minimize2 className="h-3 w-3 text-accent" />
      <span>Context compacted</span>
      <div className="h-px flex-1 bg-border-subtle" />
    </div>
  );
});

export const GenericThreadItem = memo(function GenericThreadItem({
  item,
}: {
  item: ThreadItem;
}) {
  const [expanded, setExpanded] = useState(false);

  if (item.type === "subAgentActivity") {
    return (
      <div className="fade-in flex items-center gap-2 rounded-md border border-border-subtle bg-bg-surface/60 px-3 py-1.5 text-xs text-text-secondary">
        <Sparkles className="h-3.5 w-3.5 text-accent" />
        <span>Sub-agent</span>
        <span className="font-mono text-text-primary">{item.agentPath}</span>
        {item.model && <span className="text-[10px] text-text-tertiary">({item.model})</span>}
      </div>
    );
  }

  if (item.type === "imageView") {
    return (
      <div className="fade-in flex items-center gap-2 rounded-md border border-border-subtle bg-bg-surface px-3 py-1.5 text-xs text-text-secondary">
        <ImageIcon className="h-3.5 w-3.5 text-info" />
        <span className="truncate font-mono">{item.path}</span>
      </div>
    );
  }

  if (item.type === "enteredReviewMode" || item.type === "exitedReviewMode") {
    return (
      <div className="fade-in flex items-center gap-2 rounded-md border border-border-subtle bg-bg-surface px-3 py-1.5 text-xs text-text-secondary">
        <ShieldCheck className="h-3.5 w-3.5 text-info" />
        <span>
          {item.type === "enteredReviewMode" ? "Entered review mode" : "Exited review mode"}:{" "}
          {item.review}
        </span>
      </div>
    );
  }

  return (
    <div className="fade-in py-1">
      <button
        onClick={() => setExpanded((prev) => !prev)}
        className="flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary"
      >
        <AlertCircle className="h-3 w-3" />
        <span className="font-mono">{item.type}</span>
        <ChevronRight className={cn("h-3 w-3 transition-transform", expanded && "rotate-90")} />
      </button>
      {expanded && (
        <pre className="ml-5 mt-1 max-h-48 overflow-auto rounded border border-border-subtle bg-bg-base p-2 font-mono text-[11px] text-text-secondary">
          {JSON.stringify(item, null, 2)}
        </pre>
      )}
    </div>
  );
});

// ── Server Request / Approval & User Input cards ──────────────────────

export type PendingApproval = PendingServerRequest;

export function ServerRequestCard({
  request,
  onRespond,
}: {
  request: PendingServerRequest;
  onRespond: (req: PendingServerRequest, result: unknown) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});

  if (request.method === "mcpServer/elicitation/request") {
    return <McpElicitationCard request={request} onRespond={onRespond} />;
  }

  if (request.method === "item/tool/requestUserInput") {
    const params = request.params as ToolRequestUserInputParams;
    const questions = params?.questions ?? [];

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      const response: ToolRequestUserInputResponse = {
        answers: Object.fromEntries(
          questions.map((question) => [
            question.id,
            { answers: answers[question.id] ? [answers[question.id]] : [] },
          ]),
        ),
      };
      onRespond(request, response);
    };

    return (
      <form
        onSubmit={handleSubmit}
        className="fade-in my-2 rounded-lg border border-info/30 bg-info/5 p-3.5 space-y-3"
      >
        <div className="flex items-center gap-2">
          <HelpCircle className="h-4 w-4 text-info" />
          <span className="text-sm font-medium text-text-primary">Input requested</span>
        </div>
        {questions.map((question) => (
          <div key={question.id} className="space-y-1.5">
            <div className="text-xs font-medium text-text-primary">{question.header}</div>
            <p className="text-xs text-text-secondary">{question.question}</p>
            {question.options && question.options.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {question.options.map((opt) => {
                  const selected = answers[question.id] === opt.label;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() =>
                        setAnswers((prev) => ({ ...prev, [question.id]: opt.label }))
                      }
                      className={cn(
                        "rounded-md border px-2.5 py-1 text-left text-xs transition-colors",
                        selected
                          ? "border-accent bg-accent/20 text-accent"
                          : "border-border-default bg-bg-surface text-text-secondary hover:text-text-primary",
                      )}
                      title={opt.description}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}
            {(!question.options || question.options.length === 0 || question.isOther) && (
              <input
                type={question.isSecret ? "password" : "text"}
                value={answers[question.id] ?? ""}
                onChange={(e) =>
                  setAnswers((prev) => ({ ...prev, [question.id]: e.target.value }))
                }
                placeholder="Type your answer..."
                className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary focus:border-accent/50 focus:outline-none"
              />
            )}
          </div>
        ))}
        <div className="flex justify-end">
          <button
            type="submit"
            className="rounded-md bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30"
          >
            Submit response
          </button>
        </div>
      </form>
    );
  }

  if (request.method === "item/permissions/requestApproval") {
    const params = request.params as PermissionsRequestApprovalParams;
    return (
      <div className="fade-in my-2 rounded-lg border border-warning/30 bg-warning/5 p-3">
        <div className="mb-2 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-warning" />
          <span className="text-sm font-medium text-text-primary">Permissions approval</span>
        </div>
        {params.reason && <p className="mb-2 text-xs text-text-secondary">{params.reason}</p>}
        <pre className="mb-3 max-h-36 overflow-auto rounded-md bg-bg-base p-2 font-mono text-xs text-text-secondary">
          {JSON.stringify(params.permissions, null, 2)}
        </pre>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() =>
              onRespond(request, { permissions: params.permissions, scope: "turn" })
            }
            className="rounded-md bg-success/20 px-3 py-1.5 text-xs font-medium text-success hover:bg-success/30"
          >
            Allow this turn
          </button>
          <button
            onClick={() =>
              onRespond(request, { permissions: params.permissions, scope: "session" })
            }
            className="rounded-md bg-info/20 px-3 py-1.5 text-xs font-medium text-info hover:bg-info/30"
          >
            Allow for session
          </button>
          <button
            onClick={() => onRespond(request, { permissions: {}, scope: "turn" })}
            className="rounded-md bg-danger/20 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/30"
          >
            Decline
          </button>
        </div>
      </div>
    );
  }

  const isCommand =
    request.method === "item/commandExecution/requestApproval" ||
    request.method === "execCommandApproval";
  const isFileChange =
    request.method === "item/fileChange/requestApproval" ||
    request.method === "applyPatchApproval";

  if (isCommand) {
    const params = (request.params ?? {}) as Partial<CommandExecutionRequestApprovalParams> & {
      params?: { command?: string };
    };
    const command = params.command ?? params.params?.command ?? "";
    const sendDecision = (decision: CommandExecutionApprovalDecision) => {
      onRespond(request, { decision });
    };

    return (
      <div className="fade-in my-2 rounded-lg border border-warning/30 bg-warning/5 p-3">
        <div className="mb-1.5 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-warning" />
          <span className="text-sm font-medium text-text-primary">Command execution approval</span>
          {params.cwd && (
            <span className="ml-auto truncate font-mono text-[10px] text-text-tertiary">
              {params.cwd}
            </span>
          )}
        </div>
        {params.reason && <p className="mb-2 text-xs text-text-secondary">{params.reason}</p>}
        {command && (
          <pre className="mb-3 max-h-40 overflow-auto rounded-md bg-bg-base p-2 font-mono text-xs text-text-secondary">
            {command}
          </pre>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => sendDecision("accept")}
            className="rounded-md bg-success/20 px-3 py-1.5 text-xs font-medium text-success hover:bg-success/30"
          >
            Accept
          </button>
          <button
            onClick={() => sendDecision("acceptForSession")}
            className="rounded-md bg-info/20 px-3 py-1.5 text-xs font-medium text-info hover:bg-info/30"
          >
            Accept for session
          </button>
          {params.proposedExecpolicyAmendment && (
            <button
              onClick={() =>
                sendDecision({
                  acceptWithExecpolicyAmendment: {
                    execpolicy_amendment: params.proposedExecpolicyAmendment!,
                  },
                })
              }
              className="rounded-md bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30"
            >
              Always allow rule
            </button>
          )}
          <button
            onClick={() => sendDecision("decline")}
            className="rounded-md bg-danger/20 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/30"
          >
            Decline
          </button>
          <button
            onClick={() => sendDecision("cancel")}
            className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (isFileChange) {
    const params = (request.params ?? {}) as Partial<FileChangeRequestApprovalParams> & {
      changes?: Array<{ path: string }>;
    };
    const sendDecision = (decision: FileChangeApprovalDecision) => {
      onRespond(request, { decision });
    };
    const detail = params.changes?.map((entry) => entry.path).join("\n") ?? params.grantRoot ?? "";

    return (
      <div className="fade-in my-2 rounded-lg border border-warning/30 bg-warning/5 p-3">
        <div className="mb-1.5 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-warning" />
          <span className="text-sm font-medium text-text-primary">File change approval</span>
        </div>
        {params.reason && <p className="mb-2 text-xs text-text-secondary">{params.reason}</p>}
        {detail && (
          <pre className="mb-3 max-h-40 overflow-auto rounded-md bg-bg-base p-2 font-mono text-xs text-text-secondary">
            {detail}
          </pre>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => sendDecision("accept")}
            className="rounded-md bg-success/20 px-3 py-1.5 text-xs font-medium text-success hover:bg-success/30"
          >
            Accept
          </button>
          <button
            onClick={() => sendDecision("acceptForSession")}
            className="rounded-md bg-info/20 px-3 py-1.5 text-xs font-medium text-info hover:bg-info/30"
          >
            Accept for session
          </button>
          <button
            onClick={() => sendDecision("decline")}
            className="rounded-md bg-danger/20 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/30"
          >
            Decline
          </button>
          <button
            onClick={() => sendDecision("cancel")}
            className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fade-in my-2 rounded-lg border border-warning/30 bg-warning/5 p-3">
      <div className="mb-2 flex items-center gap-2">
        <AlertCircle className="h-4 w-4 text-warning" />
        <span className="text-sm font-medium text-text-primary">Approval needed</span>
        <span className="font-mono text-[10px] text-text-tertiary">{request.method}</span>
      </div>
      <pre className="mb-3 max-h-36 overflow-auto rounded-md bg-bg-base p-2 font-mono text-xs text-text-secondary">
        {JSON.stringify(request.params ?? {}, null, 2)}
      </pre>
      <div className="flex gap-2">
        <button
          onClick={() => onRespond(request, { decision: "accept" })}
          className="rounded-md bg-success/20 px-3 py-1.5 text-xs font-medium text-success hover:bg-success/30"
        >
          Accept
        </button>
        <button
          onClick={() => onRespond(request, { decision: "decline" })}
          className="rounded-md bg-danger/20 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/30"
        >
          Decline
        </button>
      </div>
    </div>
  );
}

export function ApprovalCard({
  approval,
  onResolve,
}: {
  approval: PendingApproval;
  onResolve: (a: PendingApproval, approved: boolean) => void;
}) {
  return (
    <ServerRequestCard
      request={approval}
      onRespond={(req, result) => {
        const decision = (result as { decision?: unknown })?.decision;
        const accepted =
          decision === "accept" ||
          decision === "acceptForSession" ||
          (typeof decision === "object" && decision !== null);
        onResolve(req, accepted);
      }}
    />
  );
}
