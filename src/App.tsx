import { lazy, Suspense, useState, useEffect } from "react";
import { Routes, Route, NavLink, useLocation } from "react-router-dom";
import {
  Terminal,
  Settings,
  Code2,
  ChevronLeft,
  PanelLeftOpen,
  PanelRightClose,
  Wrench,
  Zap,
  ShieldCheck,
  Brain,
} from "lucide-react";
import { CodexProvider, useCodex } from "@/contexts/CodexContext";
import { cn } from "@/lib/utils";
import type { ConnectionState } from "@/lib/codex-client";
import {
  THEMES,
  applyTheme,
  getStoredTheme,
  nextTheme,
  type ThemeId,
} from "@/lib/theme";
import ErrorBoundary from "@/components/ErrorBoundary";
import { SidebarSessions } from "@/components/SidebarSessions";
import ChatPage from "@/pages/ChatPage";

const SessionsPage = lazy(() => import("@/pages/SessionsPage"));
const AutomationPage = lazy(() => import("@/pages/AutomationPage"));
const MemoryPage = lazy(() => import("@/pages/MemoryPage"));
const OpsPage = lazy(() => import("@/pages/OpsPage"));
const ToolsPage = lazy(() => import("@/pages/ToolsPage"));
const ConfigPage = lazy(() => import("@/pages/ConfigPage"));

const SIDEBAR_COLLAPSED_KEY = "codex-sidebar-collapsed";

const NAV_ITEMS = [
  { path: "/chat", label: "对话", icon: Terminal },
  { path: "/automation", label: "自动化", icon: Zap },
  { path: "/memory", label: "记忆与进化", icon: Brain },
  { path: "/ops", label: "观测与守卫", icon: ShieldCheck },
  { path: "/tools", label: "工具", icon: Wrench },
  { path: "/config", label: "配置", icon: Settings },
];

const STATUS_MAP: Record<string, { color: string; label: string }> = {
  connecting: { color: "bg-warning", label: "连接中" },
  reconnecting: { color: "bg-warning", label: "重连中" },
  open: { color: "bg-accent", label: "已连接" },
  closed: { color: "bg-danger", label: "已断开" },
  error: { color: "bg-danger", label: "连接异常" },
};

function ConnectionBadge({ connectionState, collapsed }: { connectionState: ConnectionState; collapsed: boolean }) {
  const s = STATUS_MAP[connectionState] ?? STATUS_MAP.closed;
  const isPulsing = connectionState === "connecting" || connectionState === "reconnecting";
  return (
    <div className={cn("flex shrink-0 items-center gap-2", collapsed && "justify-center")}>
      <span className={cn("h-2 w-2 shrink-0 rounded-full", s.color, isPulsing && "pulse-dot")} />
      {!collapsed && <span className="text-xs text-text-secondary whitespace-nowrap">{s.label}</span>}
    </div>
  );
}

function NavTooltip({ label, children, collapsed }: { label: string; children: React.ReactNode; collapsed: boolean }) {
  if (!collapsed) return <>{children}</>;
  return (
    <div className="group relative">
      {children}
      <div className="pointer-events-none absolute left-full ml-2 top-1/2 -translate-y-1/2 z-50 opacity-0 group-hover:opacity-100 transition-opacity duration-150">
        <div className="bg-bg-elevated border border-border-default rounded px-2.5 py-1.5 text-xs text-text-primary whitespace-nowrap shadow-lg slide-up">
          {label}
        </div>
      </div>
    </div>
  );
}

function ThemeSwitcher({
  theme,
  onChange,
  collapsed,
}: {
  theme: ThemeId;
  onChange: (next: ThemeId) => void;
  collapsed: boolean;
}) {
  const currentOption = THEMES.find((item) => item.id === theme) ?? THEMES[0];

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => onChange(nextTheme(theme))}
        className="mx-auto flex h-5 w-5 items-center justify-center rounded-full opacity-70 hover:opacity-100 transition-opacity"
        aria-label={`切换主题（当前：${currentOption.label}）`}
        title={`切换主题（当前：${currentOption.label}）`}
      >
        <span
          className="h-2.5 w-2.5 rounded-full border border-border-default"
          style={{
            background: `linear-gradient(135deg, ${currentOption.swatchBg} 50%, ${currentOption.swatchAccent} 50%)`,
          }}
        />
      </button>
    );
  }

  return (
    <div
      className="flex items-center gap-1.5 opacity-60 hover:opacity-100 transition-opacity"
      role="group"
      aria-label="切换主题"
    >
      {THEMES.map((item) => {
        const active = item.id === theme;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onChange(item.id)}
            className={cn(
              "h-2.5 w-2.5 rounded-full border border-border-default transition-transform hover:scale-110",
              active && "scale-110 ring-1 ring-text-secondary ring-offset-1 ring-offset-bg-surface",
            )}
            style={{
              background: `linear-gradient(135deg, ${item.swatchBg} 50%, ${item.swatchAccent} 50%)`,
            }}
            aria-label={`主题：${item.label}`}
            aria-pressed={active}
            title={item.label}
          />
        );
      })}
    </div>
  );
}

function Sidebar() {
  const { pathname } = useLocation();
  const { connectionState, serverInfo, rateLimits, mcpServers, activeThreadId } = useCodex();
  const primaryQuota = rateLimits?.rateLimits?.primary ?? null;
  const quotaRemaining = primaryQuota
    ? Math.max(0, 100 - Math.round(primaryQuota.usedPercent))
    : null;
  const connectedMcpCount = mcpServers.filter((s) => s.runtimeStatus === "connected").length;
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [theme, setTheme] = useState<ThemeId>(() => getStoredTheme());

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    try {
      if (collapsed) {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, "true");
      } else {
        localStorage.removeItem(SIDEBAR_COLLAPSED_KEY);
      }
    } catch {
      // localStorage unavailable
    }
  }, [collapsed]);

  // Close mobile sidebar on route change
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  const sidebarContent = (
    <aside
      className={cn(
        "flex flex-col border-r border-border-subtle bg-bg-surface transition-all duration-200",
        collapsed ? "w-14" : "w-56",
        "h-full",
      )}
    >
      {/* Header */}
      <div className={cn(
        "flex h-14 items-center border-b border-border-subtle shrink-0",
        collapsed ? "justify-center" : "justify-between px-4",
      )}>
        {collapsed ? (
          <NavTooltip label="展开侧边栏" collapsed={true}>
            <button
              type="button"
              onClick={() => setCollapsed(false)}
              className="flex h-9 w-9 items-center justify-center rounded-md text-accent hover:bg-bg-elevated transition-colors"
              aria-label="展开侧边栏"
              title="展开侧边栏"
            >
              <PanelLeftOpen className="h-4 w-4 shrink-0" />
            </button>
          </NavTooltip>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <Code2 className="h-5 w-5 text-accent shrink-0" />
              <span className="font-semibold text-sm text-text-primary">Codex</span>
            </div>
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              className="rounded-md p-1 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary transition-colors"
              aria-label="收起侧边栏"
              title="收起侧边栏"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          </>
        )}
      </div>

      {/* Nav items */}
      <nav className="py-2 space-y-0.5">
        {NAV_ITEMS.map((item) => {
          const active = pathname === item.path || pathname.startsWith(item.path + "/");
          const Icon = item.icon;
          const targetTo =
            item.path === "/chat" && activeThreadId
              ? `/chat?thread=${activeThreadId}`
              : item.path;
          return (
            <NavTooltip key={item.path} label={item.label} collapsed={collapsed}>
              <NavLink
                to={targetTo}
                className={cn(
                  "flex items-center gap-3 text-sm transition-colors",
                  collapsed ? "justify-center py-2.5 mx-auto w-10 rounded-md" : "px-4 py-2.5 rounded-r-md border-l-2",
                  active
                    ? cn("text-accent bg-accent-dim", !collapsed && "border-accent")
                    : cn("text-text-secondary hover:text-text-primary hover:bg-bg-elevated", !collapsed && "border-transparent"),
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </NavLink>
            </NavTooltip>
          );
        })}
      </nav>

      {/* Recent sessions (Hermes-style sidebar list) */}
      {!collapsed && (
        <div className="flex min-h-0 flex-1 flex-col border-t border-border-subtle pt-1">
          <div className="px-4 pb-1 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
            最近会话
          </div>
          <SidebarSessions collapsed={false} />
        </div>
      )}
      {collapsed && (
        <div className="flex min-h-0 flex-1 flex-col items-center border-t border-border-subtle py-2">
          <SidebarSessions collapsed={true} />
        </div>
      )}

      {/* Status strip */}
      <div className={cn(
        "shrink-0 border-t border-border-subtle py-2.5 space-y-2",
        collapsed ? "px-0 flex flex-col items-center" : "px-4",
      )}>
        <div className={cn(
          "flex items-center gap-2",
          collapsed ? "justify-center" : "justify-between",
        )}>
          <ConnectionBadge connectionState={connectionState} collapsed={collapsed} />
          {!collapsed && serverInfo && (
            <span
              className="min-w-0 truncate text-[10px] text-text-tertiary"
              title={`${serverInfo.platformFamily} ${serverInfo.platformOs}${
                mcpServers.length > 0 ? ` · MCP ${connectedMcpCount}/${mcpServers.length}` : ""
              }`}
            >
              {`${serverInfo.platformFamily} ${serverInfo.platformOs}${
                mcpServers.length > 0 ? ` · MCP ${connectedMcpCount}/${mcpServers.length}` : ""
              }`}
            </span>
          )}
        </div>
        {!collapsed && quotaRemaining !== null && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-text-tertiary">
              <span>配额</span>
              <span className="font-mono text-text-secondary">剩余 {quotaRemaining}%</span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-bg-elevated">
              <div
                className={cn(
                  "h-full rounded-full",
                  quotaRemaining <= 10
                    ? "bg-danger"
                    : quotaRemaining <= 25
                      ? "bg-warning"
                      : "bg-accent",
                )}
                style={{ width: `${Math.min(100, Math.max(0, primaryQuota?.usedPercent ?? 0))}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className={cn(
        "shrink-0 border-t border-border-subtle py-2.5 text-[10px] text-text-tertiary",
        collapsed ? "flex flex-col items-center gap-1.5" : "flex items-center justify-between px-4",
      )}>
        {collapsed ? (
          <>
            <ThemeSwitcher theme={theme} onChange={setTheme} collapsed={true} />
            <span>CW</span>
          </>
        ) : (
          <>
            <span>Codex Web v0.1.0</span>
            <ThemeSwitcher theme={theme} onChange={setTheme} collapsed={false} />
          </>
        )}
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop sidebar */}
      <div className="hidden lg:flex shrink-0">
        {sidebarContent}
      </div>

      {/* Mobile: collapse button */}
      <button
        onClick={() => setMobileOpen(true)}
        className="fixed top-3 left-3 z-40 flex lg:hidden items-center justify-center h-8 w-8 rounded-md bg-bg-surface border border-border-default text-text-secondary hover:text-text-primary transition-colors"
        aria-label="打开侧边栏"
      >
        <PanelRightClose className="h-4 w-4" />
      </button>

      {/* Mobile overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 bg-bg-overlay sidebar-overlay"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative h-full w-64 sidebar-slide-in">
            {sidebarContent}
          </div>
        </div>
      )}
    </>
  );
}

function RouteFallback() {
  return (
    <div className="flex flex-1 items-center justify-center text-xs text-text-tertiary">
      加载中...
    </div>
  );
}

function AppShell() {
  const { pathname } = useLocation();
  const isNonChatRoute =
    pathname === "/sessions" ||
    pathname.startsWith("/sessions/") ||
    pathname === "/automation" ||
    pathname.startsWith("/automation/") ||
    pathname === "/memory" ||
    pathname.startsWith("/memory/") ||
    pathname === "/ops" ||
    pathname.startsWith("/ops/") ||
    pathname === "/tools" ||
    pathname.startsWith("/tools/") ||
    pathname === "/config" ||
    pathname.startsWith("/config/");

  return (
    <div className="flex h-dvh overflow-hidden bg-bg-base text-text-primary">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className={cn("min-h-0 flex-1 flex-col", isNonChatRoute ? "hidden" : "flex")}>
          <ErrorBoundary>
            <ChatPage isActive={!isNonChatRoute} />
          </ErrorBoundary>
        </div>
        {isNonChatRoute && (
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/sessions" element={<ErrorBoundary><SessionsPage /></ErrorBoundary>} />
              <Route path="/automation" element={<ErrorBoundary><AutomationPage /></ErrorBoundary>} />
              <Route path="/memory" element={<ErrorBoundary><MemoryPage /></ErrorBoundary>} />
              <Route path="/ops" element={<ErrorBoundary><OpsPage /></ErrorBoundary>} />
              <Route path="/tools" element={<ErrorBoundary><ToolsPage /></ErrorBoundary>} />
              <Route path="/config" element={<ErrorBoundary><ConfigPage /></ErrorBoundary>} />
            </Routes>
          </Suspense>
        )}
      </main>
    </div>
  );
}

export default function App() {
  return (
    <CodexProvider>
      <AppShell />
    </CodexProvider>
  );
}
