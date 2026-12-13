import { memo, useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  Brain,
  Check,
  ChevronRight,
  Copy,
  Layers,
  Loader2,
  MessageSquareText,
  Search,
} from "lucide-react";
import { cn, formatDuration } from "@/lib/utils";
import { copySanitizedText } from "@/lib/text-encoding";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { TimePointBadge } from "@/components/ChatTiming";
import {
  formatProcessBreakdown,
  resolveProcessGroupDisplay,
  type ProcessGroupEntry,
  type ProcessGroupTimelineSegment,
  type ProcessVisibilityMode,
} from "@/lib/process-visibility";

export interface CommentaryMilestoneProps {
  text: string;
  streaming?: boolean;
  timestampMs?: number | null;
  onContextMenu?: (e: MouseEvent<HTMLDivElement>) => void;
}

export const CommentaryMilestone = memo(function CommentaryMilestone({
  text,
  streaming = false,
  timestampMs = null,
  onContextMenu,
}: CommentaryMilestoneProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = useCallback(() => {
    void copySanitizedText(text, { includeHtml: true }).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    });
  }, [text]);

  return (
    <div
      onContextMenu={onContextMenu}
      data-commentary-milestone="true"
      className="group/milestone fade-in py-1 pl-1"
    >
      <div className="flex items-start gap-2 rounded-md border-l-2 border-accent/40 bg-bg-surface/40 px-3 py-1.5">
        <div className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded bg-accent/10 text-accent">
          {streaming ? (
            <Loader2 className="h-2.5 w-2.5 animate-spin" />
          ) : (
            <MessageSquareText className="h-2.5 w-2.5" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-text-tertiary">
            <span className="font-medium text-accent/80">
              {streaming ? "阶段进展中" : "阶段进展"}
            </span>
            {timestampMs !== null && timestampMs > 0 && (
              <TimePointBadge timestampMs={timestampMs} />
            )}
            <button
              type="button"
              onClick={handleCopy}
              className="ml-auto inline-flex items-center gap-0.5 rounded px-1 py-0.5 opacity-0 transition-opacity group-hover/milestone:opacity-100 hover:bg-bg-elevated hover:text-text-primary"
              title="复制阶段进展"
            >
              {copied ? (
                <>
                  <Check className="h-2.5 w-2.5 text-success" />
                  <span className="text-success">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="h-2.5 w-2.5" />
                  <span>复制</span>
                </>
              )}
            </button>
          </div>
          <MarkdownRenderer
            content={text}
            streaming={streaming}
            className={cn(
              "text-xs leading-relaxed text-text-secondary",
              streaming && !text.endsWith("\n") && "blink-cursor",
            )}
          />
        </div>
      </div>
    </div>
  );
});

export interface ProcessTraceGroupProps {
  group: ProcessGroupTimelineSegment;
  mode: ProcessVisibilityMode;
  manualExpanded?: boolean;
  containsSearchHit?: boolean;
  liveStreamSignature?: string | null;
  onToggleExpand: (groupId: string, nextExpanded: boolean) => void;
  renderEntry: (entry: ProcessGroupEntry) => ReactNode;
}

export const ProcessTraceGroup = memo(function ProcessTraceGroup({
  group,
  mode,
  manualExpanded,
  containsSearchHit = false,
  liveStreamSignature: _liveStreamSignature = null,
  onToggleExpand,
  renderEntry,
}: ProcessTraceGroupProps) {
  const resolution = resolveProcessGroupDisplay(mode, group, {
    manualExpanded,
    containsSearchHit,
  });

  if (resolution.display === "hidden") {
    return null;
  }

  const expanded = resolution.display === "expanded";
  const { summary } = group;
  const breakdown = formatProcessBreakdown(summary);
  const isPureReasoning =
    summary.counts.reasoning > 0 &&
    summary.counts.command === 0 &&
    summary.counts.fileChange === 0 &&
    summary.counts.tool === 0 &&
    summary.counts.search === 0 &&
    summary.counts.agent === 0 &&
    summary.counts.plan === 0;

  const headline = summary.isLive
    ? (summary.activeLabel ?? "正在思考与执行...")
    : mode === "clean" && summary.failedCount > 0
      ? `过程存在 ${summary.failedCount} 处失败（共 ${summary.totalCount} 步）`
      : isPureReasoning
        ? summary.counts.reasoning > 1
          ? `思考过程 · ${summary.counts.reasoning} 段`
          : "思考过程"
        : `思考与操作 · ${summary.totalCount} 步`;

  const showFailureSubline =
    !expanded && !summary.isLive && summary.failedCount > 0 && Boolean(summary.firstFailureLabel);

  const showReasoningSubline =
    !expanded &&
    !summary.isLive &&
    !showFailureSubline &&
    Boolean(summary.latestReasoningPreview);

  return (
    <div
      data-process-trace-id={group.id}
      data-process-display={resolution.display}
      className="fade-in py-1"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => onToggleExpand(group.id, !expanded)}
        className={cn(
          "group/trace flex w-full flex-col gap-1 rounded-lg border px-3 py-1.5 text-left text-xs transition-colors",
          summary.failedCount > 0
            ? "border-danger/35 bg-danger/5 hover:border-danger/55 hover:bg-danger/10"
            : summary.isLive
              ? "border-accent/40 bg-accent/5 hover:border-accent/60"
              : resolution.forcedReason === "search"
                ? "border-accent/50 bg-accent/10"
                : "border-border-subtle bg-bg-surface/70 hover:border-border-default hover:bg-bg-surface",
        )}
      >
        <div className="flex w-full items-center gap-2">
          <span
            className={cn(
              "flex h-5 w-5 shrink-0 items-center justify-center rounded",
              summary.failedCount > 0
                ? "bg-danger/15 text-danger"
                : summary.isLive
                  ? "bg-accent/15 text-accent"
                  : isPureReasoning
                    ? "bg-accent/10 text-accent"
                    : "bg-bg-elevated text-text-tertiary",
            )}
          >
            {summary.isLive ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : summary.failedCount > 0 ? (
              <AlertTriangle className="h-3 w-3" />
            ) : isPureReasoning ? (
              <Brain className="h-3 w-3" />
            ) : (
              <Layers className="h-3 w-3" />
            )}
          </span>

          <span
            className={cn(
              "min-w-0 truncate font-medium",
              summary.failedCount > 0
                ? "text-danger"
                : summary.isLive
                  ? "text-accent"
                  : "text-text-secondary group-hover/trace:text-text-primary",
            )}
          >
            {headline}
          </span>

          {breakdown.length > 0 && !isPureReasoning && (
            <span className="hidden sm:inline min-w-0 truncate text-[11px] text-text-tertiary">
              · {breakdown.slice(0, 4).join(" · ")}
            </span>
          )}

          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {resolution.forcedReason === "search" && (
              <span className="inline-flex items-center gap-0.5 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                <Search className="h-2.5 w-2.5" />
                搜索命中
              </span>
            )}
            {summary.failedCount > 0 && (
              <span className="rounded bg-danger/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-danger">
                {summary.failedCount} 失败
              </span>
            )}
            {summary.durationMs !== null && summary.durationMs > 0 && (
              <span className="font-mono text-[10px] text-text-tertiary">
                {formatDuration(summary.durationMs)}
              </span>
            )}
            <span className="text-[10px] text-text-tertiary">
              {expanded ? "收起" : "展开"}
            </span>
            <ChevronRight
              className={cn(
                "h-3 w-3 text-text-tertiary transition-transform duration-150",
                expanded && "rotate-90",
              )}
            />
          </span>
        </div>

        {showFailureSubline && (
          <div className="pl-7 truncate font-mono text-[11px] text-danger/90">
            {summary.firstFailureLabel}
          </div>
        )}

        {showReasoningSubline && (
          <div className="pl-7 truncate text-[11px] text-text-tertiary">
            {summary.latestReasoningPreview}
          </div>
        )}
      </button>

      {expanded && (
        <div className="ml-3 mt-1.5 space-y-1.5 border-l-2 border-border-subtle/80 pl-3">
          {group.entries.map((entry) => (
            <div key={entry.itemKey}>{renderEntry(entry)}</div>
          ))}
        </div>
      )}
    </div>
  );
});
