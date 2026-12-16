import type { BotIndexEntry, BotIndexResponse, BotThreadEntry } from "./gateway-api";

/**
 * Pure helpers for the automation sidebar and pages: bot status dots, nav items, thread ordering, and
 * parsing of /automation/* routes. No React and no I/O so the rules stay testable.
 */

export const CONFIG_TABS = ["triggers", "channels", "queue"] as const;
export type ConfigTab = (typeof CONFIG_TABS)[number];

/** Dot shown next to a bot, highest priority first: invalid > failed > unread > scheduled > none. */
export type BotNavStatus = "invalid" | "failed" | "unread" | "scheduled" | null;

export interface BotNavItem {
  id: string;
  name: string;
  href: string;
  status: BotNavStatus;
  threadCount: number;
  invalid: boolean;
}

export type AutomationRoute =
  | { kind: "redirect" }
  | { kind: "config"; tab: ConfigTab }
  | { kind: "bots" }
  | { kind: "bot"; botId: string };

export const botHref = (botId: string) => `/automation/bots/${encodeURIComponent(botId)}`;

export function botStatus(input: {
  bot: BotIndexEntry | null;
  invalid: boolean;
  threads: readonly BotThreadEntry[];
  unread: ReadonlySet<string>;
}): BotNavStatus {
  const { bot, invalid, threads, unread } = input;
  if (invalid) return "invalid";
  if (!bot) return null;
  if (bot.automations.some((a) => a.lastResult?.status === "fail")) return "failed";
  if (threads.some((t) => t.botId === bot.id && unread.has(t.threadId))) return "unread";
  if (bot.automations.some((a) => a.enabled)) return "scheduled";
  return null;
}

/** Loaded bots in index order, then definitions that failed validation and are not already listed. */
export function botNavItems(
  index: BotIndexResponse | null | undefined,
  threads: readonly BotThreadEntry[],
  unread: ReadonlySet<string>,
): BotNavItem[] {
  if (!index) return [];
  const counts = index.threadCounts ?? {};
  const items: BotNavItem[] = index.bots.map((bot) => ({
    id: bot.id,
    name: bot.name,
    href: botHref(bot.id),
    status: botStatus({ bot, invalid: false, threads, unread }),
    threadCount: counts[bot.id] ?? 0,
    invalid: false,
  }));
  const seen = new Set(items.map((i) => i.id));
  for (const e of index.errors ?? []) {
    if (!e?.id || seen.has(e.id)) continue;
    seen.add(e.id);
    items.push({ id: e.id, name: e.id, href: botHref(e.id), status: "invalid", threadCount: counts[e.id] ?? 0, invalid: true });
  }
  return items;
}

/**
 * Newest first by updatedAt (thread/read, seconds), falling back to createdAt (mapping, ms); rows with neither go
 * last; ties break on threadId. Returns a new array.
 */
export function sortBotThreadRows<T extends { threadId: string; createdAt: number | null; updatedAt?: number | null }>(
  rows: readonly T[],
): T[] {
  const key = (r: T) =>
    typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt)
      ? r.updatedAt * 1000
      : typeof r.createdAt === "number" && Number.isFinite(r.createdAt)
        ? r.createdAt
        : -Infinity;
  return [...rows].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka === kb) return a.threadId.localeCompare(b.threadId);
    return kb > ka ? 1 : -1;
  });
}

/** null when the path is outside /automation; unknown or malformed sections redirect to the triggers tab. */
export function automationRoute(pathname: string): AutomationRoute | null {
  if (pathname !== "/automation" && !pathname.startsWith("/automation/")) return null;
  const rest = pathname.slice("/automation".length).replace(/^\/+/, "").replace(/\/+$/, "");
  const segs = rest ? rest.split("/") : [];
  if (segs.length === 1 && (CONFIG_TABS as readonly string[]).includes(segs[0])) return { kind: "config", tab: segs[0] as ConfigTab };
  if (segs[0] === "bots" && segs.length === 1) return { kind: "bots" };
  if (segs[0] === "bots" && segs.length === 2) {
    try {
      const botId = decodeURIComponent(segs[1]);
      if (botId) return { kind: "bot", botId };
    } catch {
      // malformed escape: fall through to redirect
    }
  }
  return { kind: "redirect" };
}

export function isConfigSection(pathname: string): boolean {
  return automationRoute(pathname)?.kind === "config";
}

export interface BotThreadLabel {
  botId: string;
  name: string;
}

/**
 * threadId → bot label for tagging sessions. Bots whose definition failed validation (or that no longer exist) still
 * label their threads, using the id as the name. Malformed rows are skipped; the first mapping for a thread wins.
 */
export function botThreadLabels(
  index: BotIndexResponse | null,
  threads: readonly (BotThreadEntry | null | undefined)[] | null | undefined,
): Map<string, BotThreadLabel> {
  const names = new Map<string, string>();
  for (const bot of index?.bots ?? []) {
    if (!bot || typeof bot.id !== "string" || !bot.id) continue;
    names.set(bot.id, typeof bot.name === "string" && bot.name.trim() ? bot.name : bot.id);
  }
  const out = new Map<string, BotThreadLabel>();
  for (const t of threads ?? []) {
    if (!t || typeof t.threadId !== "string" || !t.threadId || typeof t.botId !== "string" || !t.botId) continue;
    if (out.has(t.threadId)) continue;
    out.set(t.threadId, { botId: t.botId, name: names.get(t.botId) ?? t.botId });
  }
  return out;
}
