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
  X,
} from "lucide-react";
import { useCodex } from "@/contexts/CodexContext";
import { cn } from "@/lib/utils";
import type { McpServerConnectionStatus, McpServerStatus, RateLimitWindow } from "@/lib/types";
import { EvolutionInbox } from "@/components/EvolutionInbox";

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

export default function ToolsPage() {
  const {
    initialized,
    skills,
    mcpServers,
    rateLimits,
    refreshSkills,
    refreshMcpServers,
    refreshRateLimits,
    toggleSkill,
    reloadMcpServers,
  } = useCodex();

  const [refreshing, setRefreshing] = useState(false);
  const [reloadingMcp, setReloadingMcp] = useState(false);
  const [togglingPath, setTogglingPath] = useState<string | null>(null);
  const [skillQuery, setSkillQuery] = useState("");
  const [statusNotice, setStatusNotice] = useState<{ ok: boolean; message: string } | null>(null);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        refreshSkills(undefined, true),
        refreshMcpServers(),
        refreshRateLimits(),
      ]);
    } finally {
      setRefreshing(false);
    }
  }, [refreshSkills, refreshMcpServers, refreshRateLimits]);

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

          <EvolutionInbox />
        </div>
      </div>
    </div>
  );
}
