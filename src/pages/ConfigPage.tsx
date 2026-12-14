import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Loader2,
  Settings,
  Save,
  CheckCircle2,
  AlertCircle,
  Cpu,
  RefreshCw,
  BarChart3,
  FlaskConical,
  PlugZap,
  Search,
} from "lucide-react";
import {
  useCodexActions,
  useCodexRateLimits,
  useCodexRuntime,
} from "@/contexts/CodexContext";
import {
  fetchGatewayEngine,
  updateGatewayEngine,
  type EngineKind,
  type GatewayEngineInfo,
} from "@/lib/gateway-api";
import type { GetAccountTokenUsageResponse } from "@/lib/protocol/generated/v2/GetAccountTokenUsageResponse";
import type { ExperimentalFeature } from "@/lib/protocol/generated/v2/ExperimentalFeature";
import type { ExperimentalFeatureStage } from "@/lib/protocol/generated/v2/ExperimentalFeatureStage";
import { cn } from "@/lib/utils";
import MagpieSyncSection from "@/components/MagpieSyncSection";

type StageFilter = "beta" | "all" | "stable" | "underDevelopment";

const STAGE_LABELS: Record<ExperimentalFeatureStage, string> = {
  beta: "Beta",
  stable: "稳定",
  underDevelopment: "开发中",
  deprecated: "已弃用",
  removed: "已移除",
};

function toSafeNumber(value: number | bigint | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function formatCompactTokens(value: number | bigint | null | undefined): string {
  const num = toSafeNumber(value);
  if (num === null) return "—";
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(1)}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return num.toLocaleString();
}

function formatDurationSec(value: number | bigint | null | undefined): string {
  const sec = toSafeNumber(value);
  if (sec === null) return "—";
  if (sec < 60) return `${Math.round(sec)}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m ${Math.round(sec % 60)}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}

export default function ConfigPage() {
  const { client, refreshConfig, refreshModels } = useCodexActions();
  const { initialized, serverInfo, models } = useCodexRuntime();
  const { rateLimits } = useCodexRateLimits();
  const [configData, setConfigData] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [keyPath, setKeyPath] = useState("model_reasoning_effort");
  const [rawValue, setRawValue] = useState("\"medium\"");
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ ok: boolean; message: string } | null>(null);

  // Account usage state
  const [usageData, setUsageData] = useState<GetAccountTokenUsageResponse | null>(null);
  const [usageLoading, setUsageLoading] = useState(true);
  const [usageUnavailableReason, setUsageUnavailableReason] = useState<string | null>(null);

  // Experimental features state
  const [features, setFeatures] = useState<ExperimentalFeature[]>([]);
  const [featuresCursor, setFeaturesCursor] = useState<string | null>(null);
  const [featuresLoading, setFeaturesLoading] = useState(true);
  const [featuresLoadingMore, setFeaturesLoadingMore] = useState(false);
  const [featuresError, setFeaturesError] = useState<string | null>(null);
  const [stageFilter, setStageFilter] = useState<StageFilter>("beta");
  const [featureQuery, setFeatureQuery] = useState("");
  const [togglingFeature, setTogglingFeature] = useState<string | null>(null);
  const [featureNotice, setFeatureNotice] = useState<{ ok: boolean; message: string } | null>(null);

  // Engine switch state
  const [engineInfo, setEngineInfo] = useState<GatewayEngineInfo | null>(null);
  const [engineLoading, setEngineLoading] = useState(true);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [selectedEngine, setSelectedEngine] = useState<EngineKind>("codex-v2");
  const [acpCommand, setAcpCommand] = useState("");
  const [acpArgs, setAcpArgs] = useState("");
  const [acpEngineName, setAcpEngineName] = useState("acp-stdio");
  const [engineSaving, setEngineSaving] = useState(false);
  const [engineNotice, setEngineNotice] = useState<{ ok: boolean; message: string } | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const cfg = await client.readConfig();
      setConfigData(cfg);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [client]);

  const loadUsage = useCallback(async () => {
    setUsageLoading(true);
    setUsageUnavailableReason(null);
    try {
      const res = await client.readAccountUsage();
      setUsageData(res);
    } catch (e) {
      setUsageData(null);
      setUsageUnavailableReason(e instanceof Error ? e.message : String(e));
    } finally {
      setUsageLoading(false);
    }
  }, [client]);

  const loadFeatures = useCallback(async () => {
    setFeaturesLoading(true);
    setFeaturesError(null);
    try {
      const res = await client.listExperimentalFeatures({ limit: 100 });
      setFeatures(res.data ?? []);
      setFeaturesCursor(res.nextCursor ?? null);
    } catch (e) {
      setFeatures([]);
      setFeaturesCursor(null);
      setFeaturesError(e instanceof Error ? e.message : String(e));
    } finally {
      setFeaturesLoading(false);
    }
  }, [client]);

  const loadMoreFeatures = useCallback(async () => {
    if (!featuresCursor || featuresLoadingMore) return;
    setFeaturesLoadingMore(true);
    try {
      const res = await client.listExperimentalFeatures({ cursor: featuresCursor, limit: 100 });
      setFeatures((prev) => {
        const seen = new Set(prev.map((item) => item.name));
        const merged = [...prev];
        for (const item of res.data ?? []) {
          if (!seen.has(item.name)) {
            seen.add(item.name);
            merged.push(item);
          }
        }
        return merged;
      });
      setFeaturesCursor(res.nextCursor ?? null);
    } catch (e) {
      setFeatureNotice({ ok: false, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setFeaturesLoadingMore(false);
    }
  }, [client, featuresCursor, featuresLoadingMore]);

  const loadEngineInfo = useCallback(async (signal?: AbortSignal) => {
    setEngineLoading(true);
    setEngineError(null);
    try {
      const info = await fetchGatewayEngine(signal);
      setEngineInfo(info);
      setSelectedEngine(info.configured.engineKind);
      setAcpCommand(info.configured.acpCommand ?? "");
      setAcpArgs((info.configured.acpArgs ?? []).join(" "));
      setAcpEngineName(info.configured.acpEngineName || "acp-stdio");
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      setEngineError(e instanceof Error ? e.message : String(e));
    } finally {
      setEngineLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!initialized) return;
    loadConfig();
    loadUsage();
    loadFeatures();
  }, [initialized, loadConfig, loadUsage, loadFeatures]);

  useEffect(() => {
    const controller = new AbortController();
    loadEngineInfo(controller.signal);
    return () => controller.abort();
  }, [loadEngineInfo]);

  const handleRefreshAll = () => {
    loadConfig();
    refreshModels();
    loadUsage();
    loadFeatures();
    loadEngineInfo();
  };

  const handleToggleFeature = async (feature: ExperimentalFeature) => {
    const nextEnabled = !feature.enabled;
    setTogglingFeature(feature.name);
    setFeatureNotice(null);
    setFeatures((prev) =>
      prev.map((item) => (item.name === feature.name ? { ...item, enabled: nextEnabled } : item)),
    );
    try {
      const res = await client.setExperimentalFeatureEnablement({
        [feature.name]: nextEnabled,
      });
      const confirmed = res.enablement?.[feature.name] ?? nextEnabled;
      setFeatures((prev) =>
        prev.map((item) => (item.name === feature.name ? { ...item, enabled: confirmed } : item)),
      );
      setFeatureNotice({
        ok: true,
        message: `已${confirmed ? "启用" : "关闭"}实验特性「${feature.displayName || feature.name}」`,
      });
    } catch (e) {
      setFeatures((prev) =>
        prev.map((item) => (item.name === feature.name ? { ...item, enabled: feature.enabled } : item)),
      );
      setFeatureNotice({
        ok: false,
        message: `切换「${feature.name}」失败：${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      setTogglingFeature(null);
    }
  };

  const handleEngineUpdate = async (applyNow: boolean) => {
    setEngineSaving(true);
    setEngineNotice(null);
    try {
      const result = await updateGatewayEngine({
        engineKind: selectedEngine,
        acpCommand: acpCommand.trim(),
        acpArgs: acpArgs.trim(),
        acpEngineName: acpEngineName.trim() || "acp-stdio",
        applyNow,
      });
      setEngineInfo(result);
      setSelectedEngine(result.configured.engineKind);
      setAcpCommand(result.configured.acpCommand ?? "");
      setAcpArgs((result.configured.acpArgs ?? []).join(" "));
      setAcpEngineName(result.configured.acpEngineName || "acp-stdio");
      if (result.switched) {
        setEngineNotice({
          ok: true,
          message: `已成功热切换内核引擎为「${result.active.engineKind}」`,
        });
      } else if (result.restartRequired) {
        setEngineNotice({
          ok: true,
          message: `已保存引擎配置为「${result.configured.engineKind}」，重启后生效`,
        });
      } else {
        setEngineNotice({
          ok: true,
          message: `引擎配置已保存并保持当前「${result.active.engineKind}」运行`,
        });
      }
    } catch (e) {
      setEngineNotice({
        ok: false,
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setEngineSaving(false);
    }
  };

  const handleWriteKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedKey = keyPath.trim();
    if (!trimmedKey) {
      setSaveStatus({ ok: false, message: "配置键路径不能为空（出于安全考虑，禁止覆盖根对象）。" });
      return;
    }
    setSaving(true);
    setSaveStatus(null);
    try {
      const parsedValue = JSON.parse(rawValue);
      await client.writeConfigValue(trimmedKey, parsedValue, "replace");
      await Promise.all([loadConfig(), refreshConfig()]);
      setSaveStatus({ ok: true, message: `已成功更新「${trimmedKey}」` });
    } catch (e) {
      if (e instanceof SyntaxError) {
        setSaveStatus({ ok: false, message: `配置值必须是合法 JSON（例如 "high"、true、null）：${e.message}` });
      } else {
        setSaveStatus({ ok: false, message: String(e) });
      }
    } finally {
      setSaving(false);
    }
  };

  const filteredFeatures = useMemo(() => {
    const query = featureQuery.trim().toLowerCase();
    return features.filter((item) => {
      if (stageFilter !== "all" && item.stage !== stageFilter) return false;
      if (!query) return true;
      return (
        item.name.toLowerCase().includes(query) ||
        (item.displayName ?? "").toLowerCase().includes(query) ||
        (item.description ?? "").toLowerCase().includes(query)
      );
    });
  }, [features, stageFilter, featureQuery]);

  const recentDailyBuckets = useMemo(() => {
    const raw = usageData?.dailyUsageBuckets ?? [];
    return [...raw].slice(-7).reverse();
  }, [usageData]);

  const maxBucketTokens = useMemo(() => {
    let max = 0;
    for (const bucket of recentDailyBuckets) {
      const num = toSafeNumber(bucket.tokens) ?? 0;
      if (num > max) max = num;
    }
    return max || 1;
  }, [recentDailyBuckets]);

  const primaryQuota = rateLimits?.rateLimits?.primary ?? null;
  const quotaRemaining = primaryQuota
    ? Math.max(0, 100 - Math.round(primaryQuota.usedPercent))
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 items-center justify-between border-b border-border-subtle px-4 pl-12 lg:pl-4">
        <h1 className="text-sm font-medium text-text-primary">配置管理</h1>
        <button
          type="button"
          onClick={handleRefreshAll}
          className="flex items-center gap-1.5 rounded-md bg-bg-elevated px-2.5 py-1.5 text-xs text-text-secondary hover:text-text-primary"
        >
          <RefreshCw className="h-3 w-3" /> 刷新
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-3xl space-y-4 min-w-0">
          <div className="rounded-lg border border-border-subtle bg-bg-surface p-4">
            <h2 className="mb-3 text-xs font-medium uppercase tracking-wide text-text-tertiary">
              服务端信息
            </h2>
            <dl className="space-y-2">
              <div className="flex justify-between gap-3 text-sm">
                <dt className="shrink-0 text-text-secondary">客户端标识</dt>
                <dd className="min-w-0 truncate font-mono text-text-primary">{serverInfo?.userAgent ?? "—"}</dd>
              </div>
              <div className="flex justify-between gap-3 text-sm">
                <dt className="shrink-0 text-text-secondary">运行平台</dt>
                <dd className="min-w-0 truncate font-mono text-text-primary">
                  {serverInfo ? `${serverInfo.platformOs} / ${serverInfo.platformFamily}` : "—"}
                </dd>
              </div>
              <div className="flex justify-between gap-3 text-sm">
                <dt className="shrink-0 text-text-secondary">Codex 主目录</dt>
                <dd className="min-w-0 truncate font-mono text-text-primary">{serverInfo?.codexHome ?? "—"}</dd>
              </div>
              <div className="flex justify-between gap-3 text-sm">
                <dt className="shrink-0 text-text-secondary">可用模型数</dt>
                <dd className="flex items-center gap-1 font-mono text-text-primary">
                  <Cpu className="h-3.5 w-3.5 text-accent" />
                  {models.length}
                </dd>
              </div>
            </dl>
          </div>

          {/* Account Token Usage (account/usage/read) */}
          <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-3.5 w-3.5 text-accent" />
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  账号用量统计
                </h2>
              </div>
              {quotaRemaining !== null && (
                <span className="rounded-full border border-border-default bg-bg-elevated px-2 py-0.5 font-mono text-[11px] text-text-secondary">
                  当前窗口配额剩余 {quotaRemaining}%
                </span>
              )}
            </div>

            {usageLoading ? (
              <div className="flex items-center gap-2 py-4 text-xs text-text-secondary">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在读取账号用量...
              </div>
            ) : usageData ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-md border border-border-subtle bg-bg-base p-2.5">
                    <div className="text-[11px] text-text-tertiary">累计 Token</div>
                    <div className="mt-1 font-mono text-base font-semibold text-text-primary">
                      {formatCompactTokens(usageData.summary.lifetimeTokens)}
                    </div>
                  </div>
                  <div className="rounded-md border border-border-subtle bg-bg-base p-2.5">
                    <div className="text-[11px] text-text-tertiary">单日峰值</div>
                    <div className="mt-1 font-mono text-base font-semibold text-text-primary">
                      {formatCompactTokens(usageData.summary.peakDailyTokens)}
                    </div>
                  </div>
                  <div className="rounded-md border border-border-subtle bg-bg-base p-2.5">
                    <div className="text-[11px] text-text-tertiary">最长单轮耗时</div>
                    <div className="mt-1 font-mono text-base font-semibold text-text-primary">
                      {formatDurationSec(usageData.summary.longestRunningTurnSec)}
                    </div>
                  </div>
                  <div className="rounded-md border border-border-subtle bg-bg-base p-2.5">
                    <div className="text-[11px] text-text-tertiary">连续活跃天数</div>
                    <div className="mt-1 font-mono text-base font-semibold text-text-primary">
                      {toSafeNumber(usageData.summary.currentStreakDays) ?? 0} 天
                      {toSafeNumber(usageData.summary.longestStreakDays) !== null && (
                        <span className="ml-1 text-[11px] font-normal text-text-tertiary">
                          (最高 {toSafeNumber(usageData.summary.longestStreakDays)})
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {recentDailyBuckets.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-text-tertiary">近期每日消耗</div>
                    <div className="space-y-1.5">
                      {recentDailyBuckets.map((bucket) => {
                        const val = toSafeNumber(bucket.tokens) ?? 0;
                        const widthPercent = Math.max(4, Math.round((val / maxBucketTokens) * 100));
                        return (
                          <div key={bucket.startDate} className="flex items-center gap-2 text-xs">
                            <span className="w-24 shrink-0 font-mono text-[11px] text-text-secondary">
                              {bucket.startDate}
                            </span>
                            <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-bg-elevated">
                              <div
                                className="h-full rounded-full bg-accent/80"
                                style={{ width: `${widthPercent}%` }}
                              />
                            </div>
                            <span className="w-16 shrink-0 text-right font-mono text-[11px] text-text-primary">
                              {formatCompactTokens(bucket.tokens)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-md border border-border-subtle bg-bg-base px-3 py-2.5 text-xs text-text-secondary space-y-1">
                <div>当前引擎或本地网关未提供详细账号用量（已自动降级展示基础状态）。</div>
                {usageUnavailableReason && (
                  <div className="font-mono text-[11px] text-text-tertiary break-all">
                    {usageUnavailableReason}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Experimental Features (experimentalFeature/list & experimentalFeature/enablement/set) */}
          <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FlaskConical className="h-3.5 w-3.5 text-accent" />
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  实验特性开关
                </h2>
                <span className="font-mono text-[11px] text-text-tertiary">
                  ({filteredFeatures.length}/{features.length})
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: "beta", label: "Beta" },
                    { id: "stable", label: "稳定" },
                    { id: "underDevelopment", label: "开发中" },
                    { id: "all", label: "全部" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStageFilter(tab.id)}
                    className={cn(
                      "rounded-md px-2 py-1 text-[11px] transition-colors",
                      stageFilter === tab.id
                        ? "bg-accent/20 font-medium text-accent"
                        : "bg-bg-elevated text-text-secondary hover:text-text-primary",
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary" />
              <input
                type="text"
                value={featureQuery}
                onChange={(e) => setFeatureQuery(e.target.value)}
                placeholder="搜索特性名称或描述..."
                className="w-full rounded-md border border-border-default bg-bg-base py-1.5 pl-8 pr-2.5 text-xs text-text-primary focus:border-accent/50 focus:outline-none"
              />
            </div>

            {featureNotice && (
              <div
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-2 text-xs",
                  featureNotice.ok
                    ? "border border-success/30 bg-success/10 text-success"
                    : "border border-danger/30 bg-danger/10 text-danger",
                )}
              >
                {featureNotice.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="min-w-0 break-words">{featureNotice.message}</span>
              </div>
            )}

            {featuresLoading ? (
              <div className="flex items-center gap-2 py-4 text-xs text-text-secondary">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在加载实验特性...
              </div>
            ) : featuresError ? (
              <div className="rounded-md border border-border-subtle bg-bg-base px-3 py-2.5 text-xs text-text-secondary">
                当前内核不支持实验特性列表（{featuresError}）。
              </div>
            ) : filteredFeatures.length === 0 ? (
              <div className="rounded-md border border-border-subtle bg-bg-base px-3 py-4 text-center text-xs text-text-tertiary">
                当前筛选条件下无匹配实验特性。
              </div>
            ) : (
              <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
                {filteredFeatures.map((feature) => {
                  const label = feature.displayName || feature.name;
                  const busy = togglingFeature === feature.name;
                  return (
                    <div
                      key={feature.name}
                      className="flex items-start justify-between gap-3 rounded-md border border-border-subtle bg-bg-base p-2.5"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-medium text-text-primary break-words">
                            {label}
                          </span>
                          <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-text-tertiary">
                            {STAGE_LABELS[feature.stage] ?? feature.stage}
                          </span>
                          {feature.defaultEnabled && (
                            <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent">
                              默认开启
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-text-tertiary break-all">
                          {feature.name}
                        </div>
                        {feature.description && (
                          <p className="text-[11px] text-text-secondary break-words">
                            {feature.description}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={feature.enabled}
                        aria-label={`切换实验特性 ${label}`}
                        disabled={busy}
                        onClick={() => handleToggleFeature(feature)}
                        className={cn(
                          "relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50",
                          feature.enabled
                            ? "border-accent bg-accent"
                            : "border-border-default bg-bg-elevated",
                        )}
                      >
                        <span
                          className={cn(
                            "inline-block h-3.5 w-3.5 transform rounded-full bg-bg-base transition-transform",
                            feature.enabled ? "translate-x-4" : "translate-x-0.5",
                          )}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {featuresCursor && !featuresLoading && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={loadMoreFeatures}
                  disabled={featuresLoadingMore}
                  className="flex items-center gap-1.5 rounded-md bg-bg-elevated px-2.5 py-1 text-xs text-text-secondary hover:text-text-primary disabled:opacity-50"
                >
                  {featuresLoadingMore && <Loader2 className="h-3 w-3 animate-spin" />}
                  加载更多特性
                </button>
              </div>
            )}
          </section>

          {/* Engine Visual Switcher (codex-v2 <-> acp-stdio) */}
          <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <PlugZap className="h-3.5 w-3.5 text-accent" />
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  内核引擎切换
                </h2>
              </div>
              {engineInfo && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="rounded-full border border-border-default bg-bg-elevated px-2 py-0.5 font-mono text-text-primary">
                    活跃: {engineInfo.active.engineKind} ({engineInfo.active.state})
                  </span>
                  {engineInfo.restartRequired && (
                    <span className="rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-warning">
                      已变更配置，重启或热切换后生效
                    </span>
                  )}
                </div>
              )}
            </div>

            {engineLoading ? (
              <div className="flex items-center gap-2 py-4 text-xs text-text-secondary">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在获取引擎状态...
              </div>
            ) : engineError ? (
              <div className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                获取引擎状态失败：{engineError}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setSelectedEngine("codex-v2")}
                    className={cn(
                      "rounded-md border p-3 text-left transition-colors",
                      selectedEngine === "codex-v2"
                        ? "border-accent bg-accent/10"
                        : "border-border-subtle bg-bg-base hover:border-border-default",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-text-primary">Codex V2 原生守护进程</span>
                      <span className="font-mono text-[10px] text-text-tertiary">codex-v2</span>
                    </div>
                    <p className="mt-1 text-[11px] text-text-secondary">
                      通过 ws+unix 直连托管 codex app-server，支持完整 V2 能力（审批、Review、用量与实验特性）。
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectedEngine("acp-stdio")}
                    className={cn(
                      "rounded-md border p-3 text-left transition-colors",
                      selectedEngine === "acp-stdio"
                        ? "border-accent bg-accent/10"
                        : "border-border-subtle bg-bg-base hover:border-border-default",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-text-primary">ACP Stdio 外部代理</span>
                      <span className="font-mono text-[10px] text-text-tertiary">acp-stdio</span>
                    </div>
                    <p className="mt-1 text-[11px] text-text-secondary">
                      接入遵循 stdio JSON-RPC 的第三方 Agent CLI，共享策略、预算、队列与事件总线。
                    </p>
                  </button>
                </div>

                {selectedEngine === "acp-stdio" && (
                  <div className="grid gap-2 sm:grid-cols-3">
                    <div className="space-y-1 sm:col-span-2">
                      <label className="text-[11px] text-text-tertiary">可执行命令（必填）</label>
                      <input
                        type="text"
                        value={acpCommand}
                        onChange={(e) => setAcpCommand(e.target.value)}
                        placeholder="例如 /usr/local/bin/acp-agent"
                        className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary focus:border-accent/50 focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-text-tertiary">显示名称</label>
                      <input
                        type="text"
                        value={acpEngineName}
                        onChange={(e) => setAcpEngineName(e.target.value)}
                        placeholder="acp-stdio"
                        className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary focus:border-accent/50 focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-3">
                      <label className="text-[11px] text-text-tertiary">启动参数（空格分隔）</label>
                      <input
                        type="text"
                        value={acpArgs}
                        onChange={(e) => setAcpArgs(e.target.value)}
                        placeholder="例如 --stdio --model default"
                        className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary focus:border-accent/50 focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {engineInfo?.active.runtime?.endpoint && (
                  <div className="text-[11px] text-text-tertiary break-all">
                    当前端点：<code className="font-mono text-text-secondary">{engineInfo.active.runtime.endpoint}</code>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={engineSaving}
                    onClick={() => handleEngineUpdate(false)}
                    className="flex items-center gap-1.5 rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-primary hover:bg-bg-elevated/80 disabled:opacity-40"
                  >
                    {engineSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                    保存配置
                  </button>
                  {engineInfo?.hotSwitchSupported && (
                    <button
                      type="button"
                      disabled={engineSaving}
                      onClick={() => handleEngineUpdate(true)}
                      className="flex items-center gap-1.5 rounded-md bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30 disabled:opacity-40"
                    >
                      {engineSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : <PlugZap className="h-3 w-3" />}
                      保存并立即热切换
                    </button>
                  )}
                </div>

                {engineNotice && (
                  <div
                    className={cn(
                      "flex items-center gap-1.5 rounded-md px-3 py-2 text-xs",
                      engineNotice.ok
                        ? "border border-success/30 bg-success/10 text-success"
                        : "border border-danger/30 bg-danger/10 text-danger",
                    )}
                  >
                    {engineNotice.ok ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="min-w-0 break-words">{engineNotice.message}</span>
                  </div>
                )}
              </div>
            )}
          </section>

          <MagpieSyncSection />

          <form
            onSubmit={handleWriteKey}
            className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3"
          >
            <div className="flex items-center gap-2">
              <Settings className="h-3.5 w-3.5 text-accent" />
              <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                更新指定配置项
              </h2>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={keyPath}
                onChange={(e) => setKeyPath(e.target.value)}
                placeholder="例如 model_reasoning_effort"
                className="rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary focus:border-accent/50 focus:outline-none"
              />
              <input
                type="text"
                value={rawValue}
                onChange={(e) => setRawValue(e.target.value)}
                placeholder='JSON 值，例如 "high" 或 null'
                className="rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary focus:border-accent/50 focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-text-tertiary">
                通过 <code className="font-mono">config/value/write</code> 写入单个配置项，不会覆盖其他无关配置。
              </span>
              <button
                type="submit"
                disabled={saving}
                className="flex shrink-0 items-center gap-1.5 rounded-md bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30 disabled:opacity-40"
              >
                {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                应用
              </button>
            </div>
            {saveStatus && (
              <div
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-2 text-xs",
                  saveStatus.ok
                    ? "border border-success/30 bg-success/10 text-success"
                    : "border border-danger/30 bg-danger/10 text-danger",
                )}
              >
                {saveStatus.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5" />
                )}
                {saveStatus.message}
              </div>
            )}
          </form>

          <div className="rounded-lg border border-border-subtle bg-bg-surface p-4">
            <div className="mb-3 flex items-center gap-2">
              <Settings className="h-3.5 w-3.5 text-text-tertiary" />
              <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                当前生效配置（只读）
              </h2>
            </div>

            {loading && (
              <div className="flex items-center gap-2 py-8 text-sm text-text-secondary">
                <Loader2 className="h-4 w-4 animate-spin" /> 正在加载配置...
              </div>
            )}

            {error && (
              <div className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
                {error}
              </div>
            )}

            {!loading && !error && !!configData && (
              <pre className="max-h-[420px] overflow-auto rounded-md bg-bg-base p-3 font-mono text-xs text-text-secondary">
                {JSON.stringify(configData, null, 2)}
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
