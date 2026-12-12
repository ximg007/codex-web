import { useCallback, useEffect, useState } from "react";
import {
  Sparkles,
  RefreshCw,
  Check,
  X,
  ShieldCheck,
  Search,
  ChevronRight,
  FileCode2,
  Scale,
  BookOpen,
  AlertCircle,
  Activity,
} from "lucide-react";
import { cn } from "@/lib/utils";

export interface EvolutionCandidate {
  candidateId: string;
  kind: "skill" | "policy" | "memory";
  sourceEpisodeIds: string[];
  targetPath: string;
  diffOrContent: string;
  evalScore: {
    evaluatedEpisodes?: number;
    matchedEpisodes?: number;
    estimatedApprovalsSaved?: number;
    estimatedRetriesAddressed?: number;
    recommendation?: string;
    abComparison?: {
      baseline: {
        totalApprovals: number;
        totalRetries: number;
        compactionEpisodes: number;
        frictionScore: number;
      };
      treatment: {
        projectedApprovals: number;
        projectedRetries: number;
        projectedCompactions: number;
        projectedFrictionScore: number;
      };
      delta: {
        approvalsDelta: number;
        retriesDelta: number;
        compactionsDelta: number;
        frictionReductionPct: number;
        riskFlags: string[];
      };
    };
  } | null;
  status: "draft" | "verified" | "applied" | "rejected";
  createdAt: number;
}

export interface GatewayTelemetrySummary {
  generatedAt: number;
  runs: {
    total: number;
    completed: number;
    failed: number;
    interrupted: number;
    successRate: number | null;
  };
  tokens: {
    totalInputTokens: number;
    totalCachedInputTokens: number;
    totalOutputTokens: number;
    totalReasoningTokens: number;
    cacheHitRate: number | null;
  };
  episodes: {
    total: number;
    totalToolCalls: number;
    totalRetries: number;
    compactedEpisodes: number;
    retryRate: number | null;
    compactionRate: number | null;
    topFrictionTags: Array<{ tag: string; count: number }>;
  };
  approvals: {
    total: number;
    declinedCount: number;
    policyResolvedCount: number;
    declineRate: number | null;
    topApprovalMethods: Array<{ method: string; count: number }>;
  };
}

function formatPct(rate: number | null | undefined): string {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "—";
  return `${Math.round(rate * 100)}%`;
}

export interface EpisodeRecord {
  episodeId: string;
  runId: string;
  threadId: string;
  cwd: string | null;
  intentSummary: string;
  toolCount: number;
  retryCount: number;
  approvalCount: number;
  compacted: boolean;
  diffFilesCount: number;
  outcome: string;
  frictionTags: string[];
  evidenceGaps: string[];
  createdAt: number;
}

const KIND_META: Record<string, { label: string; icon: typeof Sparkles; tone: string }> = {
  skill: { label: "SKILL.md 技能", icon: FileCode2, tone: "text-accent bg-accent/15" },
  policy: { label: "策略规则", icon: Scale, tone: "text-info bg-info/15" },
  memory: { label: "记忆笔记", icon: BookOpen, tone: "text-warning bg-warning/15" },
};

const STATUS_TONE: Record<string, string> = {
  draft: "bg-warning/15 text-warning",
  verified: "bg-info/15 text-info",
  applied: "bg-accent/15 text-accent",
  rejected: "bg-bg-elevated text-text-tertiary",
};

const STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  verified: "已验证",
  applied: "已应用",
  rejected: "已拒绝",
};

const OUTCOME_LABELS: Record<string, string> = {
  success: "成功",
  failed: "失败",
  interrupted: "已中断",
  error: "错误",
};

export function EvolutionInbox() {
  const [candidates, setCandidates] = useState<EvolutionCandidate[]>([]);
  const [episodes, setEpisodes] = useState<EpisodeRecord[]>([]);
  const [telemetry, setTelemetry] = useState<GatewayTelemetrySummary | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [distilling, setDistilling] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [gatewayUnavailable, setGatewayUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadData = useCallback(async (searchText = "") => {
    setLoading(true);
    setError(null);
    try {
      const [candResp, epResp, telemetryResp] = await Promise.all([
        fetch("/api/gateway/candidates"),
        fetch(`/api/gateway/episodes?q=${encodeURIComponent(searchText)}&limit=15`),
        fetch("/api/gateway/telemetry").catch(() => null),
      ]);
      if (!candResp.ok || !epResp.ok) {
        setGatewayUnavailable(true);
        return;
      }
      const candJson = await candResp.json();
      const epJson = await epResp.json();
      if (telemetryResp && telemetryResp.ok) {
        const telemetryJson = await telemetryResp.json().catch(() => null);
        if (telemetryJson && telemetryJson.runs && telemetryJson.tokens) {
          setTelemetry(telemetryJson as GatewayTelemetrySummary);
        }
      }
      setGatewayUnavailable(false);
      setCandidates(Array.isArray(candJson.candidates) ? candJson.candidates : []);
      setEpisodes(Array.isArray(epJson.episodes) ? epJson.episodes : []);
    } catch {
      setGatewayUnavailable(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData("");
  }, [loadData]);

  const handleDistill = async () => {
    setDistilling(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch("/api/gateway/evolution/distill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ minEpisodes: 2 }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || "提炼失败");
      const count = Array.isArray(json.created) ? json.created.length : 0;
      setNotice(
        count > 0
          ? `已从 ${json.scannedEpisodes ?? 0} 条执行记录中提炼出 ${count} 个新候选方案。`
          : `已扫描 ${json.scannedEpisodes ?? 0} 条执行记录，暂未发现达到证据阈值的新候选方案。`,
      );
      await loadData(query);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDistilling(false);
    }
  };

  const handleCandidateAction = async (
    candidateId: string,
    action: "verify" | "apply" | "reject",
  ) => {
    setBusyId(candidateId);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch(`/api/gateway/candidates/${encodeURIComponent(candidateId)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || "操作候选方案失败");
      if (action === "apply") {
        setNotice(
          json.writtenPath
            ? `已应用并写入 ${json.writtenPath}`
            : "已将策略规则应用到 codex-gateway。",
        );
      } else if (action === "verify") {
        setNotice("离线回放评估已完成。");
      } else {
        setNotice("已拒绝该候选方案（未修改磁盘文件）。");
      }
      await loadData(query);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="space-y-3 rounded-lg border border-border-default bg-bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-medium text-text-primary">演化收件箱</h2>
          <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-text-tertiary">
            {candidates.filter((c) => c.status === "draft" || c.status === "verified").length} 待处理
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleDistill()}
            disabled={distilling || gatewayUnavailable}
            className="flex items-center gap-1.5 rounded-md bg-accent/20 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/30 disabled:opacity-50"
          >
            <Sparkles className="h-3 w-3" />
            {distilling ? "提炼中..." : "提炼洞察"}
          </button>
          <button
            type="button"
            onClick={() => void loadData(query)}
            disabled={loading}
            className="flex items-center gap-1 rounded-md border border-border-subtle bg-bg-elevated px-2 py-1 text-xs text-text-secondary hover:text-text-primary disabled:opacity-50"
            title="刷新演化数据"
          >
            <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
          </button>
        </div>
      </div>

      {gatewayUnavailable && (
        <div className="rounded-md border border-border-subtle bg-bg-base/60 px-3 py-2 text-xs text-text-tertiary">
          演化收件箱需要运行 <span className="font-mono text-text-secondary">codex-gateway</span>。请通过{" "}
          <span className="font-mono text-text-secondary">npm start</span> 或{" "}
          <span className="font-mono text-text-secondary">./start.sh</span> 启动。
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="rounded-md border border-accent/30 bg-accent/10 px-3 py-2 text-xs text-accent">
          {notice}
        </div>
      )}

      {!gatewayUnavailable && (
        <>
          {telemetry && (
            <div className="rounded-md border border-border-subtle bg-bg-base/50 p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-text-tertiary">
                <span className="flex items-center gap-1.5">
                  <Activity className="h-3 w-3 text-accent" />
                  闭环效能观测
                </span>
                <span className="font-mono text-[10px]">
                  {telemetry.runs.total} 次运行 · {telemetry.episodes.total} 条记录
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
                <div className="rounded bg-bg-surface px-2.5 py-2">
                  <div className="text-[10px] text-text-tertiary">缓存命中率</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-accent">
                    {formatPct(telemetry.tokens.cacheHitRate)}
                  </div>
                </div>
                <div className="rounded bg-bg-surface px-2.5 py-2">
                  <div className="text-[10px] text-text-tertiary">运行成功率</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-text-primary">
                    {formatPct(telemetry.runs.successRate)}
                  </div>
                </div>
                <div className="rounded bg-bg-surface px-2.5 py-2">
                  <div className="text-[10px] text-text-tertiary">工具重试率</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-warning">
                    {formatPct(telemetry.episodes.retryRate)}
                  </div>
                </div>
                <div className="rounded bg-bg-surface px-2.5 py-2">
                  <div className="text-[10px] text-text-tertiary">审批驳回率</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-info">
                    {formatPct(telemetry.approvals.declineRate)}
                  </div>
                </div>
              </div>
              {telemetry.episodes.topFrictionTags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px]">
                  <span className="text-text-tertiary">摩擦热点：</span>
                  {telemetry.episodes.topFrictionTags.map((entry) => (
                    <span
                      key={entry.tag}
                      className="rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 font-mono text-warning"
                    >
                      {entry.tag} ×{entry.count}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Gated candidates list */}
          <div className="space-y-2">
            <div className="text-[11px] font-medium uppercase tracking-wide text-text-tertiary">
              待审核候选 ({candidates.length})
            </div>
            {candidates.length === 0 ? (
              <div className="rounded-md border border-dashed border-border-subtle px-3 py-4 text-center text-xs text-text-tertiary">
                暂无演化候选方案。完成一些运行任务后，点击「提炼洞察」可自动生成有证据支撑的规则或技能。
              </div>
            ) : (
              <div className="space-y-2">
                {candidates.map((cand) => {
                  const meta = KIND_META[cand.kind] ?? KIND_META.skill;
                  const Icon = meta.icon;
                  const isExpanded = expandedId === cand.candidateId;
                  const isActionable = cand.status === "draft" || cand.status === "verified";
                  return (
                    <div
                      key={cand.candidateId}
                      className="rounded-md border border-border-subtle bg-bg-base/50 p-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : cand.candidateId)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <ChevronRight
                            className={cn(
                              "h-3.5 w-3.5 shrink-0 text-text-tertiary transition-transform",
                              isExpanded && "rotate-90",
                            )}
                          />
                          <span className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium", meta.tone)}>
                            <Icon className="h-3 w-3" />
                            {meta.label}
                          </span>
                          <span className="truncate font-mono text-xs text-text-primary">
                            {cand.targetPath}
                          </span>
                        </button>
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[10px] font-medium uppercase",
                            STATUS_TONE[cand.status] ?? STATUS_TONE.draft,
                          )}
                        >
                          {STATUS_LABELS[cand.status] ?? cand.status}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pl-5 text-[11px] text-text-tertiary">
                        <div className="flex flex-wrap items-center gap-3">
                          <span>证据：{cand.sourceEpisodeIds.length} 条记录</span>
                          {cand.evalScore?.estimatedApprovalsSaved ? (
                            <span className="text-info">
                              预计减少 {cand.evalScore.estimatedApprovalsSaved} 次审批
                            </span>
                          ) : null}
                          {cand.evalScore?.estimatedRetriesAddressed ? (
                            <span className="text-warning">
                              覆盖 {cand.evalScore.estimatedRetriesAddressed} 次重试
                            </span>
                          ) : null}
                          {cand.evalScore?.recommendation && (
                            <span className="font-mono text-text-secondary">
                              评估={cand.evalScore.recommendation}
                            </span>
                          )}
                          {cand.evalScore?.abComparison && (
                            <span className="rounded bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                              A/B 摩擦 {cand.evalScore.abComparison.baseline.frictionScore} →{" "}
                              {cand.evalScore.abComparison.treatment.projectedFrictionScore} (↓
                              {cand.evalScore.abComparison.delta.frictionReductionPct}%)
                            </span>
                          )}
                          {cand.evalScore?.abComparison?.delta?.riskFlags?.length ? (
                            <span className="rounded bg-danger/15 px-1.5 py-0.5 font-mono text-[10px] text-danger">
                              风险：{cand.evalScore.abComparison.delta.riskFlags.join(", ")}
                            </span>
                          ) : null}
                        </div>

                        {isActionable && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busyId === cand.candidateId}
                              onClick={() => void handleCandidateAction(cand.candidateId, "verify")}
                              className="inline-flex items-center gap-1 rounded border border-border-subtle bg-bg-elevated px-2 py-0.5 text-[11px] text-text-secondary hover:text-text-primary disabled:opacity-50"
                            >
                              <ShieldCheck className="h-3 w-3" />
                              验证
                            </button>
                            <button
                              type="button"
                              disabled={busyId === cand.candidateId}
                              onClick={() => void handleCandidateAction(cand.candidateId, "apply")}
                              className="inline-flex items-center gap-1 rounded bg-accent/20 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/30 disabled:opacity-50"
                            >
                              <Check className="h-3 w-3" />
                              应用
                            </button>
                            <button
                              type="button"
                              disabled={busyId === cand.candidateId}
                              onClick={() => void handleCandidateAction(cand.candidateId, "reject")}
                              className="inline-flex items-center gap-1 rounded bg-danger/15 px-2 py-0.5 text-[11px] text-danger hover:bg-danger/25 disabled:opacity-50"
                            >
                              <X className="h-3 w-3" />
                              拒绝
                            </button>
                          </div>
                        )}
                      </div>

                      {isExpanded && (
                        <pre className="mt-2 max-h-60 overflow-auto rounded border border-border-subtle bg-bg-surface p-2.5 font-mono text-[11px] text-text-secondary whitespace-pre-wrap">
                          {cand.diffOrContent}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Observed Episodes FTS5 Search */}
          <div className="space-y-2 border-t border-border-subtle pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-medium uppercase tracking-wide text-text-tertiary">
                已记录轨迹 ({episodes.length})
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadData(query);
                }}
                className="flex items-center gap-1"
              >
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-text-tertiary" />
                  <input
                    type="text"
                    aria-label="搜索执行轨迹"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="FTS5 搜索轨迹..."
                    className="w-48 rounded border border-border-subtle bg-bg-base py-1 pl-7 pr-2 text-xs text-text-primary placeholder:text-text-tertiary focus:border-accent/60 focus:outline-none"
                  />
                </div>
              </form>
            </div>

            {episodes.length === 0 ? (
              <div className="text-xs text-text-tertiary">没有匹配该筛选条件的执行轨迹。</div>
            ) : (
              <div className="divide-y divide-border-subtle rounded-md border border-border-subtle bg-bg-base/40">
                {episodes.map((ep) => (
                  <div key={ep.episodeId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-text-primary">{ep.intentSummary}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-text-tertiary">
                        <span className="font-mono">{OUTCOME_LABELS[ep.outcome] ?? ep.outcome}</span>
                        <span>工具={ep.toolCount}</span>
                        <span>重试={ep.retryCount}</span>
                        <span>审批={ep.approvalCount}</span>
                        {ep.frictionTags.map((tag) => (
                          <span key={tag} className="rounded bg-warning/15 px-1.5 py-0.5 text-warning">
                            {tag}
                          </span>
                        ))}
                        {ep.evidenceGaps.length > 0 && (
                          <span className="text-text-tertiary/70">
                            缺口：{ep.evidenceGaps.join(", ")}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
