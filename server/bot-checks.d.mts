export interface MarketCalendarYear {
  closures: string[];
  source: { title: string; url: string; recordedAt: string };
}

export interface MarketCalendar {
  market: string;
  timeZone: string;
  years: Record<string, MarketCalendarYear>;
}

export type MarketDayStatus =
  | { status: "open"; reason: null; date: string }
  | { status: "closed"; reason: "weekend" | "holiday"; date: string }
  | { status: "unknown"; reason: "calendar_missing"; date: string };

export function isMarketClosed(nowMs: number, calendar: MarketCalendar | null | undefined): MarketDayStatus;

export interface BotGuards {
  tradingDay?: string;
  maxLatenessMs?: number;
}

export type GuardSkipReason = "dependency_missing" | "market_closed" | "calendar_missing" | "missed_window";

export type GuardResult = { ok: true } | { ok: false; reason: GuardSkipReason; detail: Record<string, unknown> };

export function checkGuards(input: {
  guards?: BotGuards | null;
  nowMs: number;
  scheduledFor?: number | null;
  calendars?: Record<string, MarketCalendar> | null;
  dependencies?: { ok: boolean; missing: string[] } | null;
}): GuardResult;

export interface BotRequirements {
  paths?: string[];
  skills?: string[];
  mcp?: string[];
}

export interface McpServerLike {
  name: string;
  tools?: unknown;
  toolsError?: unknown;
}

export function checkDependencies(input: {
  requires?: BotRequirements | null;
  exists?: (path: string) => boolean;
  homeDir?: string;
  skillsRoot?: string | null;
  mcpServers?: McpServerLike[] | null;
}): { ok: boolean; missing: string[] };

export type BotDeliverable =
  | { kind: "file"; dir: string; glob?: string; mustContain?: string[] }
  | { kind: "message"; mustContain?: string[]; quietWhen?: string }
  | { kind: "manual" };

export interface DeliverableResult {
  status: "pass" | "fail" | "skipped";
  reasons: string[];
  file: string | null;
  /** Present on message contracts with quietWhen: true when the reply was exactly the marker. */
  quiet?: boolean;
  /** First 500 characters of the reply for quietWhen contracts that were not quiet. */
  excerpt?: string;
}

export function checkDeliverable(input: {
  deliverable?: BotDeliverable | { kind: string; dir?: unknown } | null;
  startedAtMs: number;
  lastAgentMessage?: string | null;
  homeDir?: string;
}): DeliverableResult;
