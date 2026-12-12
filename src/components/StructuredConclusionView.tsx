import { memo, useCallback, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Code2,
  Download,
  FileDiff,
  FileText,
  Image as ImageIcon,
  LayoutTemplate,
  Sparkles,
  Table2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { useThrottleMarkdownRender } from "@/hooks/useThrottleMarkdownRender";
import {
  exportStructuredReportHtml,
  parseStructuredConclusion,
  type TurnFileChangeSummary,
} from "@/lib/structured-output";
import { sanitizeSafeFilename, triggerUtf8Download } from "@/lib/text-encoding";

export interface StructuredConclusionViewProps {
  content: string;
  streaming?: boolean;
  className?: string;
  fileChanges?: TurnFileChangeSummary | null;
  onJumpToFileChange?: (itemKey: string) => void;
}

export const StructuredConclusionView = memo(function StructuredConclusionView({
  content,
  streaming = false,
  className,
  fileChanges = null,
  onJumpToFileChange,
}: StructuredConclusionViewProps) {
  const syncedContent = useThrottleMarkdownRender(content, streaming);
  const parsed = useMemo(() => parseStructuredConclusion(syncedContent), [syncedContent]);

  const [viewMode, setViewMode] = useState<"structured" | "raw">("structured");
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});

  const toggleSection = useCallback((sectionId: string) => {
    setCollapsedMap((prev) => ({ ...prev, [sectionId]: !prev[sectionId] }));
  }, []);

  const anyCollapsed = useMemo(() => {
    if (!parsed || parsed.sections.length === 0) return false;
    return parsed.sections.some((sec) => Boolean(collapsedMap[sec.id]));
  }, [parsed, collapsedMap]);

  const handleToggleAll = useCallback(() => {
    if (!parsed) return;
    const nextCollapsed = !anyCollapsed;
    const nextMap: Record<string, boolean> = {};
    for (const sec of parsed.sections) {
      nextMap[sec.id] = nextCollapsed;
    }
    setCollapsedMap(nextMap);
  }, [parsed, anyCollapsed]);

  const handleJumpSection = useCallback((sectionId: string) => {
    setCollapsedMap((prev) => (prev[sectionId] ? { ...prev, [sectionId]: false } : prev));
    const el = document.getElementById(sectionId);
    if (el && "scrollIntoView" in el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, []);

  const handleExportHtml = useCallback(() => {
    if (!parsed) return;
    const html = exportStructuredReportHtml(parsed, { fileChanges });
    const nameBase = sanitizeSafeFilename(
      parsed.title || `codex-report-${Date.now()}`,
      `codex-report-${Date.now()}`,
    );
    triggerUtf8Download(html, `${nameBase}.html`, "text/html", { bom: true });
  }, [parsed, fileChanges]);

  // Keep short or unstructured replies compact without forcing a report frame
  if (!parsed) {
    return <MarkdownRenderer content={content} streaming={streaming} className={className} />;
  }

  if (viewMode === "raw") {
    return (
      <div className={cn("space-y-2", className)} data-testid="structured-raw-view">
        <div className="flex items-center justify-between gap-2 rounded-md border border-border-subtle bg-bg-elevated/70 px-2.5 py-1 text-[11px] text-text-tertiary">
          <span className="inline-flex items-center gap-1">
            <FileText className="h-3 w-3 text-accent" />
            <span>原始 Markdown 视图</span>
          </span>
          <button
            type="button"
            onClick={() => setViewMode("structured")}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-accent hover:bg-accent/10"
          >
            <LayoutTemplate className="h-3 w-3" />
            <span>切换结构化网页视图</span>
          </button>
        </div>
        <MarkdownRenderer content={content} streaming={streaming} />
      </div>
    );
  }

  return (
    <div className={cn("space-y-3", className)} data-testid="structured-conclusion-view">
      {/* Header & actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-bg-elevated/70 px-3 py-1.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 font-medium text-accent">
            <Sparkles className="h-3 w-3" />
            <span>{parsed.title || "结构化结论"}</span>
          </span>
          <span className="rounded-full border border-border-subtle bg-bg-surface px-2 py-0.5 text-[10px] text-text-secondary">
            {parsed.stats.sectionCount} 个模块
          </span>
          {parsed.stats.tableCount > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded-full border border-border-subtle bg-bg-surface px-2 py-0.5 text-[10px] text-text-secondary">
              <Table2 className="h-2.5 w-2.5 text-accent/80" />
              {parsed.stats.tableCount}
            </span>
          )}
          {parsed.stats.imageCount > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded-full border border-border-subtle bg-bg-surface px-2 py-0.5 text-[10px] text-text-secondary">
              <ImageIcon className="h-2.5 w-2.5 text-info" />
              {parsed.stats.imageCount}
            </span>
          )}
          {parsed.stats.codeBlockCount > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded-full border border-border-subtle bg-bg-surface px-2 py-0.5 text-[10px] text-text-secondary">
              <Code2 className="h-2.5 w-2.5 text-accent/80" />
              {parsed.stats.codeBlockCount}
            </span>
          )}
          {fileChanges && fileChanges.fileCount > 0 && (
            <button
              type="button"
              onClick={() => onJumpToFileChange?.(fileChanges.firstItemKey)}
              data-testid="structured-diff-jump"
              className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/10 px-2 py-0.5 text-[10px] font-medium text-accent hover:bg-accent/20"
              title="跳转查看本轮代码修改 Diff"
            >
              <FileDiff className="h-2.5 w-2.5" />
              <span>
                代码变更 {fileChanges.fileCount} 文件 (+{fileChanges.added}/-{fileChanges.removed})
              </span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleToggleAll}
            className="rounded px-1.5 py-0.5 text-text-tertiary hover:bg-bg-surface hover:text-text-primary"
          >
            {anyCollapsed ? "全部展开" : "全部收起"}
          </button>
          <button
            type="button"
            onClick={() => setViewMode("raw")}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-text-tertiary hover:bg-bg-surface hover:text-text-primary"
            title="切换为原始 Markdown"
          >
            <FileText className="h-3 w-3" />
            <span>原文</span>
          </button>
          {!streaming && (
            <button
              type="button"
              onClick={handleExportHtml}
              data-testid="structured-export-html"
              className="inline-flex items-center gap-1 rounded border border-border-subtle bg-bg-surface px-1.5 py-0.5 text-text-secondary hover:border-accent/40 hover:text-accent"
              title="导出独立 HTML 报告"
            >
              <Download className="h-3 w-3" />
              <span>HTML</span>
            </button>
          )}
        </div>
      </div>

      {/* Executive Conclusion ("总") */}
      <section
        data-testid="structured-conclusion-summary"
        className="rounded-lg border border-border-subtle border-l-4 border-l-accent bg-bg-elevated/45 px-3.5 py-2.5"
      >
        <div className="mb-1 text-[11px] font-semibold tracking-wide text-accent">
          {parsed.conclusionTitle}
        </div>
        <MarkdownRenderer content={parsed.conclusion} streaming={false} />
      </section>

      {/* Quick Module Anchor Nav */}
      <nav
        aria-label="功能点导航"
        className="flex flex-wrap items-center gap-1.5"
        data-testid="structured-section-nav"
      >
        {parsed.sections.map((sec) => (
          <button
            key={sec.id}
            type="button"
            onClick={() => handleJumpSection(sec.id)}
            className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-bg-surface px-2 py-0.5 text-[11px] text-text-secondary transition-colors hover:border-accent/50 hover:text-text-primary"
          >
            <span className="font-mono text-[10px] font-semibold text-accent">
              {String(sec.index).padStart(2, "0")}
            </span>
            <span className="max-w-[200px] truncate">{sec.title}</span>
          </button>
        ))}
      </nav>

      {/* Modular Feature Cards ("分") */}
      <div className="space-y-2">
        {parsed.sections.map((sec) => {
          const isCollapsed = Boolean(collapsedMap[sec.id]);
          return (
            <section
              key={sec.id}
              id={sec.id}
              data-testid="structured-section-card"
              className="overflow-hidden rounded-lg border border-border-subtle bg-bg-surface/70"
            >
              <button
                type="button"
                onClick={() => toggleSection(sec.id)}
                aria-expanded={!isCollapsed}
                className="flex w-full items-center justify-between gap-2 bg-bg-elevated/55 px-3 py-2 text-left transition-colors hover:bg-bg-elevated"
              >
                <span className="flex min-w-0 items-center gap-2">
                  {isCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-text-tertiary" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-accent" />
                  )}
                  <span className="shrink-0 font-mono text-[11px] font-semibold text-accent">
                    {String(sec.index).padStart(2, "0")}
                  </span>
                  <span className="truncate text-xs font-semibold text-text-primary">
                    {sec.title}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-[10px] text-text-tertiary">
                  {sec.badges.tables > 0 && (
                    <span className="rounded bg-bg-surface px-1.5 py-0.5">表×{sec.badges.tables}</span>
                  )}
                  {sec.badges.images > 0 && (
                    <span className="rounded bg-bg-surface px-1.5 py-0.5">图×{sec.badges.images}</span>
                  )}
                  {sec.badges.codeBlocks > 0 && (
                    <span className="rounded bg-bg-surface px-1.5 py-0.5">码×{sec.badges.codeBlocks}</span>
                  )}
                </span>
              </button>
              {!isCollapsed && (
                <div className="border-t border-border-subtle/70 px-3.5 py-2.5">
                  <MarkdownRenderer content={sec.body} streaming={false} />
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
});
