import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  ShieldCheck,
  History,
  Terminal,
  RefreshCw,
  RotateCcw,
  Eye,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";
import {
  fetchGatewayStatus,
  fetchGatewayCapabilities,
  fetchGatewayTelemetry,
  fetchPolicyRules,
  fetchDefaultBudget,
  fetchLatestEvents,
  fetchAllCheckpoints,
  type GatewayStatusResponse,
  type GatewayCapabilitiesResponse,
  type GatewayTelemetryResponse,
  type PolicyRuleRecord,
  type DefaultBudgetConfig,
  type GatewayEventItem,
} from "@/lib/gateway-api";
import {
  previewWorkspaceCheckpoint,
  restoreWorkspaceCheckpoint,
  type TurnCheckpoint,
  type CheckpointPreview,
} from "@/lib/checkpoints";
import { OpsGuardrailsPanel } from "@/components/OpsGuardrailsPanel";
import { cn } from "@/lib/utils";

type OpsTab = "telemetry" | "guardrails" | "checkpoints" | "diagnostics";

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatPercent(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "—";
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatTime(ts?: number | null): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

const TABS: Array<{ id: OpsTab; label: string; icon: typeof Activity }> = [
  { id: "telemetry", label: "遥测大盘", icon: Activity },
  { id: "guardrails", label: "策略与预算", icon: ShieldCheck },
  { id: "checkpoints", label: "代码快照", icon: History },
  { id: "diagnostics", label: "事件与诊断", icon: Terminal },
];

export default function OpsPage() {
  const [activeTab, setActiveTab] = useState<OpsTab>("telemetry");
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);

  // Telemetry & Status
  const [status, setStatus] = useState<GatewayStatusResponse | null>(null);
  const [telemetry, setTelemetry] = useState<GatewayTelemetryResponse | null>(null);

  // Policy & Budget
  const [rules, setRules] = useState<PolicyRuleRecord[]>([]);
  const [budget, setBudget] = useState<DefaultBudgetConfig>({
    enabled: false,
    maxTotalTokens: null,
    maxTurns: null,
    maxWallClockMs: null,
  });
  const [budgetRev, setBudgetRev] = useState(0);

  // Checkpoints
  const [checkpoints, setCheckpoints] = useState<TurnCheckpoint[]>([]);
  const [preview, setPreview] = useState<CheckpointPreview | null>(null);
  const [busyCkptId, setBusyCkptId] = useState<string | null>(null);

  // Diagnostics & Events
  const [events, setEvents] = useState<GatewayEventItem[]>([]);
  const [latestSeq, setLatestSeq] = useState<number>(0);
  const [eventSourceFilter, setEventSourceFilter] = useState<string>("");
  const [capabilities, setCapabilities] = useState<GatewayCapabilitiesResponse | null>(null);

  const loadTabData = useCallback(
    async (tab: OpsTab, signal?: AbortSignal) => {
      setLoading(true);
      try {
        if (tab === "telemetry") {
          const [st, tel] = await Promise.all([
            fetchGatewayStatus(signal),
            fetchGatewayTelemetry(signal),
          ]);
          setStatus(st);
          setTelemetry(tel);
        } else if (tab === "guardrails") {
          const [pol, bdg] = await Promise.all([
            fetchPolicyRules(signal),
            fetchDefaultBudget(signal),
          ]);
          setRules(pol.rules);
          setBudget(bdg.budget);
          setBudgetRev((n) => n + 1);
        } else if (tab === "checkpoints") {
          const res = await fetchAllCheckpoints(60, signal);
          setCheckpoints(res.checkpoints);
        } else if (tab === "diagnostics") {
          const [ev, cap, st] = await Promise.all([
            fetchLatestEvents({ limit: 80, source: eventSourceFilter || undefined }, signal),
            fetchGatewayCapabilities(signal),
            fetchGatewayStatus(signal),
          ]);
          setEvents(ev.events);
          setLatestSeq(ev.latestSeq);
          setCapabilities(cap);
          setStatus(st);
        }
      } catch (err) {
        if (signal?.aborted) return;
        setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [eventSourceFilter],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadTabData(activeTab, controller.signal);
    return () => controller.abort();
  }, [activeTab, loadTabData]);

  const refreshRulesOnly = useCallback(async () => {
    const pol = await fetchPolicyRules();
    setRules(pol.rules);
  }, []);

  const handlePreviewCheckpoint = async (checkpointId: string) => {
    setBusyCkptId(checkpointId);
    setNotice(null);
    try {
      const data = await previewWorkspaceCheckpoint(checkpointId);
      setPreview(data);
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyCkptId(null);
    }
  };

  const handleRestoreCheckpoint = async (checkpointId: string) => {
    setBusyCkptId(checkpointId);
    setNotice(null);
    try {
      const res = await restoreWorkspaceCheckpoint(checkpointId);
      setNotice({
        ok: true,
        message: `已恢复工作区快照（还原 ${res.filesRestored} 个文件，清理 ${res.filesDeleted} 个新增文件；已自动生成恢复前安全备份）。`,
      });
      const refreshed = await fetchAllCheckpoints(60);
      setCheckpoints(refreshed.checkpoints);
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyCkptId(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-4 pl-12 lg:pl-4">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-sm font-medium text-text-primary">观测与守卫</h1>
          {status?.runtime?.appServerVersion && (
            <span className="hidden rounded bg-bg-elevated px-2 py-0.5 font-mono text-[10px] text-text-tertiary sm:inline">
              {status.runtime.mode || "daemon"} · v{status.runtime.appServerVersion}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void loadTabData(activeTab)}
          className="flex shrink-0 items-center gap-1.5 rounded-md bg-bg-elevated px-2.5 py-1.5 text-xs text-text-secondary hover:text-text-primary"
        >
          <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
          刷新
        </button>
      </div>

      {/* Tabs */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border-subtle bg-bg-surface/50 px-4 py-2">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setNotice(null);
                setActiveTab(tab.id);
              }}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors",
                active
                  ? "bg-accent-dim font-medium text-accent"
                  : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-5xl space-y-4">
          {notice && (
            <div
              className={cn(
                "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs",
                notice.ok
                  ? "border-accent/40 bg-accent-dim text-accent"
                  : "border-danger/40 bg-danger/10 text-danger",
              )}
            >
              {notice.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
              <span className="break-words">{notice.message}</span>
            </div>
          )}

          {/* TAB 1: TELEMETRY */}
          {activeTab === "telemetry" && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-lg border border-border-subtle bg-bg-surface p-3.5">
                  <div className="text-[11px] text-text-tertiary">KV 缓存命中率</div>
                  <div className="mt-1 font-mono text-xl font-semibold text-accent">
                    {formatPercent(telemetry?.tokens.cacheHitRate ?? null)}
                  </div>
                  <div className="mt-1 text-[11px] text-text-secondary">
                    命中 {formatNumber(telemetry?.tokens.totalCachedInputTokens ?? 0)} / 输入{" "}
                    {formatNumber(telemetry?.tokens.totalInputTokens ?? 0)}
                  </div>
                </div>

                <div className="rounded-lg border border-border-subtle bg-bg-surface p-3.5">
                  <div className="text-[11px] text-text-tertiary">运行成功率</div>
                  <div className="mt-1 font-mono text-xl font-semibold text-text-primary">
                    {formatPercent(telemetry?.runs.successRate ?? null)}
                  </div>
                  <div className="mt-1 text-[11px] text-text-secondary">
                    总计 {telemetry?.runs.total ?? 0} · 完成 {telemetry?.runs.completed ?? 0} · 失败{" "}
                    {telemetry?.runs.failed ?? 0}
                  </div>
                </div>

                <div className="rounded-lg border border-border-subtle bg-bg-surface p-3.5">
                  <div className="text-[11px] text-text-tertiary">工具重试率</div>
                  <div className="mt-1 font-mono text-xl font-semibold text-warning">
                    {formatPercent(telemetry?.episodes.retryRate ?? null)}
                  </div>
                  <div className="mt-1 text-[11px] text-text-secondary">
                    重试 {telemetry?.episodes.totalRetries ?? 0} / 调用{" "}
                    {telemetry?.episodes.totalToolCalls ?? 0}
                  </div>
                </div>

                <div className="rounded-lg border border-border-subtle bg-bg-surface p-3.5">
                  <div className="text-[11px] text-text-tertiary">WAL 事件与存储</div>
                  <div className="mt-1 font-mono text-xl font-semibold text-text-primary">
                    {formatNumber(status?.store?.eventCount ?? 0)}
                  </div>
                  <div className="mt-1 text-[11px] text-text-secondary">
                    seq #{status?.store?.latestSeq ?? 0} · {status?.store?.journalMode || "wal"}
                  </div>
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
                  <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                    摩擦热点分布（Episodes）
                  </h2>
                  {(telemetry?.episodes.topFrictionTags ?? []).length === 0 ? (
                    <p className="text-xs text-text-tertiary">暂无摩擦标签记录。</p>
                  ) : (
                    <div className="space-y-2">
                      {telemetry!.episodes.topFrictionTags.map((tag) => (
                        <div key={tag.tag} className="flex items-center justify-between text-xs">
                          <span className="font-mono text-text-primary">{tag.tag}</span>
                          <span className="rounded bg-bg-elevated px-2 py-0.5 font-mono text-text-secondary">
                            {tag.count} 次
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-2">
                  <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                    网关与引擎健康状态
                  </h2>
                  <dl className="space-y-1.5 text-xs">
                    <div className="flex justify-between gap-2">
                      <dt className="text-text-tertiary">上游引擎</dt>
                      <dd className="font-mono text-text-primary">{status?.upstreamState || "—"}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-text-tertiary">运行模式</dt>
                      <dd className="font-mono text-text-primary">{status?.runtime?.mode || "—"}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-text-tertiary">版本一致性</dt>
                      <dd className="font-mono text-text-primary">
                        {status?.runtime?.versionSkew ? "存在偏差" : "一致"}（CLI{" "}
                        {status?.runtime?.cliVersion || "—"}）
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-text-tertiary">在线连接</dt>
                      <dd className="font-mono text-text-primary">
                        WS {status?.connectedClients?.ws ?? 0} · GW {status?.connectedClients?.gw ?? 0}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-text-tertiary">输出 / 推理 Token</dt>
                      <dd className="font-mono text-text-primary">
                        {formatNumber(telemetry?.tokens.totalOutputTokens ?? 0)} /{" "}
                        {formatNumber(telemetry?.tokens.totalReasoningTokens ?? 0)}
                      </dd>
                    </div>
                  </dl>
                </section>
              </div>
            </div>
          )}

          {/* TAB 2: POLICY & BUDGET */}
          {activeTab === "guardrails" && (
            <OpsGuardrailsPanel
              key={budgetRev}
              rules={rules}
              budget={budget}
              onBudgetChange={setBudget}
              onRefreshRules={refreshRulesOnly}
              onNotice={setNotice}
            />
          )}

          {/* TAB 3: CHECKPOINTS */}
          {activeTab === "checkpoints" && (
            <div className="space-y-4">
              <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
                <div>
                  <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                    Git 工作区轮次快照 ({checkpoints.length})
                  </h2>
                  <p className="mt-0.5 text-xs text-text-secondary">
                    每轮对话前基于隔离 `GIT_INDEX_FILE` 自动捕获零污染树快照；恢复任意快照前会自动创建 `pre_restore` 安全备份。
                  </p>
                </div>

                {checkpoints.length === 0 ? (
                  <p className="text-xs text-text-tertiary">
                    暂无 Git 工作区快照。在 Git 仓库目录发起新对话轮次后将自动记录。
                  </p>
                ) : (
                  <div className="divide-y divide-border-subtle rounded-md border border-border-subtle">
                    {checkpoints.map((ckpt) => (
                      <div
                        key={ckpt.checkpointId}
                        className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-text-primary">{ckpt.repoRoot}</span>
                            <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-text-secondary">
                              {ckpt.kind}
                            </span>
                            {ckpt.branch && (
                              <span className="font-mono text-[10px] text-accent">{ckpt.branch}</span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-text-tertiary">
                            {formatTime(ckpt.createdAt)} · tree {ckpt.treeSha.slice(0, 10)} · thread{" "}
                            {ckpt.threadId.slice(0, 12)}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyCkptId === ckpt.checkpointId}
                            onClick={() => void handlePreviewCheckpoint(ckpt.checkpointId)}
                            className="flex items-center gap-1 rounded bg-bg-elevated px-2.5 py-1 text-[11px] text-text-secondary hover:text-text-primary"
                          >
                            <Eye className="h-3 w-3" />
                            预览差异
                          </button>
                          <button
                            type="button"
                            disabled={busyCkptId === ckpt.checkpointId}
                            onClick={() => void handleRestoreCheckpoint(ckpt.checkpointId)}
                            className="flex items-center gap-1 rounded bg-warning/15 px-2.5 py-1 text-[11px] text-warning hover:bg-warning/25"
                          >
                            <RotateCcw className="h-3 w-3" />
                            恢复快照
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {preview && (
                <section className="rounded-lg border border-border-default bg-bg-surface p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-medium text-text-primary">
                      快照差异预览（{preview.checkpoint.treeSha.slice(0, 10)}）
                    </h3>
                    <button
                      type="button"
                      onClick={() => setPreview(null)}
                      className="text-xs text-text-tertiary hover:text-text-primary"
                    >
                      关闭
                    </button>
                  </div>
                  <div className="text-xs text-text-secondary">
                    {preview.hasChanges
                      ? `共 ${preview.files.length} 个变更文件${preview.headChanged ? "（HEAD 已变化）" : ""}`
                      : "当前工作区与该快照完全一致。"}
                  </div>
                  {preview.diffPreview && (
                    <pre className="max-h-72 overflow-auto rounded bg-bg-base p-3 font-mono text-[11px] text-text-secondary">
                      {preview.diffPreview}
                    </pre>
                  )}
                </section>
              )}
            </div>
          )}

          {/* TAB 4: DIAGNOSTICS & WAL EVENTS */}
          {activeTab === "diagnostics" && (
            <div className="space-y-4">
              <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  协议能力矩阵与降级清单
                </h2>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded bg-bg-base p-2.5">
                    <div className="text-text-tertiary">Client RPC</div>
                    <div className="font-mono text-base font-semibold text-text-primary">
                      {capabilities?.clientMethods?.length ?? 0}
                    </div>
                  </div>
                  <div className="rounded bg-bg-base p-2.5">
                    <div className="text-text-tertiary">Notifications</div>
                    <div className="font-mono text-base font-semibold text-text-primary">
                      {capabilities?.serverNotifications?.length ?? 0}
                    </div>
                  </div>
                  <div className="rounded bg-bg-base p-2.5">
                    <div className="text-text-tertiary">Server Requests</div>
                    <div className="font-mono text-base font-semibold text-text-primary">
                      {capabilities?.serverRequests?.length ?? 0}
                    </div>
                  </div>
                </div>
                {(capabilities?.degradations ?? []).length > 0 && (
                  <div className="divide-y divide-border-subtle rounded border border-border-subtle text-xs">
                    {capabilities!.degradations!.map((item) => (
                      <div key={item.feature} className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                        <span className="font-mono text-text-primary">
                          {item.feature} ({item.preferredMethod})
                        </span>
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 font-mono text-[10px]",
                            item.available ? "bg-accent-dim text-accent" : "bg-warning/15 text-warning",
                          )}
                        >
                          {item.available ? "原生可用" : "已降级"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                    最新 WAL 事件流（尾读倒序 · latestSeq #{latestSeq}）
                  </h2>
                  <select
                    value={eventSourceFilter}
                    onChange={(e) => setEventSourceFilter(e.target.value)}
                    aria-label="按来源筛选事件"
                    className="rounded-md border border-border-default bg-bg-base px-2.5 py-1 text-xs text-text-primary"
                  >
                    <option value="">全部来源</option>
                    <option value="gateway">gateway</option>
                    <option value="upstream">upstream</option>
                    <option value="trigger">trigger</option>
                    <option value="channel">channel</option>
                  </select>
                </div>

                {events.length === 0 ? (
                  <p className="text-xs text-text-tertiary">暂无匹配的 WAL 事件。</p>
                ) : (
                  <div className="max-h-96 divide-y divide-border-subtle overflow-y-auto rounded border border-border-subtle font-mono text-[11px]">
                    {events.map((ev) => (
                      <div key={ev.seq} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="text-text-tertiary">#{ev.seq}</span>
                          <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-accent">
                            {ev.source}
                          </span>
                          <span className="truncate text-text-primary">{ev.kind}</span>
                        </div>
                        <span className="text-[10px] text-text-tertiary">{formatTime(ev.createdAt)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
