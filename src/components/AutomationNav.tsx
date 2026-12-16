import { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ChevronDown, ChevronRight, Zap } from "lucide-react";
import { useCodexThreads } from "@/contexts/CodexContext";
import { automationRoute, botNavItems, type BotNavItem, type BotNavStatus } from "@/lib/bot-nav";
import { cn } from "@/lib/utils";
import { useBotIndex } from "./useBotIndex";

export const NAV_AUTOMATION_KEY = "codex-nav-automation";
export const NAV_BOTS_KEY = "codex-nav-bots";

const EMPTY_SET: ReadonlySet<string> = new Set();

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === "true" ? true : v === "false" ? false : fallback;
  } catch {
    return fallback;
  }
}

function writeFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // localStorage unavailable
  }
}

const STATUS: Record<Exclude<BotNavStatus, null>, { dot: string; label: string }> = {
  invalid: { dot: "bg-danger", label: "定义校验失败" },
  failed: { dot: "bg-danger", label: "最近一次运行未通过" },
  unread: { dot: "bg-accent", label: "有未读会话" },
  scheduled: { dot: "bg-success", label: "定时运行已启用" },
};

const CHILD = "flex items-center gap-2 rounded-md py-1.5 pr-2 text-[13px] transition-colors";
const childTone = (active: boolean) =>
  active ? "bg-accent-dim font-medium text-accent" : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary";

/**
 * Sidebar entry for /automation as a WAI-ARIA disclosure: 自动化 (button, toggles only) → 全部配置 / 机器人 (links),
 * 机器人 has its own toggle for the bot list. Collapsed sidebar: the icon opens a popover with the same items.
 */
export function AutomationNav({ collapsed }: { collapsed: boolean }) {
  const { pathname } = useLocation();
  const route = automationRoute(pathname);
  const onBots = route?.kind === "bots" || route?.kind === "bot";
  const { unreadThreadIds } = useCodexThreads();
  const { index, threads, error, reload } = useBotIndex();
  const items = botNavItems(index, threads, unreadThreadIds ?? EMPTY_SET);

  const [open, setOpen] = useState(() => (route ? true : readFlag(NAV_AUTOMATION_KEY, false)));
  const [botsOpen, setBotsOpen] = useState(() => (onBots ? true : readFlag(NAV_BOTS_KEY, true)));
  const [popOpen, setPopOpen] = useState(false);
  // Route changes auto-expand the matching level and close the popover (adjusting state during render, not in an effect).
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    if (route) setOpen(true);
    if (onBots) setBotsOpen(true);
    setPopOpen(false);
  }

  const panelId = useId();
  const listId = useId();
  const popId = useId();
  const descBase = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!popOpen) return;
    popRef.current?.querySelector<HTMLElement>("a[href]")?.focus();
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setPopOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [popOpen]);

  const configActive = route?.kind === "config";
  const botsActive = route?.kind === "bots";
  const activeBotId = route?.kind === "bot" ? route.botId : null;
  const count = index ? items.length : null;

  const botRow = (item: BotNavItem, indent: string, i: number) => {
    const st = item.status ? STATUS[item.status] : null;
    const active = activeBotId === item.id;
    // Index-based id: bot ids may contain spaces, which aria-describedby would split.
    const descId = st ? `${descBase}-st-${i}` : undefined;
    return (
      <li key={item.id}>
        <Link
          to={item.href}
          aria-current={active ? "page" : undefined}
          aria-describedby={descId}
          title={st ? `${item.name} · ${st.label}` : item.name}
          className={cn(CHILD, indent, childTone(active))}
        >
          <span
            aria-hidden="true"
            data-status={item.status ?? "none"}
            className={cn("h-1.5 w-1.5 shrink-0 rounded-full", st ? st.dot : "bg-transparent")}
          />
          <span className={cn("truncate", item.invalid && "font-mono text-[12px]")}>{item.name}</span>
        </Link>
        {st && (
          <span id={descId} className="sr-only">
            {st.label}
          </span>
        )}
      </li>
    );
  };

  const botList = (id: string, indent: string) => (
    <ul id={id} className="max-h-64 space-y-0.5 overflow-y-auto">
      {index && items.map((item, i) => botRow(item, indent, i))}
      {index && items.length === 0 && !error && (
        <li className={cn("py-1.5 text-[12px] text-text-tertiary", indent)}>还没有机器人</li>
      )}
      {!index && !error && <li className={cn("py-1.5 text-[12px] text-text-tertiary", indent)}>加载中…</li>}
      {error && (
        <li className={cn("flex items-center gap-1 py-1.5 text-[12px] text-danger", indent)} title={error}>
          <span>加载失败</span>
          <span aria-hidden="true">·</span>
          <button type="button" onClick={reload} className="text-accent underline-offset-2 hover:underline">
            重试
          </button>
        </li>
      )}
    </ul>
  );

  const configLink = (indent: string) => (
    <Link
      to="/automation/triggers"
      aria-current={configActive ? "page" : undefined}
      className={cn(CHILD, indent, childTone(configActive))}
    >
      <span className="truncate">全部配置</span>
    </Link>
  );

  const botsLink = (indent: string) => (
    <Link
      to="/automation/bots"
      aria-current={botsActive ? "page" : undefined}
      className={cn(CHILD, indent, "min-w-0 flex-1", childTone(botsActive))}
    >
      <span className="truncate">机器人</span>
      {count !== null && <span className="ml-auto shrink-0 text-[11px] tabular-nums text-text-tertiary">{count}</span>}
    </Link>
  );

  if (collapsed) {
    return (
      <div
        ref={rootRef}
        className="relative"
        onKeyDown={(e) => {
          if (e.key === "Escape" && popOpen) {
            e.preventDefault();
            e.stopPropagation();
            setPopOpen(false);
            triggerRef.current?.focus();
          }
        }}
      >
        <button
          ref={triggerRef}
          type="button"
          aria-label="自动化"
          title="自动化"
          aria-expanded={popOpen}
          aria-controls={popId}
          onClick={() => setPopOpen((v) => !v)}
          className={cn(
            "mx-auto flex w-10 items-center justify-center rounded-md py-2.5 text-sm transition-colors",
            route || popOpen ? "bg-accent-dim text-accent" : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
          )}
        >
          <Zap className="h-4 w-4 shrink-0" />
        </button>
        {popOpen && (
          <div
            ref={popRef}
            id={popId}
            className="absolute left-full top-0 z-50 ml-2 w-56 space-y-0.5 rounded-md border border-border-default bg-bg-elevated p-1 shadow-lg"
          >
            <div className="px-2 pb-1 pt-1 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">自动化</div>
            {configLink("pl-2")}
            {botsLink("pl-2")}
            {botList(listId, "pl-5")}
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          const next = !open;
          setOpen(next);
          writeFlag(NAV_AUTOMATION_KEY, next);
        }}
        className={cn(
          "flex w-full items-center gap-3 rounded-r-md border-l-2 border-transparent px-4 py-2.5 text-sm transition-colors",
          route && !open ? "bg-accent-dim text-accent" : route ? "text-text-primary" : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
        )}
      >
        <Zap className="h-4 w-4 shrink-0" />
        <span className="truncate">自动化</span>
        <ChevronDown className={cn("ml-auto h-3.5 w-3.5 shrink-0 transition-transform", !open && "-rotate-90")} />
      </button>
      {open && (
        <div id={panelId} className="space-y-0.5 py-0.5 pr-2">
          {configLink("pl-11")}
          <div className="flex items-center gap-0.5">
            {botsLink("pl-11")}
            <button
              type="button"
              aria-label={botsOpen ? "收起机器人列表" : "展开机器人列表"}
              title={botsOpen ? "收起机器人列表" : "展开机器人列表"}
              aria-expanded={botsOpen}
              aria-controls={listId}
              onClick={() => {
                const next = !botsOpen;
                setBotsOpen(next);
                writeFlag(NAV_BOTS_KEY, next);
              }}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-tertiary hover:bg-bg-elevated hover:text-text-primary"
            >
              <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", botsOpen && "rotate-90")} />
            </button>
          </div>
          {botsOpen && botList(listId, "pl-14")}
        </div>
      )}
    </div>
  );
}
