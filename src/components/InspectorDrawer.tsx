import { useEffect, useMemo, useState } from "react";
import { stripSessionRules } from "@/lib/session-rules";
import {
  X,
  FileDiff,
  Activity,
  Gauge,
  Terminal,
  FileCode,
  Wrench,
  Globe,
  Users,
  Minimize2,
  CheckCircle2,
  XCircle,
  Loader2,
  ListChecks,
  Target,
  GitCompare,
  RefreshCw,
  FileText,
  Pin,
  Sparkles,
} from "lucide-react";
import { cn, formatDuration } from "@/lib/utils";
import { formatApprovalLabel, formatSandboxLabel, type SimpleApprovalPolicy } from "@/lib/policy";
import { UnifiedDiffView } from "@/components/ChatItems";
import {
  analyzeThreadContext,
  extractPinnableMessageText,
} from "@/lib/context-prune";
import type { ThreadViewState } from "@/lib/thread-reducer";
import { formatServiceTierLabel } from "@/lib/service-tier";
import type {
  ConversationSummary,
  GitDiffToRemoteResponse,
  SandboxMode,
  ThreadItem,
} from "@/lib/types";

export type InspectorTab = "context" | "diff" | "activity";

const EFFORT_LABELS: Record<string, string> = {
  none: "无",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  auto: "自动",
};

const GOAL_STATUS_LABELS: Record<string, string> = {
  active: "进行中",
  paused: "已暂停",
  blocked: "已阻塞",
  complete: "已完成",
};

const DIFF_TYPE_LABELS: Record<string, string> = {
  add: "新增",
  delete: "删除",
  update: "更新",
};

function formatNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

interface ActivitySummary {
  id: string;
  kind: string;
  title: string;
  status: "running" | "done" | "error";
  durationMs: number | null;
}

function summarizeActivity(items: ThreadItem[]): ActivitySummary[] {
  const result: ActivitySummary[] = [];
  for (const item of items) {
    const durationMs =
      item.startedAtMs && item.completedAtMs
        ? Math.max(0, item.completedAtMs - item.startedAtMs)
        : null;

    switch (item.type) {
      case "commandExecution":
        result.push({
          id: item.id,
          kind: "command",
          title: item.command,
          status:
            item.status === "inProgress"
              ? "running"
              : item.status === "failed" || (item.exitCode !== null && item.exitCode !== 0)
                ? "error"
                : "done",
          durationMs: item.durationMs ?? durationMs,
        });
        break;
      case "fileChange":
        result.push({
          id: item.id,
          kind: "fileChange",
          title: `${item.changes.length} 个文件 (${item.changes.map((c) => c.path.split("/").pop()).join(", ")})`,
          status:
            item.status === "inProgress"
              ? "running"
              : item.status === "failed" || item.status === "declined"
                ? "error"
                : "done",
          durationMs,
        });
        break;
      case "mcpToolCall":
        result.push({
          id: item.id,
          kind: "mcp",
          title: `${item.server}/${item.tool}`,
          status:
            item.status === "inProgress"
              ? "running"
              : item.status === "failed"
                ? "error"
                : "done",
          durationMs: item.durationMs ?? durationMs,
        });
        break;
      case "webSearch":
        result.push({
          id: item.id,
          kind: "webSearch",
          title: item.query,
          status: "done",
          durationMs,
        });
        break;
      case "collabAgentToolCall":
        result.push({
          id: item.id,
          kind: "agent",
          title: `${item.tool} (${item.receiverThreadIds.length || 1})`,
          status:
            item.status === "inProgress"
              ? "running"
              : item.status === "failed"
                ? "error"
                : "done",
          durationMs,
        });
        break;
      case "contextCompaction":
        result.push({
          id: item.id,
          kind: "compact",
          title: "上下文已压缩",
          status: "done",
          durationMs,
        });
        break;
      default:
        break;
    }
  }
  return result;
}

interface InspectorDrawerProps {
  open: boolean;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onClose: () => void;
  state: ThreadViewState;
  cwd?: string;
  model: string;
  effort: string | null;
  approvalPolicy: SimpleApprovalPolicy;
  sandboxMode: SandboxMode;
  onCompact: () => void;
  compacting: boolean;
  pinnedItemIds?: string[];
  onTogglePinItem?: (itemId: string) => void;
  onJumpToItem?: (itemId: string) => void;
  onStartPrunedThread?: () => void;
  onFetchRemoteDiff?: (cwd: string) => Promise<GitDiffToRemoteResponse>;
  onFetchSummary?: (threadId: string) => Promise<ConversationSummary | null>;
}

export function InspectorDrawer({
  open,
  activeTab,
  onTabChange,
  onClose,
  state,
  cwd,
  model,
  effort,
  approvalPolicy,
  sandboxMode,
  onCompact,
  compacting,
  pinnedItemIds = [],
  onTogglePinItem,
  onJumpToItem,
  onStartPrunedThread,
  onFetchRemoteDiff,
  onFetchSummary,
}: InspectorDrawerProps) {
  const displayCwd = cwd || state.cwd || "";
  const [remoteDiff, setRemoteDiff] = useState<GitDiffToRemoteResponse | null>(null);
  const [remoteDiffLoading, setRemoteDiffLoading] = useState(false);
  const [remoteDiffError, setRemoteDiffError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ConversationSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  useEffect(() => {
    setRemoteDiff(null);
    setRemoteDiffError(null);
    setSummary(null);
    setSummaryError(null);
  }, [state.threadId]);

  const handleLoadRemoteDiff = async () => {
    if (!onFetchRemoteDiff || !displayCwd || remoteDiffLoading) return;
    setRemoteDiffLoading(true);
    setRemoteDiffError(null);
    try {
      const resp = await onFetchRemoteDiff(displayCwd);
      setRemoteDiff(resp);
    } catch (e) {
      setRemoteDiffError(String(e));
    } finally {
      setRemoteDiffLoading(false);
    }
  };

  const handleLoadSummary = async () => {
    if (!onFetchSummary || !state.threadId || summaryLoading) return;
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const resp = await onFetchSummary(state.threadId);
      setSummary(resp);
    } catch (e) {
      setSummaryError(String(e));
    } finally {
      setSummaryLoading(false);
    }
  };
  const changedFiles = useMemo(() => {
    const map = new Map<string, { path: string; type: string; diff: string }>();
    for (const item of state.items) {
      if (item.type === "fileChange") {
        for (const change of item.changes) {
          map.set(change.path, {
            path: change.path,
            type: change.kind.type,
            diff: change.diff,
          });
        }
      }
    }
    return Array.from(map.values());
  }, [state.items]);

  const combinedDiff = useMemo(() => {
    if (state.turnDiff?.trim()) return state.turnDiff;
    const itemDiffs = changedFiles
      .map((entry) => entry.diff)
      .filter((d) => d.trim().length > 0);
    return itemDiffs.length > 0 ? itemDiffs.join("\n") : null;
  }, [state.turnDiff, changedFiles]);

  const activities = useMemo(() => summarizeActivity(state.items), [state.items]);
  const contextAnalysis = useMemo(() => analyzeThreadContext(state.items), [state.items]);
  const pinnedItems = useMemo(() => {
    const pinSet = new Set(pinnedItemIds);
    const matched: Array<{ id: string; role: string; preview: string }> = [];
    for (const item of state.items) {
      if (!item.id || !pinSet.has(item.id)) continue;
      const info = extractPinnableMessageText(item);
      if (!info) continue;
      matched.push({
        id: item.id,
        role: info.role,
        preview: info.text.replace(/\s+/g, " ").slice(0, 72),
      });
    }
    return matched;
  }, [state.items, pinnedItemIds]);

  if (!open) return null;

  const usage = state.tokenUsage;
  const windowSize = usage?.modelContextWindow ?? null;
  const lastUsed = usage?.last?.totalTokens ?? usage?.total?.totalTokens ?? 0;
  const pct =
    windowSize && windowSize > 0 ? Math.min(100, Math.round((lastUsed / windowSize) * 100)) : null;

  const content = (
    <aside
      aria-label="会话检查器"
      className="flex h-full w-80 xl:w-96 flex-col border-l border-border-subtle bg-bg-surface"
    >
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border-subtle px-3">
        <div className="flex items-center gap-1 rounded-md bg-bg-base p-0.5 text-xs">
          {(
            [
              { id: "context", label: "上下文", icon: Gauge },
              { id: "diff", label: `差异${changedFiles.length ? ` (${changedFiles.length})` : ""}`, icon: FileDiff },
              { id: "activity", label: `活动 (${activities.length})`, icon: Activity },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange(tab.id)}
                className={cn(
                  "flex items-center gap-1 rounded px-2 py-1 text-[11px] transition-colors",
                  activeTab === tab.id
                    ? "bg-accent/20 text-accent font-medium"
                    : "text-text-tertiary hover:text-text-primary",
                )}
              >
                <Icon className="h-3 w-3" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary"
          aria-label="关闭检查器"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-4">
        {activeTab === "context" && (
          <>
            <section className="rounded-lg border border-border-subtle bg-bg-base/70 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                  Token 统计
                </span>
                <button
                  type="button"
                  onClick={onCompact}
                  disabled={compacting || state.turnActive || !state.threadId}
                  className="flex items-center gap-1 rounded bg-bg-elevated px-2 py-0.5 text-[10px] text-text-secondary hover:text-text-primary disabled:opacity-40"
                >
                  <Minimize2 className="h-2.5 w-2.5" />
                  {compacting ? "压缩中..." : "压缩"}
                </button>
              </div>

              {pct !== null && windowSize ? (
                <div className="space-y-1">
                  <div className="flex justify-between font-mono text-[11px]">
                    <span className="text-text-secondary">
                      {formatNumber(lastUsed)} / {formatNumber(windowSize)}
                    </span>
                    <span className={pct >= 75 ? "text-warning" : "text-accent"}>{pct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-elevated">
                    <div
                      className={cn(
                        "h-full rounded-full",
                        pct >= 90 ? "bg-danger" : pct >= 75 ? "bg-warning" : "bg-accent",
                      )}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              ) : (
                <p className="text-xs text-text-tertiary">当前会话暂无 Token 统计数据。</p>
              )}

              {usage?.total && (
                <dl className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                  <div className="rounded bg-bg-surface px-2 py-1.5">
                    <dt className="text-[10px] text-text-tertiary">输入</dt>
                    <dd className="font-mono text-text-primary">{formatNumber(usage.total.inputTokens)}</dd>
                  </div>
                  <div className="rounded bg-bg-surface px-2 py-1.5">
                    <dt className="text-[10px] text-text-tertiary">缓存命中</dt>
                    <dd className="font-mono text-accent">{formatNumber(usage.total.cachedInputTokens)}</dd>
                  </div>
                  <div className="rounded bg-bg-surface px-2 py-1.5">
                    <dt className="text-[10px] text-text-tertiary">输出</dt>
                    <dd className="font-mono text-text-primary">{formatNumber(usage.total.outputTokens)}</dd>
                  </div>
                  <div className="rounded bg-bg-surface px-2 py-1.5">
                    <dt className="text-[10px] text-text-tertiary">推理</dt>
                    <dd className="font-mono text-info">{formatNumber(usage.total.reasoningOutputTokens)}</dd>
                  </div>
                </dl>
              )}
            </section>

            {contextAnalysis.categories.length > 0 && (
              <section className="rounded-lg border border-border-subtle bg-bg-base/70 p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                    上下文占用拆解
                  </span>
                  <span className="font-mono text-[10px] text-text-tertiary">
                    ~{formatNumber(contextAnalysis.totalEstimatedTokens)} tok
                  </span>
                </div>
                <div className="space-y-1.5">
                  {contextAnalysis.categories.map((cat) => {
                    const share =
                      contextAnalysis.totalEstimatedTokens > 0
                        ? Math.round((cat.estimatedTokens / contextAnalysis.totalEstimatedTokens) * 100)
                        : 0;
                    return (
                      <div key={cat.key} className="space-y-0.5 text-[11px]">
                        <div className="flex items-center justify-between">
                          <span className="text-text-secondary">
                            {cat.label} ({cat.count})
                          </span>
                          <span className="font-mono text-[10px] text-text-tertiary">
                            ~{formatNumber(cat.estimatedTokens)} ({share}%)
                          </span>
                        </div>
                        <div className="h-1 w-full overflow-hidden rounded-full bg-bg-elevated">
                          <div
                            className={cn(
                              "h-full rounded-full",
                              cat.key === "command"
                                ? "bg-warning"
                                : cat.key === "fileChange"
                                  ? "bg-info"
                                  : "bg-accent",
                            )}
                            style={{ width: `${Math.max(share, 2)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
                {contextAnalysis.heaviestItems.length > 0 && (
                  <div className="space-y-1 border-t border-border-subtle pt-2">
                    <span className="text-[10px] text-text-tertiary">最重条目（点击定位）</span>
                    {contextAnalysis.heaviestItems.map((entry) => (
                      <button
                        key={entry.itemId}
                        type="button"
                        onClick={() => onJumpToItem?.(entry.itemId)}
                        className="flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left text-[11px] text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition-colors"
                      >
                        <span className="truncate">{entry.label}</span>
                        <span className="shrink-0 font-mono text-[10px] text-text-tertiary">
                          ~{formatNumber(entry.estimatedTokens)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}

            <section className="rounded-lg border border-border-subtle bg-bg-base/70 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                  <Pin className="h-3 w-3 text-accent" />
                  已钉选上下文 ({pinnedItems.length})
                </span>
                {onStartPrunedThread && (pinnedItems.length > 0 || Boolean(state.goal)) && (
                  <button
                    type="button"
                    onClick={onStartPrunedThread}
                    disabled={state.turnActive}
                    className="flex items-center gap-1 rounded bg-accent/15 px-2 py-0.5 text-[10px] font-medium text-accent hover:bg-accent/25 disabled:opacity-40"
                    title="开新会话并仅携带目标与已钉选消息，彻底剥离冗余工具输出"
                  >
                    <Sparkles className="h-2.5 w-2.5" />
                    精简新会话
                  </button>
                )}
              </div>
              {pinnedItems.length === 0 ? (
                <p className="text-[11px] text-text-tertiary">
                  悬停或右键任意消息点击「钉选」，可一键创建仅保留关键决策的精简新会话。
                </p>
              ) : (
                <div className="space-y-1">
                  {pinnedItems.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-center justify-between gap-1.5 rounded bg-bg-surface px-2 py-1 text-[11px]"
                    >
                      <button
                        type="button"
                        onClick={() => onJumpToItem?.(entry.id)}
                        className="min-w-0 flex-1 truncate text-left text-text-secondary hover:text-text-primary"
                      >
                        <span className="mr-1 text-[10px] text-accent">[{entry.role}]</span>
                        {entry.preview}
                      </button>
                      {onTogglePinItem && (
                        <button
                          type="button"
                          onClick={() => onTogglePinItem(entry.id)}
                          className="shrink-0 rounded p-0.5 text-text-tertiary hover:text-danger"
                          aria-label={`取消钉选 ${entry.preview}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-lg border border-border-subtle bg-bg-base/70 p-3 space-y-2">
              <span className="text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                运行环境
              </span>
              <dl className="space-y-1.5 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-text-tertiary">模型</dt>
                  <dd className="truncate font-mono text-text-primary">{model || "默认"}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-text-tertiary">推理强度</dt>
                  <dd className="font-mono text-text-primary">
                    {effort ? (EFFORT_LABELS[effort] ?? effort) : "自动"}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-text-tertiary">速度</dt>
                  <dd className="font-mono text-text-primary">{formatServiceTierLabel(state.serviceTier)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-text-tertiary">审批策略</dt>
                  <dd className="font-mono text-text-primary">{formatApprovalLabel(approvalPolicy)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-text-tertiary">沙箱模式</dt>
                  <dd className="font-mono text-text-primary">{formatSandboxLabel(sandboxMode)}</dd>
                </div>
                <div className="space-y-0.5 pt-1">
                  <dt className="text-text-tertiary">工作目录</dt>
                  <dd className="break-all font-mono text-[11px] text-text-secondary">
                    {displayCwd || "—"}
                  </dd>
                </div>
              </dl>
            </section>

            {state.goal && (
              <section className="rounded-lg border border-accent/25 bg-accent/5 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide text-accent">
                    <Target className="h-3 w-3" />
                    固定目标
                  </span>
                  <span className="rounded bg-bg-surface px-1.5 py-0.5 font-mono text-[10px] text-text-secondary">
                    {GOAL_STATUS_LABELS[state.goal.status] ?? state.goal.status}
                  </span>
                </div>
                <p className="text-xs text-text-primary">{state.goal.objective}</p>
                {state.goal.tokenBudget !== null && state.goal.tokenBudget > 0 && (
                  <div className="space-y-1">
                    <div className="flex justify-between font-mono text-[10px] text-text-tertiary">
                      <span>预算</span>
                      <span>
                        {formatNumber(state.goal.tokensUsed)} / {formatNumber(state.goal.tokenBudget)}
                      </span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-bg-elevated">
                      <div
                        className="h-full rounded-full bg-accent"
                        style={{
                          width: `${Math.min(100, Math.round((state.goal.tokensUsed / state.goal.tokenBudget) * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                )}
              </section>
            )}

            {onFetchSummary && state.threadId && (
              <section className="rounded-lg border border-border-subtle bg-bg-base/70 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                    <FileText className="h-3 w-3" />
                    会话摘要
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleLoadSummary()}
                    disabled={summaryLoading}
                    className="flex items-center gap-1 rounded bg-bg-elevated px-2 py-0.5 text-[11px] text-text-secondary hover:text-text-primary disabled:opacity-40"
                  >
                    <RefreshCw className={cn("h-3 w-3", summaryLoading && "animate-spin")} />
                    {summary ? "刷新" : "加载"}
                  </button>
                </div>
                {summaryError && (
                  <p className="text-[11px] text-danger break-words">{summaryError}</p>
                )}
                {summary && (
                  <dl className="space-y-1 text-[11px]">
                    <div className="flex justify-between gap-2">
                      <dt className="text-text-tertiary">CLI 版本</dt>
                      <dd className="font-mono text-text-secondary">{summary.cliVersion || "—"}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-text-tertiary">模型提供方</dt>
                      <dd className="font-mono text-text-secondary">{summary.modelProvider || "—"}</dd>
                    </div>
                    {summary.gitInfo?.branch && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-text-tertiary">分支</dt>
                        <dd className="truncate font-mono text-accent">{summary.gitInfo.branch}</dd>
                      </div>
                    )}
                    {stripSessionRules(summary.preview) && (
                      <p className="pt-1 text-text-secondary line-clamp-3">{stripSessionRules(summary.preview)}</p>
                    )}
                  </dl>
                )}
              </section>
            )}

            {state.turnPlan && (
              <section className="rounded-lg border border-border-subtle bg-bg-base/70 p-3 space-y-2">
                <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide text-info">
                  <ListChecks className="h-3 w-3" />
                  <span>执行计划</span>
                </div>
                {state.turnPlan.explanation && (
                  <p className="text-xs text-text-secondary">{state.turnPlan.explanation}</p>
                )}
                <ul className="space-y-1">
                  {state.turnPlan.plan.map((step, idx) => (
                    <li key={idx} className="flex items-start gap-2 text-xs">
                      {step.status === "completed" ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                      ) : step.status === "inProgress" ? (
                        <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
                      ) : (
                        <span className="mt-1 h-2 w-2 shrink-0 rounded-full border border-text-tertiary" />
                      )}
                      <span
                        className={cn(
                          step.status === "completed"
                            ? "text-text-tertiary line-through"
                            : "text-text-primary",
                        )}
                      >
                        {step.step}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}

        {activeTab === "diff" && (
          <div className="space-y-3">
            {changedFiles.length > 0 && (
              <div className="rounded-lg border border-border-subtle bg-bg-base/70 p-2.5 space-y-1.5">
                <div className="text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                  变更文件 ({changedFiles.length})
                </div>
                {changedFiles.map((file) => (
                  <div key={file.path} className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-mono text-[11px] text-text-primary">
                      {file.path}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] uppercase",
                        file.type === "add"
                          ? "bg-success/15 text-success"
                          : file.type === "delete"
                            ? "bg-danger/15 text-danger"
                            : "bg-info/15 text-info",
                      )}
                    >
                      {DIFF_TYPE_LABELS[file.type] ?? file.type}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {combinedDiff ? (
              <UnifiedDiffView diff={combinedDiff} />
            ) : (
              <p className="py-10 text-center text-xs text-text-tertiary">
                当前会话暂无文件变更差异。
              </p>
            )}

            {onFetchRemoteDiff && displayCwd && (
              <div className="rounded-lg border border-border-subtle bg-bg-base/70 p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                    <GitCompare className="h-3 w-3" />
                    远程差异
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleLoadRemoteDiff()}
                    disabled={remoteDiffLoading}
                    className="flex items-center gap-1 rounded bg-bg-elevated px-2 py-0.5 text-[11px] text-text-secondary hover:text-text-primary disabled:opacity-40"
                  >
                    <RefreshCw className={cn("h-3 w-3", remoteDiffLoading && "animate-spin")} />
                    {remoteDiff ? "刷新" : "与远程对比"}
                  </button>
                </div>
                {remoteDiffError && (
                  <p className="text-[11px] text-danger break-words">{remoteDiffError}</p>
                )}
                {remoteDiff && (
                  <div className="space-y-1.5">
                    <div className="font-mono text-[10px] text-text-tertiary">
                      基准 SHA: {remoteDiff.sha.slice(0, 12)}
                    </div>
                    {remoteDiff.diff.trim() ? (
                      <UnifiedDiffView diff={remoteDiff.diff} />
                    ) : (
                      <p className="text-[11px] text-success">工作区与远程一致。</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === "activity" && (
          <div className="space-y-1.5">
            {activities.length === 0 ? (
              <p className="py-10 text-center text-xs text-text-tertiary">
                工具调用、命令执行和子代理活动将显示在此处。
              </p>
            ) : (
              activities.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-start gap-2 rounded-md border border-border-subtle bg-bg-base/70 px-2.5 py-2 text-xs"
                >
                  <div className="mt-0.5 shrink-0 text-text-tertiary">
                    {entry.kind === "command" && <Terminal className="h-3.5 w-3.5" />}
                    {entry.kind === "fileChange" && <FileCode className="h-3.5 w-3.5" />}
                    {entry.kind === "mcp" && <Wrench className="h-3.5 w-3.5" />}
                    {entry.kind === "webSearch" && <Globe className="h-3.5 w-3.5" />}
                    {entry.kind === "agent" && <Users className="h-3.5 w-3.5" />}
                    {entry.kind === "compact" && <Minimize2 className="h-3.5 w-3.5" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[11px] text-text-primary">
                      {entry.title}
                    </div>
                    {entry.durationMs !== null && entry.durationMs > 0 && (
                      <div className="mt-0.5 font-mono text-[10px] text-text-tertiary">
                        {formatDuration(entry.durationMs)}
                      </div>
                    )}
                  </div>
                  <div className="mt-0.5 shrink-0">
                    {entry.status === "running" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                    ) : entry.status === "error" ? (
                      <XCircle className="h-3.5 w-3.5 text-danger" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden lg:flex shrink-0">{content}</div>
      <div className="fixed inset-0 z-40 flex justify-end lg:hidden">
        <div className="absolute inset-0 bg-bg-overlay" onClick={onClose} />
        <div className="relative z-10 h-full">{content}</div>
      </div>
    </>
  );
}
