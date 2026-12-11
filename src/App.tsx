import { useState, useEffect } from "react";
import { Routes, Route, NavLink, useLocation } from "react-router-dom";
import { MessageSquare, Terminal, Settings, Code2, ChevronLeft, PanelRightClose } from "lucide-react";
import { CodexProvider, useCodex } from "@/contexts/CodexContext";
import { cn } from "@/lib/utils";
import type { ConnectionState } from "@/lib/codex-client";
import ErrorBoundary from "@/components/ErrorBoundary";
import { SidebarSessions } from "@/components/SidebarSessions";
import ChatPage from "@/pages/ChatPage";
import SessionsPage from "@/pages/SessionsPage";
import ConfigPage from "@/pages/ConfigPage";

const SIDEBAR_COLLAPSED_KEY = "codex-sidebar-collapsed";

const NAV_ITEMS = [
  { path: "/chat", label: "Chat", icon: Terminal },
  { path: "/sessions", label: "Sessions", icon: MessageSquare },
  { path: "/config", label: "Config", icon: Settings },
];

const STATUS_MAP: Record<string, { color: string; label: string }> = {
  connecting: { color: "bg-warning", label: "Connecting" },
  reconnecting: { color: "bg-warning", label: "Reconnecting" },
  open: { color: "bg-accent", label: "Connected" },
  closed: { color: "bg-danger", label: "Disconnected" },
  error: { color: "bg-danger", label: "Error" },
};

function ConnectionBadge({ connectionState, collapsed }: { connectionState: ConnectionState; collapsed: boolean }) {
  const s = STATUS_MAP[connectionState] ?? STATUS_MAP.closed;
  const isPulsing = connectionState === "connecting" || connectionState === "reconnecting";
  return (
    <div className={cn("flex items-center gap-2", collapsed ? "justify-center" : "px-4")}>
      <span className={cn("h-2 w-2 shrink-0 rounded-full", s.color, isPulsing && "pulse-dot")} />
      {!collapsed && <span className="text-xs text-text-secondary truncate">{s.label}</span>}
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

function Sidebar() {
  const { pathname } = useLocation();
  const { connectionState, serverInfo } = useCodex();
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
    } catch {
      return false;
    }
  });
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
        <div className={cn("flex items-center gap-2", collapsed && "justify-center")}>
          <Code2 className="h-5 w-5 text-accent shrink-0" />
          {!collapsed && <span className="font-semibold text-sm text-text-primary">Codex</span>}
        </div>
        {!collapsed && (
          <button
            onClick={() => setCollapsed(true)}
            className="text-text-tertiary hover:text-text-primary transition-colors"
            aria-label="Collapse sidebar"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Nav items */}
      <nav className="py-2 space-y-0.5">
        {NAV_ITEMS.map((item) => {
          const active = pathname === item.path || pathname.startsWith(item.path + "/");
          const Icon = item.icon;
          return (
            <NavTooltip key={item.path} label={item.label} collapsed={collapsed}>
              <NavLink
                to={item.path}
                className={cn(
                  "flex items-center gap-3 text-sm transition-colors",
                  collapsed ? "justify-center py-2.5 mx-auto w-10" : "px-4 py-2.5",
                  active
                    ? "text-accent bg-accent-dim border-l-2 border-accent"
                    : "text-text-secondary border-l-2 border-transparent hover:text-text-primary hover:bg-bg-elevated",
                  collapsed && active && "rounded-md border-l-0",
                  !collapsed && active && "rounded-r-md",
                  collapsed && !active && "rounded-md",
                  !collapsed && !active && "rounded-r-md",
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
            Recent
          </div>
          <SidebarSessions collapsed={false} />
        </div>
      )}
      {collapsed && (
        <div className="flex flex-1 justify-center py-2">
          <SidebarSessions collapsed={true} />
        </div>
      )}

      {/* Status strip */}
      <div className={cn(
        "border-t border-border-subtle py-3 space-y-2",
        collapsed ? "px-0 flex flex-col items-center" : "px-4",
      )}>
        <ConnectionBadge connectionState={connectionState} collapsed={collapsed} />
        {!collapsed && (
          <div className="min-h-[14px] text-[10px] text-text-tertiary leading-tight">
            <div className="truncate">
              {serverInfo ? `${serverInfo.platformFamily} ${serverInfo.platformOs}` : "\u00A0"}
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className={cn(
        "border-t border-border-subtle py-2 text-[10px] text-text-tertiary",
        collapsed ? "text-center" : "px-4",
      )}>
        {collapsed ? (
          <span>CW</span>
        ) : (
          <span>Codex Web v0.1.0</span>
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
        aria-label="Open sidebar"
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

function AppShell() {
  return (
    <div className="flex h-dvh overflow-hidden bg-bg-base text-text-primary">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Routes>
          <Route path="/" element={<ErrorBoundary><ChatPage /></ErrorBoundary>} />
          <Route path="/chat" element={<ErrorBoundary><ChatPage /></ErrorBoundary>} />
          <Route path="/sessions" element={<ErrorBoundary><SessionsPage /></ErrorBoundary>} />
          <Route path="/config" element={<ErrorBoundary><ConfigPage /></ErrorBoundary>} />
          <Route path="*" element={<ErrorBoundary><ChatPage /></ErrorBoundary>} />
        </Routes>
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
