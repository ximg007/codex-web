import { useEffect, useRef, useState } from "react";
import { stripSessionRules } from "@/lib/session-rules";
import { Link, useNavigate } from "react-router-dom";
import { ChevronRight, Eye, Play, Plus, RefreshCw } from "lucide-react";
import { useCodexActions, useCodexThreads } from "@/contexts/CodexContext";
import { BOTS_CHANGED_EVENT, notifyBotsChanged, useBotIndex } from "@/components/useBotIndex";
import { sortBotThreadRows } from "@/lib/bot-nav";
import {
  dryRunBotAutomation,
  fetchBotThreads,
  fetchBots,
  runBotAutomation,
  startBotThread,
  updateTrigger,
  type BotDryRunResponse,
  type BotIndexAutomation,
  type BotLastResult,
  type BotSummary,
  type BotThreadEntry,
} from "@/lib/gateway-api";
import { cn } from "@/lib/utils";

const MAX_THREADS = 50;

type Notice = { ok: boolean; message: string } | null;
type ThreadDetail = { state: "ok"; title: string; updatedAt: number | null } | { state: "gone" };
type Row = BotThreadEntry & { detail: ThreadDetail | null; updatedAt: number | null };

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function formatTime(ms?: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

const chatHref = (threadId: string) => `/chat?thread=${encodeURIComponent(threadId)}`;

const RESULT: Record<BotLastResult["status"], { label: string; tone: string }> = {
  pass: { label: "最近运行通过", tone: "text-success" },
  fail: { label: "上次运行失败", tone: "text-danger" },
  review: { label: "待人工复核", tone: "text-warning" },
  skipped: { label: "上次被跳过", tone: "text-text-tertiary" },
};

const BTN = "flex items-center gap-1 rounded px-2.5 py-1 text-[11px] disabled:opacity-50";
const BTN_ACCENT = cn(BTN, "bg-accent-dim text-accent hover:opacity-90");
const BTN_MUTED = cn(BTN, "bg-bg-elevated text-text-secondary hover:text-text-primary");
const CARD = "space-y-3 rounded-lg border border-border-subtle bg-bg-surface p-4 text-xs";
const H2 = "text-[11px] font-medium uppercase tracking-wide text-text-tertiary";

function Header({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-4 pl-12 lg:pl-4">
      <div className="flex min-w-0 items-center gap-1.5 text-sm">
        <Link to="/automation/bots" className="shrink-0 text-text-tertiary hover:text-text-primary">
          机器人
        </Link>
        <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-text-tertiary" />
        <h1 className="truncate font-medium text-text-primary">{title}</h1>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">{children}</div>
    </div>
  );
}

function LastResult({ result }: { result: BotLastResult | null }) {
  if (!result) return <span className="text-text-tertiary">还没有运行记录</span>;
  const meta = RESULT[result.status] ?? { label: String(result.status), tone: "text-text-secondary" };
  return (
    <>
      <span className={cn("font-medium", meta.tone)}>{meta.label}</span>
      <span className="text-text-tertiary">{formatTime(result.at)}</span>
      {result.reason && <span className="text-text-secondary">{`原因：${result.reason}`}</span>}
      {result.threadId && (
        <Link to={chatHref(result.threadId)} className="text-accent underline-offset-2 hover:underline">
          查看运行会话
        </Link>
      )}
    </>
  );
}

/** /automation/bots/:botId — sessions, automations with last results, and the definition (loaded separately). */
export default function BotDetailPage({ botId }: { botId: string }) {
  const navigate = useNavigate();
  const { client } = useCodexActions();
  const { unreadThreadIds } = useCodexThreads();
  // Latest client without re-running reads when a provider hands out a new object.
  const clientRef = useRef(client);
  useEffect(() => {
    clientRef.current = client;
  }, [client]);

  const { index, error: indexError, reload: reloadIndex } = useBotIndex();
  const bot = index?.bots.find((b) => b.id === botId) ?? null;
  const invalid = bot ? null : (index?.errors.find((e) => e.id === botId) ?? null);
  const known = Boolean(bot);

  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dryRuns, setDryRuns] = useState<Record<string, BotDryRunResponse>>({});

  const [threadNonce, setThreadNonce] = useState(0);
  const [threads, setThreads] = useState<BotThreadEntry[] | null>(null);
  const [threadsError, setThreadsError] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, ThreadDetail>>({});

  const [defNonce, setDefNonce] = useState(0);
  const [def, setDef] = useState<{ bot: BotSummary | null } | null>(null);
  const [defError, setDefError] = useState<string | null>(null);

  useEffect(() => {
    const bump = () => setThreadNonce((n) => n + 1);
    window.addEventListener(BOTS_CHANGED_EVENT, bump);
    return () => window.removeEventListener(BOTS_CHANGED_EVENT, bump);
  }, []);

  // Sessions: cheap mapping first, then names via thread/read in one batch (failures = no longer available).
  useEffect(() => {
    if (!known) return;
    const controller = new AbortController();
    fetchBotThreads(botId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const rows = (Array.isArray(res?.threads) ? res.threads : []).slice(0, MAX_THREADS);
        setThreads(rows);
        setThreadsError(null);
        const ids = rows.map((r) => r.threadId);
        return Promise.allSettled(ids.map((id) => clientRef.current.readThread(id, false))).then((results) => {
          if (controller.signal.aborted) return;
          const next: Record<string, ThreadDetail> = {};
          results.forEach((r, i) => {
            const t = r.status === "fulfilled" ? r.value?.thread : null;
            next[ids[i]] = t
              ? {
                  state: "ok",
                  title: t.name?.trim() || stripSessionRules(t.preview).trim() || "未命名会话",
                  updatedAt: typeof t.updatedAt === "number" ? t.updatedAt : null,
                }
              : { state: "gone" };
          });
          setDetails(next);
        });
      })
      .catch((err) => {
        if (!controller.signal.aborted) setThreadsError(errText(err));
      });
    return () => controller.abort();
  }, [botId, known, threadNonce]);

  // Definition + dependency status: the slow endpoint, never blocks the sections above.
  useEffect(() => {
    if (!known) return;
    const controller = new AbortController();
    fetchBots(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setDef({ bot: res.bots.find((b) => b.id === botId) ?? null });
        setDefError(null);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setDefError(errText(err));
      });
    return () => controller.abort();
  }, [botId, known, defNonce]);

  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setNotice({ ok: false, message: errText(err) });
    } finally {
      setBusy(null);
    }
  };

  const handleNewThread = () =>
    act("thread", async () => {
      const res = await startBotThread(botId);
      notifyBotsChanged();
      navigate(typeof res.path === "string" && res.path.startsWith("/chat?") ? res.path : chatHref(res.threadId));
    });

  const handleRunNow = (a: BotIndexAutomation) =>
    act(`run:${a.triggerId}`, async () => {
      const res = await runBotAutomation(botId, a.key);
      setNotice(
        res.skipped
          ? { ok: false, message: `已跳过「${a.name}」：${res.reason ?? "未知原因"}` }
          : { ok: true, message: `已触发「${a.name}」。完成后会核验交付物，并通过通知渠道告知结果。` },
      );
      notifyBotsChanged();
    });

  const handleDryRun = (a: BotIndexAutomation) =>
    act(`dry:${a.triggerId}`, async () => {
      const res = await dryRunBotAutomation(botId, a.key);
      setDryRuns((prev) => ({ ...prev, [a.triggerId]: res }));
    });

  const handleToggle = (a: BotIndexAutomation) =>
    act(`toggle:${a.triggerId}`, async () => {
      const next = !a.enabled;
      await updateTrigger(a.triggerId, { enabled: next });
      setNotice({ ok: true, message: `「${a.name}」已${next ? "启用" : "暂停"}定时运行。` });
      notifyBotsChanged();
    });

  const closeDryRun = (triggerId: string) =>
    setDryRuns((prev) => {
      const next = { ...prev };
      delete next[triggerId];
      return next;
    });

  const refreshAll = () => {
    reloadIndex();
    setThreadNonce((n) => n + 1);
    setDefNonce((n) => n + 1);
  };

  const body = (title: string, content: React.ReactNode, actions?: React.ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header title={title}>{actions}</Header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-4xl space-y-4">{content}</div>
      </div>
    </div>
  );

  if (!index) {
    return body(
      botId,
      indexError ? (
        <p className="flex items-center gap-1 text-xs text-danger" title={indexError}>
          <span>加载失败</span>
          <span aria-hidden="true">·</span>
          <button type="button" onClick={reloadIndex} className="text-accent underline-offset-2 hover:underline">
            重试
          </button>
        </p>
      ) : (
        <p className="text-xs text-text-tertiary">正在读取机器人…</p>
      ),
    );
  }

  if (!bot && !invalid) {
    return body(
      "未知机器人",
      <div className={CARD}>
        <p className="font-medium text-text-primary">未找到这个机器人</p>
        <p className="font-mono text-[10px] text-text-tertiary">{botId}</p>
        <Link to="/automation/bots" className="text-accent underline-offset-2 hover:underline">
          返回机器人总览
        </Link>
      </div>,
    );
  }

  if (!bot && invalid) {
    return body(
      invalid.id,
      <div className="space-y-2 rounded-lg border border-danger/40 bg-danger/10 p-4 text-xs text-danger">
        <p className="font-medium">定义校验失败，不会运行</p>
        <ul className="list-disc space-y-0.5 pl-4 font-mono text-[11px]">
          {invalid.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
        <p className="text-text-secondary">修正定义文件后，在机器人总览点「重新加载定义」。</p>
      </div>,
    );
  }

  const b = bot!;
  const rows: Row[] | null = threads
    ? (() => {
        const all: Row[] = threads.map((t) => {
          const detail = details[t.threadId] ?? null;
          return { ...t, detail, updatedAt: detail?.state === "ok" ? detail.updatedAt : null };
        });
        return [
          ...sortBotThreadRows(all.filter((r) => r.detail?.state !== "gone")),
          ...sortBotThreadRows(all.filter((r) => r.detail?.state === "gone")),
        ];
      })()
    : null;
  const defBot = def?.bot ?? null;

  return body(
    b.name,
    <>
      {notice && (
        <div
          role="status"
          className={cn(
            "rounded-lg border p-3 text-xs",
            notice.ok ? "border-accent/40 bg-accent-dim text-accent" : "border-danger/40 bg-danger/10 text-danger",
          )}
        >
          {notice.message}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="min-w-0 font-mono text-[10px] text-text-tertiary">
          {[b.id, defBot?.sandbox].filter(Boolean).join(" · ")}
        </div>
        <button type="button" onClick={() => void handleNewThread()} disabled={busy === "thread"} className={BTN_ACCENT}>
          <Plus className="h-3 w-3" />
          新会话
        </button>
      </div>

      <section className={CARD} aria-labelledby="bot-sessions">
        <h2 id="bot-sessions" className={H2}>
          会话
        </h2>
        {threadsError && <p className="text-danger">{`读取会话失败：${threadsError}`}</p>}
        {!rows && !threadsError && <p className="text-text-tertiary">正在读取会话…</p>}
        {rows && rows.length === 0 && <p className="text-text-tertiary">还没有会话</p>}
        {rows && rows.length > 0 && (
          <ul aria-label="会话" className="divide-y divide-border-subtle rounded-md border border-border-subtle">
            {rows.map((r) => {
              const unread = unreadThreadIds?.has(r.threadId) ?? false;
              const blocked = r.blocked ? (
                <span className="shrink-0 rounded bg-danger/10 px-1.5 py-0.5 text-[10px] text-danger">已封锁</span>
              ) : null;
              if (r.detail?.state === "gone") {
                return (
                  <li key={r.threadId} className="flex items-center gap-2 px-3 py-2 text-text-tertiary">
                    <span className="h-1.5 w-1.5 shrink-0" aria-hidden="true" />
                    <span>会话已不可用</span>
                    <span className="truncate font-mono text-[10px]">{r.threadId}</span>
                    {blocked}
                  </li>
                );
              }
              const title = r.detail?.state === "ok" ? r.detail.title : r.threadId;
              const when = r.updatedAt ? r.updatedAt * 1000 : r.createdAt;
              return (
                <li key={r.threadId}>
                  <Link
                    to={chatHref(r.threadId)}
                    className="flex items-center gap-2 px-3 py-2 transition-colors hover:bg-bg-elevated"
                  >
                    <span
                      aria-hidden="true"
                      data-unread={unread ? "true" : undefined}
                      className={cn("h-1.5 w-1.5 shrink-0 rounded-full", unread ? "bg-accent" : "bg-transparent")}
                    />
                    <span className={cn("min-w-0 flex-1 truncate", unread ? "font-medium text-text-primary" : "text-text-secondary")}>
                      {title}
                    </span>
                    {unread && <span className="sr-only">未读</span>}
                    {blocked}
                    <span className="shrink-0 text-[10px] text-text-tertiary">{formatTime(when)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {threads && threads.length >= MAX_THREADS && (
          <p className="text-[10px] text-text-tertiary">{`只显示最近 ${MAX_THREADS} 个会话。`}</p>
        )}
      </section>

      <section className={CARD} aria-labelledby="bot-automations">
        <h2 id="bot-automations" className={H2}>
          自动化
        </h2>
        {b.automations.length === 0 ? (
          <p className="text-text-tertiary">没有定时自动化</p>
        ) : (
          <div className="divide-y divide-border-subtle rounded-md border border-border-subtle">
            {b.automations.map((a) => {
              const dry = dryRuns[a.triggerId];
              const plan = dry?.plan;
              const full = defBot?.automations.find((x) => x.key === a.key);
              return (
                <div key={a.key} className="space-y-2 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-medium text-text-primary">{a.name}</div>
                      {full && <div className="font-mono text-[10px] text-text-tertiary">{`${full.cron} · ${full.timezone}`}</div>}
                      <div className="font-mono text-[10px] text-text-tertiary">
                        {`下次运行：${a.enabled ? formatTime(a.nextRunAt) : "未启用"} · 上次运行：${formatTime(a.lastRunAt)}`}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                        <LastResult result={a.lastResult} />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button type="button" onClick={() => void handleDryRun(a)} disabled={busy === `dry:${a.triggerId}`} className={BTN_MUTED}>
                        <Eye className="h-3 w-3" />
                        预演
                      </button>
                      <button type="button" onClick={() => void handleRunNow(a)} disabled={busy === `run:${a.triggerId}`} className={BTN_ACCENT}>
                        <Play className="h-3 w-3" />
                        立即运行
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggle(a)}
                        disabled={busy === `toggle:${a.triggerId}`}
                        title={a.enabled ? "点击暂停定时运行" : "点击启用定时运行"}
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
                      {plan && (
                        <div className="font-mono text-[10px] text-text-secondary">
                          {`沙箱 ${plan.sandbox ?? "—"} · 审批 ${plan.approvalPolicy ?? "—"} · 推理 ${plan.effort ?? "模型默认"} · 人设 ${plan.personaChars ?? 0} 字`}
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
      </section>

      <section className={CARD} aria-labelledby="bot-definition">
        <h2 id="bot-definition" className={H2}>
          定义
        </h2>
        {defError && <p className="text-danger">{`读取定义失败：${defError}`}</p>}
        {!def && !defError && <p className="text-text-tertiary">正在读取定义与依赖…</p>}
        {def && !defBot && <p className="text-text-tertiary">定义详情不可用，试试在总览重新加载定义。</p>}
        {defBot && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            <dt className="text-text-tertiary">工作目录</dt>
            <dd className="break-all font-mono text-text-secondary">{defBot.cwd}</dd>
            <dt className="text-text-tertiary">沙箱</dt>
            <dd className="font-mono text-text-secondary">{defBot.sandbox}</dd>
            <dt className="text-text-tertiary">可写目录</dt>
            <dd className="text-text-secondary">
              {defBot.writableRoots.length === 0
                ? "无"
                : defBot.writableRoots.map((p) => (
                    <span key={p} className="block break-all font-mono">
                      {p}
                    </span>
                  ))}
            </dd>
            <dt className="text-text-tertiary">推理</dt>
            <dd className="text-text-secondary">{defBot.effort}</dd>
            <dt className="text-text-tertiary">人设</dt>
            <dd className="text-text-secondary">{`${defBot.personaChars} 字 · ${defBot.personaDelivery}`}</dd>
            <dt className="text-text-tertiary">依赖</dt>
            <dd className={defBot.dependencies.ok ? "text-accent" : "text-danger"}>
              {defBot.dependencies.ok ? "依赖就绪" : `缺少依赖：${defBot.dependencies.missing.join("、")}`}
            </dd>
          </dl>
        )}
      </section>
    </>,
    <button
      type="button"
      onClick={refreshAll}
      className="rounded-md p-1.5 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary"
      aria-label="刷新"
      title="刷新"
    >
      <RefreshCw className="h-3.5 w-3.5" />
    </button>,
  );
}
