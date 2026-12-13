import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Wrench,
  Sparkles,
  RefreshCw,
  Loader2,
  Search,
  ChevronRight,
  Gauge,
  AlertCircle,
  CheckCircle2,
  Plug,
  Webhook,
  Blocks,
  X,
} from "lucide-react";
import {
  useCodexActions,
  useCodexRateLimits,
  useCodexRuntime,
} from "@/contexts/CodexContext";
import { cn } from "@/lib/utils";
import type { McpServerConnectionStatus, McpServerStatus, RateLimitWindow } from "@/lib/types";
import type { HookEventName } from "@/lib/protocol/generated/v2/HookEventName";
import type { HookMetadata } from "@/lib/protocol/generated/v2/HookMetadata";
import type { HookSource } from "@/lib/protocol/generated/v2/HookSource";
import type { HookTrustStatus } from "@/lib/protocol/generated/v2/HookTrustStatus";
import type { HooksListEntry } from "@/lib/protocol/generated/v2/HooksListEntry";
import type { MarketplaceLoadErrorInfo } from "@/lib/protocol/generated/v2/MarketplaceLoadErrorInfo";
import type { PluginMarketplaceEntry } from "@/lib/protocol/generated/v2/PluginMarketplaceEntry";
import type { PluginSummary } from "@/lib/protocol/generated/v2/PluginSummary";

function formatResetTime(resetsAt: number | null): string {
  if (!resetsAt) return "";
  const ms = resetsAt > 1e12 ? resetsAt : resetsAt * 1000;
  const diffMin = Math.max(0, Math.round((ms - Date.now()) / 60_000));
  if (diffMin < 60) return `${diffMin}分钟后重置`;
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hours < 24) return `${hours}小时 ${mins}分钟后重置`;
  const days = Math.floor(hours / 24);
  return `${days}天 ${hours % 24}小时后重置`;
}

function formatWindowLabel(mins: number | null, fallback: string): string {
  if (!mins) return fallback;
  if (mins >= 1440) return `${Math.round(mins / 1440)}天窗口`;
  if (mins >= 60) return `${Math.round(mins / 60)}小时窗口`;
  return `${mins}分钟窗口`;
}

function RateLimitBar({ label, window }: { label: string; window: RateLimitWindow }) {
  const used = Math.min(100, Math.max(0, Math.round(window.usedPercent)));
  const remaining = 100 - used;
  const tone =
    used >= 90 ? "bg-danger" : used >= 75 ? "bg-warning" : "bg-accent";

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-text-secondary">
          {formatWindowLabel(window.windowDurationMins, label)}
        </span>
        <span className="font-mono text-text-primary">
          剩余 {remaining}%
          {window.resetsAt ? (
            <span className="ml-2 text-text-tertiary">{formatResetTime(window.resetsAt)}</span>
          ) : null}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-elevated">
        <div className={cn("h-full rounded-full transition-all", tone)} style={{ width: `${used}%` }} />
      </div>
    </div>
  );
}

const MCP_STATUS_STYLE: Record<McpServerConnectionStatus | "unknown", { dot: string; label: string }> = {
  connected: { dot: "bg-success", label: "已连接" },
  starting: { dot: "bg-warning pulse-dot", label: "启动中" },
  notStarted: { dot: "bg-text-tertiary", label: "空闲" },
  authenticationRequired: { dot: "bg-warning", label: "需要认证" },
  failed: { dot: "bg-danger", label: "连接失败" },
  cancelled: { dot: "bg-text-tertiary", label: "已取消" },
  disabled: { dot: "bg-text-tertiary", label: "已禁用" },
  unknown: { dot: "bg-info", label: "已配置" },
};

const MCP_AUTH_LABELS: Record<string, string> = {
  unsupported: "无需认证",
  notLoggedIn: "未登录",
  bearerToken: "Bearer Token",
  oAuth: "OAuth",
};

const SKILL_SCOPE_LABELS: Record<string, string> = {
  user: "用户",
  repo: "仓库",
  system: "系统",
  admin: "管理员",
};

function McpServerCard({ server }: { server: McpServerStatus }) {
  const [expanded, setExpanded] = useState(false);
  const toolEntries = useMemo(() => Object.entries(server.tools ?? {}), [server.tools]);
  const statusKey = server.runtimeStatus ?? "unknown";
  const status = MCP_STATUS_STYLE[statusKey] ?? MCP_STATUS_STYLE.unknown;

  return (
    <div className="rounded-lg border border-border-subtle bg-bg-base/70 p-3">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <ChevronRight
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-text-tertiary transition-transform",
              expanded && "rotate-90",
            )}
          />
          <Plug className="h-3.5 w-3.5 shrink-0 text-info" />
          <span className="truncate font-mono text-xs font-medium text-text-primary">
            {server.name}
          </span>
          <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-text-tertiary">
            {toolEntries.length} 个工具
          </span>
          {server.httpOrigin && (
            <span className="hidden truncate font-mono text-[10px] text-text-tertiary sm:inline">
              {server.httpOrigin}
            </span>
          )}
        </button>
        <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-text-secondary">
          <span className={cn("h-2 w-2 rounded-full", status.dot)} />
          {status.label}
        </span>
      </div>

      {server.toolsError && (
        <div className="mt-2 flex items-start gap-1.5 rounded border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger">
          <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
          <span className="break-words">{server.toolsError}</span>
        </div>
      )}

      {expanded && (
        <div className="mt-2.5 space-y-1.5 border-t border-border-subtle pt-2.5">
          <div className="flex flex-wrap gap-3 text-[11px] text-text-tertiary">
            <span>认证：<span className="font-mono text-text-secondary">{MCP_AUTH_LABELS[server.authStatus] ?? server.authStatus}</span></span>
            <span>资源：<span className="font-mono text-text-secondary">{server.resources.length}</span></span>
            {server.serverInfo?.version && (
              <span>版本：<span className="font-mono text-text-secondary">{server.serverInfo.version}</span></span>
            )}
          </div>
          {toolEntries.length > 0 ? (
            <div className="grid gap-1 sm:grid-cols-2">
              {toolEntries.map(([name, tool]) => (
                <div
                  key={name}
                  className="rounded border border-border-subtle bg-bg-surface px-2 py-1.5 text-[11px]"
                >
                  <div className="truncate font-mono text-text-primary">{name}</div>
                  {tool?.description && (
                    <div className="mt-0.5 line-clamp-2 text-[10px] text-text-tertiary">
                      {tool.description}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-text-tertiary">暂未暴露任何工具。</p>
          )}
        </div>
      )}
    </div>
  );
}

const HOOK_EVENT_LABELS: Record<HookEventName, string> = {
  sessionStart: "会话启动",
  sessionEnd: "会话结束",
  userPromptSubmit: "用户输入",
  preModelRequest: "模型请求前",
  postModelRequest: "模型响应后",
  preToolUse: "工具调用前",
  postToolUse: "工具调用后",
  permissionRequest: "权限审批",
  preCompact: "上下文压缩前",
  postCompact: "上下文压缩后",
  subagentStart: "子代理启动",
  subagentStop: "子代理结束",
  stop: "轮次结束",
  interrupt: "执行中断",
};

const HOOK_SOURCE_LABELS: Record<HookSource, string> = {
  user: "用户",
  project: "项目",
  plugin: "插件",
  system: "系统",
  mdm: "MDM",
  sessionFlags: "会话参数",
  cloudRequirements: "云端策略",
  cloudManagedConfig: "云端配置",
  legacyManagedConfigFile: "托管文件",
  legacyManagedConfigMdm: "托管 MDM",
  unknown: "未知",
};

const HOOK_TRUST_LABELS: Record<HookTrustStatus, string> = {
  trusted: "已信任",
  managed: "受管",
  untrusted: "未信任",
  modified: "已变更",
};

function formatHookHandler(hook: HookMetadata): string {
  switch (hook.handlerType) {
    case "command":
      return hook.command;
    case "mcpTool":
      return `${hook.server} / ${hook.tool}`;
    case "prompt":
      return "Prompt 钩子";
    case "agent":
      return "Agent 钩子";
    default:
      return "未知处理器";
  }
}

interface FlattenedPluginItem {
  key: string;
  marketplaceName: string;
  plugin: PluginSummary;
}

export default function ToolsPage() {
  const {
    client,
    refreshSkills,
    refreshMcpServers,
    refreshRateLimits,
    toggleSkill,
    reloadMcpServers,
  } = useCodexActions();
  const {
    initialized,
    skills,
    mcpServers,
  } = useCodexRuntime();
  const { rateLimits } = useCodexRateLimits();

  const [refreshing, setRefreshing] = useState(false);
  const [reloadingMcp, setReloadingMcp] = useState(false);
  const [togglingPath, setTogglingPath] = useState<string | null>(null);
  const [skillQuery, setSkillQuery] = useState("");
  const [statusNotice, setStatusNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const [hookEntries, setHookEntries] = useState<HooksListEntry[]>([]);
  const [hooksError, setHooksError] = useState<string | null>(null);
  const [hookQuery, setHookQuery] = useState("");
  const [installedMarketplaces, setInstalledMarketplaces] = useState<PluginMarketplaceEntry[]>([]);
  const [catalogMarketplaces, setCatalogMarketplaces] = useState<PluginMarketplaceEntry[]>([]);
  const [pluginLoadErrors, setPluginLoadErrors] = useState<MarketplaceLoadErrorInfo[]>([]);
  const [pluginsError, setPluginsError] = useState<string | null>(null);
  const [pluginTab, setPluginTab] = useState<"installed" | "catalog">("installed");
  const [pluginQuery, setPluginQuery] = useState("");

  const loadHooksAndPlugins = useCallback(
    async (forceRefetch = false) => {
      setHooksError(null);
      setPluginsError(null);
      const [hooksResult, installedResult, catalogResult] = await Promise.allSettled([
        client.listHooks({}),
        client.listInstalledPlugins(),
        client.listPlugins({ marketplaceKinds: ["local"], forceRefetch }),
      ]);

      if (hooksResult.status === "fulfilled") {
        setHookEntries(hooksResult.value?.data ?? []);
      } else {
        setHookEntries([]);
        setHooksError(String(hooksResult.reason));
      }

      const mergedErrors: MarketplaceLoadErrorInfo[] = [];
      let pluginFailCount = 0;
      if (installedResult.status === "fulfilled") {
        setInstalledMarketplaces(installedResult.value?.marketplaces ?? []);
        mergedErrors.push(...(installedResult.value?.marketplaceLoadErrors ?? []));
      } else {
        setInstalledMarketplaces([]);
        pluginFailCount += 1;
      }

      if (catalogResult.status === "fulfilled") {
        setCatalogMarketplaces(catalogResult.value?.marketplaces ?? []);
        mergedErrors.push(...(catalogResult.value?.marketplaceLoadErrors ?? []));
      } else {
        setCatalogMarketplaces([]);
        pluginFailCount += 1;
      }

      const dedupErrors = new Map<string, MarketplaceLoadErrorInfo>();
      for (const err of mergedErrors) {
        dedupErrors.set(`${err.marketplacePath}:${err.message}`, err);
      }
      setPluginLoadErrors(Array.from(dedupErrors.values()));

      if (pluginFailCount === 2) {
        const reason =
          installedResult.status === "rejected"
            ? installedResult.reason
            : catalogResult.status === "rejected"
              ? catalogResult.reason
              : "未知错误";
        setPluginsError(String(reason));
      }
    },
    [client],
  );

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        refreshSkills(undefined, true),
        refreshMcpServers(),
        refreshRateLimits(),
        loadHooksAndPlugins(false),
      ]);
    } finally {
      setRefreshing(false);
    }
  }, [refreshSkills, refreshMcpServers, refreshRateLimits, loadHooksAndPlugins]);

  useEffect(() => {
    if (!initialized) return;
    refreshAll();
  }, [initialized, refreshAll]);

  const handleReloadMcp = async () => {
    setReloadingMcp(true);
    setStatusNotice(null);
    try {
      await reloadMcpServers();
      setStatusNotice({ ok: true, message: "MCP 服务已重新加载。" });
    } catch (e) {
      setStatusNotice({ ok: false, message: `重新加载 MCP 失败：${String(e)}` });
    } finally {
      setReloadingMcp(false);
    }
  };

  const handleToggleSkill = async (skill: (typeof skills)[number]) => {
    setTogglingPath(skill.path);
    setStatusNotice(null);
    try {
      await toggleSkill(skill, !skill.enabled);
      setStatusNotice({
        ok: true,
        message: `${skill.name} ${!skill.enabled ? "已启用" : "已禁用"}。`,
      });
    } catch (e) {
      setStatusNotice({ ok: false, message: `技能状态更新失败：${String(e)}` });
    } finally {
      setTogglingPath(null);
    }
  };

  const filteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (skill) =>
        skill.name.toLowerCase().includes(q) ||
        skill.description.toLowerCase().includes(q) ||
        skill.path.toLowerCase().includes(q),
    );
  }, [skills, skillQuery]);

  const enabledSkillCount = useMemo(
    () => skills.filter((skill) => skill.enabled).length,
    [skills],
  );

  const flattenedHooks = useMemo(() => {
    const list: Array<{ cwd: string; hook: HookMetadata }> = [];
    for (const entry of hookEntries) {
      for (const hook of entry.hooks ?? []) {
        list.push({ cwd: entry.cwd, hook });
      }
    }
    return list;
  }, [hookEntries]);

  const filteredHooks = useMemo(() => {
    const q = hookQuery.trim().toLowerCase();
    if (!q) return flattenedHooks;
    return flattenedHooks.filter(({ hook, cwd }) => {
      const label = HOOK_EVENT_LABELS[hook.eventName] ?? hook.eventName;
      const handlerText = formatHookHandler(hook);
      return (
        hook.eventName.toLowerCase().includes(q) ||
        label.toLowerCase().includes(q) ||
        handlerText.toLowerCase().includes(q) ||
        (hook.matcher ?? "").toLowerCase().includes(q) ||
        (hook.sourcePath ?? "").toLowerCase().includes(q) ||
        cwd.toLowerCase().includes(q)
      );
    });
  }, [flattenedHooks, hookQuery]);

  const hookWarningsAndErrors = useMemo(() => {
    const warnings: string[] = [];
    const errors: Array<{ path: string; message: string }> = [];
    for (const entry of hookEntries) {
      warnings.push(...(entry.warnings ?? []));
      errors.push(...(entry.errors ?? []));
    }
    return { warnings, errors };
  }, [hookEntries]);

  const installedPlugins = useMemo<FlattenedPluginItem[]>(() => {
    const items: FlattenedPluginItem[] = [];
    for (const marketplace of installedMarketplaces) {
      for (const plugin of marketplace.plugins ?? []) {
        items.push({
          key: `${marketplace.name}:${plugin.id}`,
          marketplaceName: marketplace.interface?.displayName || marketplace.name,
          plugin,
        });
      }
    }
    return items;
  }, [installedMarketplaces]);

  const catalogPlugins = useMemo<FlattenedPluginItem[]>(() => {
    const items: FlattenedPluginItem[] = [];
    for (const marketplace of catalogMarketplaces) {
      for (const plugin of marketplace.plugins ?? []) {
        items.push({
          key: `${marketplace.name}:${plugin.id}`,
          marketplaceName: marketplace.interface?.displayName || marketplace.name,
          plugin,
        });
      }
    }
    return items;
  }, [catalogMarketplaces]);

  const activePluginItems = pluginTab === "installed" ? installedPlugins : catalogPlugins;

  const filteredPlugins = useMemo(() => {
    const q = pluginQuery.trim().toLowerCase();
    if (!q) return activePluginItems;
    return activePluginItems.filter(({ marketplaceName, plugin }) => {
      const displayName = plugin.interface?.displayName || plugin.name;
      const desc = plugin.interface?.shortDescription || "";
      const category = plugin.interface?.category || "";
      return (
        displayName.toLowerCase().includes(q) ||
        plugin.name.toLowerCase().includes(q) ||
        desc.toLowerCase().includes(q) ||
        category.toLowerCase().includes(q) ||
        marketplaceName.toLowerCase().includes(q) ||
        (plugin.keywords ?? []).some((kw) => kw.toLowerCase().includes(q))
      );
    });
  }, [activePluginItems, pluginQuery]);

  const primaryWindow = rateLimits?.rateLimits?.primary ?? null;
  const secondaryWindow = rateLimits?.rateLimits?.secondary ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border-subtle px-4 pl-12 lg:pl-4">
        <div className="flex items-center gap-2">
          <Wrench className="h-4 w-4 text-accent" />
          <h1 className="text-sm font-medium text-text-primary">工具、技能与配额</h1>
        </div>
        <button
          type="button"
          onClick={refreshAll}
          disabled={refreshing}
          className="flex items-center gap-1.5 rounded-md bg-bg-elevated px-2.5 py-1.5 text-xs text-text-secondary hover:text-text-primary disabled:opacity-50"
        >
          <RefreshCw className={cn("h-3 w-3", refreshing && "animate-spin")} />
          刷新
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-4xl space-y-4">
          {statusNotice && (
            <div
              className={cn(
                "flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs",
                statusNotice.ok
                  ? "border-success/30 bg-success/10 text-success"
                  : "border-danger/30 bg-danger/10 text-danger",
              )}
            >
              <div className="flex items-center gap-1.5">
                {statusNotice.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>{statusNotice.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setStatusNotice(null)}
                className="rounded p-0.5 hover:bg-bg-elevated"
                aria-label="关闭提示"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* Quota & Rate Limits */}
          <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Gauge className="h-3.5 w-3.5 text-accent" />
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  账号速率限制
                </h2>
              </div>
              {rateLimits?.rateLimits?.planType && (
                <span className="rounded bg-accent/15 px-2 py-0.5 font-mono text-[10px] uppercase text-accent">
                  {rateLimits.rateLimits.planType}
                </span>
              )}
            </div>

            {primaryWindow || secondaryWindow ? (
              <div className="space-y-3">
                {primaryWindow && <RateLimitBar label="主配额" window={primaryWindow} />}
                {secondaryWindow && <RateLimitBar label="副配额" window={secondaryWindow} />}
              </div>
            ) : (
              <p className="text-xs text-text-tertiary">
                当前账号或模型提供方暂不提供速率限制数据。
              </p>
            )}
          </section>

          {/* MCP Servers */}
          <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Plug className="h-3.5 w-3.5 text-info" />
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  MCP 服务 ({mcpServers.length})
                </h2>
              </div>
              <button
                type="button"
                onClick={handleReloadMcp}
                disabled={reloadingMcp}
                className="flex items-center gap-1.5 rounded-md border border-border-subtle bg-bg-elevated px-2.5 py-1 text-xs text-text-secondary hover:text-text-primary disabled:opacity-50"
              >
                {reloadingMcp ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                重载 MCP
              </button>
            </div>

            {mcpServers.length === 0 ? (
              <p className="text-xs text-text-tertiary">
                暂未配置或发现任何 MCP 服务。
              </p>
            ) : (
              <div className="space-y-2">
                {mcpServers.map((server) => (
                  <McpServerCard key={server.name} server={server} />
                ))}
              </div>
            )}
          </section>

          {/* Skills */}
          <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-3.5 w-3.5 text-accent" />
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  技能 ({enabledSkillCount}/{skills.length} 已启用)
                </h2>
              </div>
              <div className="relative w-full sm:w-60">
                <Search className="absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-text-tertiary" />
                <input
                  type="text"
                  value={skillQuery}
                  onChange={(e) => setSkillQuery(e.target.value)}
                  placeholder="筛选技能..."
                  className="w-full rounded-md border border-border-subtle bg-bg-base py-1 pl-7 pr-6 text-xs text-text-primary placeholder:text-text-tertiary focus:border-accent/50 focus:outline-none"
                />
                {skillQuery && (
                  <button
                    type="button"
                    onClick={() => setSkillQuery("")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            {filteredSkills.length === 0 ? (
              <p className="text-xs text-text-tertiary">
                {skills.length === 0
                  ? "当前工作区未发现技能。"
                  : `未找到匹配“${skillQuery}”的技能。`}
              </p>
            ) : (
              <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-bg-base/60">
                {filteredSkills.map((skill) => (
                  <div
                    key={skill.path}
                    className="flex items-start justify-between gap-3 px-3 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-medium text-text-primary">
                          ${skill.name}
                        </span>
                        <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-tertiary">
                          {SKILL_SCOPE_LABELS[skill.scope] ?? skill.scope}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-text-secondary">
                        {skill.shortDescription || skill.description || "暂无描述"}
                      </p>
                      <p className="mt-0.5 truncate font-mono text-[10px] text-text-tertiary">
                        {skill.path}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleSkill(skill)}
                      disabled={togglingPath === skill.path}
                      className={cn(
                        "shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50",
                        skill.enabled
                          ? "bg-accent/20 text-accent hover:bg-accent/30"
                          : "bg-bg-elevated text-text-tertiary hover:text-text-primary",
                      )}
                    >
                      {togglingPath === skill.path
                        ? "..."
                        : skill.enabled
                          ? "已启用"
                          : "已禁用"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Lifecycle Hooks (hooks/list) */}
          <section
            data-testid="tools-hooks-section"
            className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Webhook className="h-3.5 w-3.5 text-accent" />
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  生命周期钩子 ({flattenedHooks.filter((item) => item.hook.enabled).length}/{flattenedHooks.length} 已启用)
                </h2>
              </div>
              {flattenedHooks.length > 0 && (
                <div className="relative w-full sm:w-60">
                  <Search className="absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-text-tertiary" />
                  <input
                    type="text"
                    value={hookQuery}
                    onChange={(e) => setHookQuery(e.target.value)}
                    placeholder="筛选钩子事件或命令..."
                    className="w-full rounded-md border border-border-subtle bg-bg-base py-1 pl-7 pr-6 text-xs text-text-primary placeholder:text-text-tertiary focus:border-accent/50 focus:outline-none"
                  />
                  {hookQuery && (
                    <button
                      type="button"
                      onClick={() => setHookQuery("")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
            </div>

            {hooksError && (
              <div className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                加载钩子失败：{hooksError}
              </div>
            )}

            {hookWarningsAndErrors.errors.length > 0 && (
              <div className="space-y-1 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                {hookWarningsAndErrors.errors.map((err, idx) => (
                  <div key={`${err.path}:${idx}`} className="font-mono text-[11px]">
                    {err.path}: {err.message}
                  </div>
                ))}
              </div>
            )}

            {hookWarningsAndErrors.warnings.length > 0 && (
              <div className="space-y-1 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
                {hookWarningsAndErrors.warnings.map((warn, idx) => (
                  <div key={idx}>{warn}</div>
                ))}
              </div>
            )}

            {!hooksError && filteredHooks.length === 0 ? (
              <p className="text-xs text-text-tertiary">
                {flattenedHooks.length === 0
                  ? "当前会话与配置中未注册生命周期钩子。"
                  : `未找到匹配“${hookQuery}”的钩子。`}
              </p>
            ) : (
              <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-bg-base/60">
                {filteredHooks.map(({ hook }) => (
                  <div
                    key={hook.key}
                    className="flex items-start justify-between gap-3 px-3 py-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                          {HOOK_EVENT_LABELS[hook.eventName] ?? hook.eventName}
                        </span>
                        <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-text-secondary">
                          {hook.handlerType}
                        </span>
                        <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-tertiary">
                          {HOOK_SOURCE_LABELS[hook.source] ?? hook.source}
                        </span>
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 text-[10px]",
                            hook.trustStatus === "trusted" || hook.trustStatus === "managed"
                              ? "bg-success/10 text-success"
                              : "bg-warning/10 text-warning",
                          )}
                        >
                          {HOOK_TRUST_LABELS[hook.trustStatus] ?? hook.trustStatus}
                        </span>
                        {hook.matcher && (
                          <span className="font-mono text-[10px] text-text-tertiary">
                            匹配: {hook.matcher}
                          </span>
                        )}
                      </div>
                      <p className="truncate font-mono text-xs text-text-primary" title={formatHookHandler(hook)}>
                        {formatHookHandler(hook)}
                      </p>
                      <p className="truncate font-mono text-[10px] text-text-tertiary">
                        {hook.sourcePath}
                      </p>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                        hook.enabled
                          ? "bg-success/15 text-success"
                          : "bg-bg-elevated text-text-tertiary",
                      )}
                    >
                      {hook.enabled ? "已启用" : "已禁用"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Plugins (plugin/installed & plugin/list) */}
          <section
            data-testid="tools-plugins-section"
            className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Blocks className="h-3.5 w-3.5 text-accent" />
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  插件与市场 (已装 {installedPlugins.length} · 目录 {catalogPlugins.length})
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex rounded-md border border-border-subtle bg-bg-base p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPluginTab("installed")}
                    className={cn(
                      "rounded px-2 py-0.5 transition-colors",
                      pluginTab === "installed"
                        ? "bg-accent/20 text-accent font-medium"
                        : "text-text-tertiary hover:text-text-primary",
                    )}
                  >
                    已安装 ({installedPlugins.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPluginTab("catalog")}
                    className={cn(
                      "rounded px-2 py-0.5 transition-colors",
                      pluginTab === "catalog"
                        ? "bg-accent/20 text-accent font-medium"
                        : "text-text-tertiary hover:text-text-primary",
                    )}
                  >
                    全部目录 ({catalogPlugins.length})
                  </button>
                </div>
                <div className="relative w-full sm:w-52">
                  <Search className="absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-text-tertiary" />
                  <input
                    type="text"
                    value={pluginQuery}
                    onChange={(e) => setPluginQuery(e.target.value)}
                    placeholder="筛选插件..."
                    className="w-full rounded-md border border-border-subtle bg-bg-base py-1 pl-7 pr-6 text-xs text-text-primary placeholder:text-text-tertiary focus:border-accent/50 focus:outline-none"
                  />
                  {pluginQuery && (
                    <button
                      type="button"
                      onClick={() => setPluginQuery("")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {pluginsError && (
              <div className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                加载插件目录失败：{pluginsError}
              </div>
            )}

            {pluginLoadErrors.length > 0 && (
              <div className="space-y-1 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
                {pluginLoadErrors.map((err, idx) => (
                  <div key={`${err.marketplacePath}:${idx}`} className="font-mono text-[11px]">
                    市场加载告警 ({err.marketplacePath}): {err.message}
                  </div>
                ))}
              </div>
            )}

            {!pluginsError && filteredPlugins.length === 0 ? (
              <p className="text-xs text-text-tertiary">
                {activePluginItems.length === 0
                  ? pluginTab === "installed"
                    ? "当前未安装任何 Codex 插件。"
                    : "当前插件市场目录为空。"
                  : `未找到匹配“${pluginQuery}”的插件。`}
              </p>
            ) : (
              <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-bg-base/60">
                {filteredPlugins.map(({ key, marketplaceName, plugin }) => {
                  const displayName = plugin.interface?.displayName || plugin.name;
                  const version = plugin.localVersion || plugin.version;
                  return (
                    <div
                      key={key}
                      className="flex items-start justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-medium text-text-primary">
                            {displayName}
                          </span>
                          {version && (
                            <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-text-tertiary">
                              v{version}
                            </span>
                          )}
                          <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-tertiary">
                            {marketplaceName}
                          </span>
                          {plugin.interface?.category && (
                            <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent">
                              {plugin.interface.category}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-text-secondary">
                          {plugin.interface?.shortDescription || "暂无插件说明"}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-text-tertiary">
                          <span>{plugin.id}</span>
                          {plugin.interface?.developerName && (
                            <span>· {plugin.interface.developerName}</span>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {plugin.installed && (
                          <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-medium text-accent">
                            已安装
                          </span>
                        )}
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[10px] font-medium",
                            plugin.enabled
                              ? "bg-success/15 text-success"
                              : "bg-bg-elevated text-text-tertiary",
                          )}
                        >
                          {plugin.enabled ? "已启用" : "未启用"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

        </div>
      </div>
    </div>
  );
}
