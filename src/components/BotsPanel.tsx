import { Link } from "react-router-dom";
import { botHref } from "@/lib/bot-nav";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, Eye, Play, Plus, RefreshCw } from "lucide-react";
import {
  dryRunBotAutomation,
  fetchBots,
  reloadBots,
  runBotAutomation,
  startBotThread,
  updateTrigger,
  type BotAutomationSummary,
  type BotDryRunResponse,
  type BotSummary,
  type BotThreadResponse,
  type BotsResponse,
} from "@/lib/gateway-api";
import { cn } from "@/lib/utils";

type Notice = { ok: boolean; message: string } | null;

function formatTime(ts?: number | null): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function describeGuards(guards: Record<string, unknown> | null): string | null {
  if (!guards) return null;
  const parts: string[] = [];
  if (typeof guards.tradingDay === "string") parts.push(`仅 ${guards.tradingDay} 交易日`);
  if (typeof guards.maxLatenessMs === "number") parts.push(`迟到超过 ${Math.round(guards.maxLatenessMs / 60_000)} 分钟则跳过`);
  return parts.length ? parts.join(" · ") : null;
}

function describeDeliverable(d: Record<string, unknown> | null): string {
  if (!d) return "交付物：无契约";
  if (d.kind === "file") return `交付物：${String(d.dir ?? "")}/${String(d.glob ?? "*")} 中的新文件`;
  if (d.kind === "message") return "交付物：最后一条回复";
  if (d.kind === "manual") return "交付物：人工复核";
  return `交付物：${String(d.kind)}`;
}

const BTN = "flex items-center gap-1 rounded px-2.5 py-1 text-[11px] disabled:opacity-50";
const BTN_ACCENT = cn(BTN, "bg-accent-dim text-accent hover:opacity-90");
const BTN_MUTED = cn(BTN, "bg-bg-elevated text-text-secondary hover:text-text-primary");

/** Bots migrated from Grokbot: definitions, dependency status, and on-demand / scheduled runs. */
/** `linkNames` turns bot names into links to /automation/bots/:id (needs a router; off by default). */
export function BotsPanel({
  onNotice,
  refreshKey = 0,
  linkNames = false,
}: {
  onNotice: (notice: Notice) => void;
  refreshKey?: number;
  linkNames?: boolean;
}) {
  const [data, setData] = useState<BotsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [dryRuns, setDryRuns] = useState<Record<string, BotDryRunResponse>>({});
  const [threads, setThreads] = useState<Record<string, BotThreadResponse>>({});
  // Latest callback without re-fetching when a parent passes a new function each render.
  const noticeRef = useRef(onNotice);
  useEffect(() => {
    noticeRef.current = onNotice;
  }, [onNotice]);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const res = await fetchBots(signal);
      if (!signal?.aborted) setData(res);
    } catch (err) {
      if (signal?.aborted) return;
      noticeRef.current({ ok: false, message: `读取 bot 列表失败：${errText(err)}` });
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refreshKey]);

  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    noticeRef.current(null);
    try {
      await fn();
    } catch (err) {
      noticeRef.current({ ok: false, message: errText(err) });
    } finally {
      setBusy(null);
    }
  };

  const handleReload = () =>
    act("reload", async () => {
      const res = await reloadBots();
      const failed = res.errors.length;
      noticeRef.current({
        ok: failed === 0,
        message: `已重新加载 bot 定义：${res.bots.length} 个可用${failed ? `，${failed} 个校验失败` : ""}。`,
      });
      await load();
    });

  const handleStartThread = (bot: BotSummary) =>
    act(`thread:${bot.id}`, async () => {
      const res = await startBotThread(bot.id);
      setThreads((prev) => ({ ...prev, [bot.id]: res }));
      noticeRef.current({ ok: true, message: `已为「${bot.name}」开启新会话。` });
    });

  const handleDryRun = (bot: BotSummary, a: BotAutomationSummary) =>
    act(`dry:${a.triggerId}`, async () => {
      const res = await dryRunBotAutomation(bot.id, a.key);
      setDryRuns((prev) => ({ ...prev, [a.triggerId]: res }));
    });

  const handleRunNow = (bot: BotSummary, a: BotAutomationSummary) =>
    act(`run:${a.triggerId}`, async () => {
      const res = await runBotAutomation(bot.id, a.key);
      if (res.skipped) {
        noticeRef.current({ ok: false, message: `已跳过「${a.name}」：${res.reason ?? "未知原因"}` });
      } else {
        noticeRef.current({ ok: true, message: `已触发「${a.name}」。完成后会核验交付物，并通过通知渠道告知结果。` });
      }
      await load();
    });

  const handleToggle = (a: BotAutomationSummary) =>
    act(`toggle:${a.triggerId}`, async () => {
      const next = !a.enabled;
      await updateTrigger(a.triggerId, { enabled: next });
      noticeRef.current({ ok: true, message: `「${a.name}」已${next ? "启用" : "暂停"}定时运行。` });
      await load();
    });

  const closeDryRun = (triggerId: string) =>
    setDryRuns((prev) => {
      const next = { ...prev };
      delete next[triggerId];
      return next;
    });

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-bg-surface p-4">
        <div className="min-w-0 space-y-0.5 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-text-primary">
            <Bot className="h-3.5 w-3.5" />
            从 Grokbot 迁移的 bot
          </div>
          {data?.rootExists && <div className="truncate font-mono text-[10px] text-text-tertiary">定义目录：{data.botsDir}</div>}
          {data && (
            <div className="flex flex-wrap gap-2 text-[10px] text-text-tertiary">
              <span>休市日历：</span>
              {data.calendars.length === 0 ? (
                <span>未录入</span>
              ) : (
                data.calendars.map((c) => (
                  <span key={c.market}>
                    {c.market}：{c.years.length ? c.years.join("、") : "无"}
                  </span>
                ))
              )}
            </div>
          )}
        </div>
        <button type="button" onClick={() => void handleReload()} disabled={busy === "reload"} className={BTN_MUTED}>
          <RefreshCw className={cn("h-3 w-3", (loading || busy === "reload") && "animate-spin")} />
          重新加载定义
        </button>
      </div>

      {!data && loading && <p className="text-xs text-text-tertiary">正在读取 bot…</p>}

      {data && !data.rootExists && (
        <p className="rounded-lg border border-border-subtle bg-bg-surface p-4 text-xs text-text-tertiary">
          未找到 bot 定义目录：{data.botsDir}。按 docs/bots.md 创建后，点「重新加载定义」。
        </p>
      )}

      {data && data.errors.length > 0 && (
        <div className="space-y-1 rounded-lg border border-danger/40 bg-danger/10 p-3 text-xs text-danger">
          <div className="font-medium">以下 bot 定义校验失败，不会运行：</div>
          {data.errors.map((e) => (
            <div key={e.id} title={e.dir} className="font-mono text-[11px]">
              {e.id}：{e.errors.join("、")}
            </div>
          ))}
        </div>
      )}

      {data?.warnings && data.warnings.length > 0 && (
        <div className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 text-warning p-3 text-xs">
          {data.warnings.map((w) => (
            <div key={w}>{w}</div>
          ))}
        </div>
      )}

      {data?.rootExists && data.bots.length === 0 && <p className="text-xs text-text-tertiary">定义目录里还没有 bot。</p>}

      {data?.bots.map((bot) => {
        const thread = threads[bot.id];
        return (
          <div key={bot.id} className="space-y-3 rounded-lg border border-border-subtle bg-bg-surface p-4 text-xs">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  {linkNames ? (
                    <Link to={botHref(bot.id)} className="font-medium text-text-primary underline-offset-2 hover:text-accent hover:underline">
                      {bot.name}
                    </Link>
                  ) : (
                    <span className="font-medium text-text-primary">{bot.name}</span>
                  )}
                  <span className="font-mono text-[10px] text-text-tertiary">{bot.id}</span>
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.5 text-[10px]",
                      bot.dependencies.ok ? "bg-accent-dim text-accent" : "bg-danger/10 text-danger",
                    )}
                  >
                    {bot.dependencies.ok ? "依赖就绪" : `缺少依赖：${bot.dependencies.missing.join("、")}`}
                  </span>
                </div>
                <div className="truncate font-mono text-[10px] text-text-tertiary">
                  {`${bot.sandbox} · 推理 ${bot.effort} · 人设 ${bot.personaChars} 字 · ${bot.cwd}`}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {thread && (
                  <a href={thread.path} className="rounded px-2 py-1 text-[11px] text-accent underline-offset-2 hover:underline">
                    打开会话 {thread.threadId.slice(0, 12)}
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => void handleStartThread(bot)}
                  disabled={busy === `thread:${bot.id}`}
                  className={BTN_ACCENT}
                >
                  <Plus className="h-3 w-3" />
                  新会话
                </button>
              </div>
            </div>

            {bot.automations.length === 0 ? (
              <p className="text-text-tertiary">没有定时自动化，按需开会话使用。</p>
            ) : (
              <div className="divide-y divide-border-subtle rounded-md border border-border-subtle">
                {bot.automations.map((a) => {
                  const dry = dryRuns[a.triggerId];
                  const plan = dry?.plan;
                  return (
                    <div key={a.key} className="space-y-2 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-medium text-text-primary">{a.name}</div>
                          <div className="font-mono text-[10px] text-text-tertiary">{`${a.cron} · ${a.timezone}`}</div>
                          <div className="text-[10px] text-text-tertiary">
                            {[describeGuards(a.guards), describeDeliverable(a.deliverable)].filter(Boolean).join(" · ")}
                          </div>
                          <div className="font-mono text-[10px] text-text-tertiary">
                            {`下次运行：${a.enabled ? formatTime(a.nextRunAt) : "未启用"} · 上次运行：${formatTime(a.lastRunAt)}`}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleDryRun(bot, a)}
                            disabled={busy === `dry:${a.triggerId}`}
                            className={BTN_MUTED}
                          >
                            <Eye className="h-3 w-3" />
                            预演
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRunNow(bot, a)}
                            disabled={busy === `run:${a.triggerId}`}
                            className={BTN_ACCENT}
                          >
                            <Play className="h-3 w-3" />
                            立即运行
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggle(a)}
                            disabled={busy === `toggle:${a.triggerId}`}
                            className={a.enabled ? BTN_ACCENT : BTN_MUTED}
                          >
                            {a.enabled ? "已启用" : "已暂停"}
                          </button>
                        </div>
                      </div>
                      {dry && (
                        <div className="space-y-1 rounded-md border border-border-default bg-bg-base p-2 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            {dry.ok === false ? (
                              <span className="text-danger">{`预演失败：${dry.reason ?? "未知原因"}`}</span>
                            ) : (
                              <span className={dry.wouldSkip ? "text-danger" : "text-accent"}>
                                {dry.wouldSkip ? `预演结果：会跳过（${dry.skipReason ?? "未知原因"}）` : "预演结果：可以运行"}
                              </span>
                            )}
                            <button type="button" onClick={() => closeDryRun(a.triggerId)} className="text-text-tertiary hover:text-text-primary">
                              收起
                            </button>
                          </div>
                          {dry.skipDetail && Object.keys(dry.skipDetail).length > 0 && (
                            <div className="font-mono text-[10px] text-text-tertiary">{JSON.stringify(dry.skipDetail)}</div>
                          )}
                          {plan && (
                            <div className="font-mono text-[10px] text-text-secondary">
                              {`沙箱 ${plan.sandbox ?? "—"} · 审批 ${plan.approvalPolicy ?? "—"} · 推理 ${plan.effort ?? "模型默认"} · 人设 ${plan.personaChars ?? 0} 字 · 首轮前缀 ${plan.inputPrefixChars ?? 0} 字`}
                            </div>
                          )}
                          {plan?.prompt && (
                            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-[10px] text-text-secondary">{plan.prompt}</pre>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
