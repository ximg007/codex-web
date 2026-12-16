import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import {
  Clock,
  Bell,
  ListOrdered,
  RefreshCw,
  Plus,
  Play,
  Trash2,
  Send,
  CheckCircle2,
  AlertCircle,
  History,
  Monitor,
  MessageCircle,
  Globe,
} from "lucide-react";
import {
  fetchTriggers,
  updateTrigger,
  deleteTrigger,
  fireTrigger,
  fetchRuns,
  fetchChannels,
  upsertChannel,
  deleteChannel,
  testChannel,
  fetchPendingApprovals,
  resolvePendingApproval,
  fetchQueueItems,
  deleteQueueItem,
  type TriggerRecord,
  type GatewayRunRecord,
  type ChannelRecord,
  type PendingApprovalItem,
  type QueuedSubmissionItem,
} from "@/lib/gateway-api";
import { AutomationTriggerWizard } from "@/components/AutomationTriggerWizard";
import { BotsPanel } from "@/components/BotsPanel";
import BotDetailPage from "@/pages/BotDetailPage";
import { automationRoute, type ConfigTab } from "@/lib/bot-nav";
import { cn } from "@/lib/utils";

type AutomationTab = ConfigTab;

const CHANNEL_CARDS: Array<{
  kind: "macos" | "feishu" | "telegram" | "webhook";
  title: string;
  desc: string;
  defaultName: string;
  icon: typeof Monitor;
}> = [
  { kind: "macos", title: "Mac 桌面弹窗提醒", desc: "零配置，点一下立刻开启本机提醒", defaultName: "Mac 本机桌面提醒", icon: Monitor },
  { kind: "feishu", title: "飞书群机器人", desc: "只需粘贴飞书群自定义机器人地址", defaultName: "飞书工作群通知", icon: MessageCircle },
  { kind: "telegram", title: "Telegram 手机推送", desc: "随时在手机接收任务结果与审批", defaultName: "Telegram 手机通知", icon: Send },
  { kind: "webhook", title: "自定义 Webhook", desc: "对接企业微信、钉钉或自建系统", defaultName: "自定义 Webhook 回调", icon: Globe },
];

const TABS: Array<{ id: AutomationTab; label: string; icon: typeof Clock }> = [
  { id: "triggers", label: "触发器与蓝图", icon: Clock },
  { id: "channels", label: "渠道与远程审批", icon: Bell },
  { id: "queue", label: "后台任务队列", icon: ListOrdered },
];

function formatTime(ts?: number | null): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export default function AutomationPage() {
  // The URL is the single source of truth: /automation/{triggers|channels|queue} or /automation/bots.
  const { pathname } = useLocation();
  const route = automationRoute(pathname);
  const view: "config" | "bots" | "bot" | "redirect" =
    route?.kind === "config" ? "config" : route?.kind === "bots" ? "bots" : route?.kind === "bot" ? "bot" : "redirect";
  const activeTab: AutomationTab = route?.kind === "config" ? route.tab : "triggers";
  const [botsRefreshKey, setBotsRefreshKey] = useState(0);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);

  // Triggers
  const [triggers, setTriggers] = useState<TriggerRecord[]>([]);
  const [selectedTriggerId, setSelectedTriggerId] = useState<string | null>(null);
  const [triggerRuns, setTriggerRuns] = useState<GatewayRunRecord[]>([]);

  // Channels & Approvals
  const [channels, setChannels] = useState<ChannelRecord[]>([]);
  const [approvals, setApprovals] = useState<PendingApprovalItem[]>([]);
  const [chName, setChName] = useState("Mac 本机桌面提醒");
  const [chKind, setChKind] = useState<"macos" | "webhook" | "telegram" | "feishu">("macos");
  const [chEndpoint, setChEndpoint] = useState("");
  const [chSecret, setChSecret] = useState("");

  // Queue
  const [queueItems, setQueueItems] = useState<QueuedSubmissionItem[]>([]);
  const [includeDone, setIncludeDone] = useState(false);

  const loadTabData = useCallback(
    async (tab: AutomationTab, signal?: AbortSignal) => {
      setLoading(true);
      try {
        if (tab === "triggers") {
          const res = await fetchTriggers(signal);
          setTriggers(res.triggers);
        } else if (tab === "channels") {
          const [chRes, appRes] = await Promise.all([
            fetchChannels(signal),
            fetchPendingApprovals(signal),
          ]);
          setChannels(chRes.channels);
          setApprovals(appRes.items);
        } else if (tab === "queue") {
          const res = await fetchQueueItems(includeDone, signal);
          setQueueItems(res.items);
        }
      } catch (err) {
        if (signal?.aborted) return;
        setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [includeDone],
  );

  useEffect(() => {
    if (view !== "config") return;
    const controller = new AbortController();
    void loadTabData(activeTab, controller.signal);
    return () => controller.abort();
  }, [activeTab, loadTabData, view]);

  const refreshTriggersList = useCallback(async () => {
    const refreshed = await fetchTriggers();
    setTriggers(refreshed.triggers);
  }, []);

  const handleToggleTrigger = async (trigger: TriggerRecord) => {
    setNotice(null);
    try {
      await updateTrigger(trigger.triggerId, { enabled: !trigger.enabled });
      const refreshed = await fetchTriggers();
      setTriggers(refreshed.triggers);
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleFireTrigger = async (trigger: TriggerRecord) => {
    setNotice(null);
    try {
      await fireTrigger(trigger.triggerId, { manual: true, source: "automation-ui" });
      setNotice({ ok: true, message: `已手动触发「${trigger.name}」，后台无头运行已入队。` });
      const refreshed = await fetchTriggers();
      setTriggers(refreshed.triggers);
      if (selectedTriggerId === trigger.triggerId) {
        const runsRes = await fetchRuns({ triggerId: trigger.triggerId, limit: 20 });
        setTriggerRuns(runsRes.runs);
      }
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleViewTriggerRuns = async (triggerId: string) => {
    setSelectedTriggerId(triggerId);
    try {
      const res = await fetchRuns({ triggerId, limit: 20 });
      setTriggerRuns(res.runs);
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleDeleteTrigger = async (triggerId: string) => {
    setNotice(null);
    try {
      await deleteTrigger(triggerId);
      setTriggers((prev) => prev.filter((item) => item.triggerId !== triggerId));
      if (selectedTriggerId === triggerId) {
        setSelectedTriggerId(null);
        setTriggerRuns([]);
      }
      setNotice({ ok: true, message: "已删除触发器。" });
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chName.trim()) {
      setNotice({ ok: false, message: "请填写渠道名称。" });
      return;
    }
    setNotice(null);
    try {
      const config: Record<string, unknown> =
        chKind === "macos"
          ? {}
          : chKind === "webhook"
            ? { url: chEndpoint.trim(), ...(chSecret.trim() ? { secret: chSecret.trim() } : {}) }
            : chKind === "feishu"
              ? { webhookUrl: chEndpoint.trim() }
              : { botToken: chEndpoint.trim(), chatId: chSecret.trim() };
      await upsertChannel({ name: chName.trim(), kind: chKind, config, enabled: true });
      setChName("");
      setChEndpoint("");
      setChSecret("");
      const refreshed = await fetchChannels();
      setChannels(refreshed.channels);
      setNotice({ ok: true, message: "推送/审批渠道已保存。" });
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleTestChannel = async (channel: ChannelRecord) => {
    setNotice(null);
    try {
      const res = await testChannel(channel.channelId);
      const delivered = Boolean(res.result?.delivered);
      setNotice({
        ok: delivered,
        message: delivered
          ? `渠道「${channel.name}」连通性探针已成功送达。`
          : `渠道「${channel.name}」探针未送达：${JSON.stringify(res.result)}`,
      });
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleDeleteChannel = async (channelId: string) => {
    setNotice(null);
    try {
      await deleteChannel(channelId);
      setChannels((prev) => prev.filter((item) => item.channelId !== channelId));
      setNotice({ ok: true, message: "已删除渠道。" });
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleResolveApproval = async (requestId: string, decision: "accept" | "decline") => {
    setNotice(null);
    try {
      await resolvePendingApproval(requestId, decision);
      setApprovals((prev) => prev.filter((item) => item.requestId !== requestId));
      setNotice({
        ok: true,
        message: decision === "accept" ? "已批准该请求并广播至所有标签页。" : "已拒绝该请求。",
      });
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleDeleteQueueItem = async (id: string) => {
    setNotice(null);
    try {
      await deleteQueueItem(id);
      setQueueItems((prev) => prev.filter((item) => item.id !== id));
      setNotice({ ok: true, message: "已移除队列任务。" });
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  if (view === "redirect") return <Navigate to="/automation/triggers" replace />;
  if (route?.kind === "bot") return <BotDetailPage key={route.botId} botId={route.botId} />;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-4 pl-12 lg:pl-4">
        <h1 className="truncate text-sm font-medium text-text-primary">{view === "bots" ? "机器人" : "全部配置"}</h1>
        <button
          type="button"
          onClick={() => {
            if (view === "bots") setBotsRefreshKey((n) => n + 1);
            else void loadTabData(activeTab);
          }}
          className="flex shrink-0 items-center gap-1.5 rounded-md bg-bg-elevated px-2.5 py-1.5 text-xs text-text-secondary hover:text-text-primary"
        >
          <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
          刷新
        </button>
      </div>

      {/* Tabs */}
      {view === "config" && (
        <nav aria-label="配置分区" className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border-subtle bg-bg-surface/50 px-4 py-2">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <Link
                key={tab.id}
                to={`/automation/${tab.id}`}
                aria-current={active ? "page" : undefined}
                onClick={() => setNotice(null)}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors",
                  active
                    ? "bg-accent-dim font-medium text-accent"
                    : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </Link>
            );
          })}
        </nav>
      )}

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-5xl space-y-4">
          {notice && (
            <div
              className={cn(
                "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs",
                notice.ok
                  ? "border-accent/40 bg-accent-dim text-accent"
                  : "border-danger/40 bg-danger/10 text-danger",
              )}
            >
              {notice.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
              <span className="break-words">{notice.message}</span>
            </div>
          )}

          {/* TAB 1: TRIGGERS */}
          {view === "config" && activeTab === "triggers" && (
            <div className="space-y-4">
              <AutomationTriggerWizard onCreated={refreshTriggersList} onNotice={setNotice} />

              {/* Existing Triggers */}
              <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  已注册触发器 ({triggers.length})
                </h2>
                {triggers.length === 0 ? (
                  <p className="text-xs text-text-tertiary">
                    暂未创建任何自动化触发器。可点击上方快捷蓝图一键生成。
                  </p>
                ) : (
                  <div className="divide-y divide-border-subtle rounded-md border border-border-subtle">
                    {triggers.map((trig) => (
                      <div key={trig.triggerId} className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-text-primary">{trig.name}</span>
                            <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-accent">
                              {trig.kind}
                            </span>
                            <span className="font-mono text-[10px] text-text-tertiary">
                              {trig.sandboxProfile}
                            </span>
                          </div>
                          <div className="truncate text-[11px] text-text-secondary">{trig.promptTemplate}</div>
                          <div className="font-mono text-[10px] text-text-tertiary">
                            上次触发：{formatTime(trig.lastFiredAt)} · {trig.cwd || "默认目录"}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleFireTrigger(trig)}
                            className="flex items-center gap-1 rounded bg-accent-dim px-2.5 py-1 text-[11px] text-accent hover:opacity-90"
                          >
                            <Play className="h-3 w-3" />
                            立即执行
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleViewTriggerRuns(trig.triggerId)}
                            className="flex items-center gap-1 rounded bg-bg-elevated px-2 py-1 text-[11px] text-text-secondary hover:text-text-primary"
                          >
                            <History className="h-3 w-3" />
                            历史
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleTrigger(trig)}
                            className="rounded bg-bg-elevated px-2 py-1 text-[11px] text-text-secondary hover:text-text-primary"
                          >
                            {trig.enabled ? "已启用" : "已暂停"}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteTrigger(trig.triggerId)}
                            aria-label={`删除触发器 ${trig.name}`}
                            className="rounded p-1 text-text-tertiary hover:bg-danger/10 hover:text-danger"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {selectedTriggerId && (
                  <div className="rounded-md border border-border-default bg-bg-base p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-text-primary">
                        触发器运行历史（{selectedTriggerId.slice(0, 12)}）
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedTriggerId(null)}
                        className="text-text-tertiary hover:text-text-primary"
                      >
                        关闭
                      </button>
                    </div>
                    {triggerRuns.length === 0 ? (
                      <p className="text-xs text-text-tertiary">该触发器尚无运行记录。</p>
                    ) : (
                      <div className="divide-y divide-border-subtle font-mono text-[11px]">
                        {triggerRuns.map((run) => (
                          <div key={run.runId} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                            <span className="text-text-primary">
                              {run.status} · thread {run.threadId.slice(0, 12)}
                            </span>
                            <span className="text-text-tertiary">{formatTime(run.startedAt)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>
          )}

          {view === "bots" && <BotsPanel onNotice={setNotice} refreshKey={botsRefreshKey} linkNames />}

          {/* TAB 2: CHANNELS & APPROVALS */}
          {activeTab === "channels" && (
            <div className="space-y-4">
              <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  待处理远程审批 ({approvals.length})
                </h2>
                {approvals.length === 0 ? (
                  <p className="text-xs text-text-tertiary">当前无挂起的人工审批请求。</p>
                ) : (
                  <div className="divide-y divide-border-subtle rounded border border-border-subtle">
                    {approvals.map((item) => (
                      <div key={item.requestId} className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-mono text-text-primary">{item.method}</div>
                          <div className="font-mono text-[11px] text-text-tertiary">
                            {formatTime(item.createdAt)} · thread {item.threadId || "—"}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleResolveApproval(item.requestId, "accept")}
                            className="rounded bg-accent px-2.5 py-1 text-[11px] font-medium text-bg-base"
                          >
                            批准
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleResolveApproval(item.requestId, "decline")}
                            className="rounded bg-danger/15 px-2.5 py-1 text-[11px] text-danger"
                          >
                            拒绝
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
                <div>
                  <h2 className="text-xs font-medium text-text-primary">
                    选择接收通知的方式 ({channels.length})
                  </h2>
                  <p className="mt-0.5 text-xs text-text-secondary">
                    点选一种提醒方式，只填必要信息即可开启任务完成推送与远程审批。
                  </p>
                </div>

                <div className="grid gap-2 sm:grid-cols-4">
                  {CHANNEL_CARDS.map((card) => {
                    const Icon = card.icon;
                    const selected = chKind === card.kind;
                    return (
                      <button
                        key={card.kind}
                        type="button"
                        onClick={() => {
                          setChKind(card.kind);
                          setChName(card.defaultName);
                          setChEndpoint("");
                          setChSecret("");
                        }}
                        className={cn(
                          "rounded-md border p-3 text-left transition-colors",
                          selected
                            ? "border-accent bg-accent-dim"
                            : "border-border-subtle bg-bg-base hover:bg-bg-elevated",
                        )}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-medium text-text-primary">
                          <Icon className="h-3.5 w-3.5 text-accent" />
                          {card.title}
                        </div>
                        <div className="mt-1 text-[11px] text-text-secondary">{card.desc}</div>
                      </button>
                    );
                  })}
                </div>

                <form onSubmit={handleCreateChannel} className="grid gap-3 sm:grid-cols-3 items-end rounded-md border border-border-subtle bg-bg-base/60 p-3">
                  <label className="space-y-1 text-xs">
                    <span className="text-text-tertiary">提醒渠道名称</span>
                    <input
                      type="text"
                      value={chName}
                      onChange={(e) => setChName(e.target.value)}
                      placeholder="如：Mac 本机桌面提醒"
                      className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
                    />
                  </label>

                  {chKind === "macos" && (
                    <div className="text-xs text-text-secondary">
                      无需填写地址或密钥，点右侧按钮立即启用本机系统通知。
                    </div>
                  )}

                  {chKind === "feishu" && (
                    <label className="space-y-1 text-xs">
                      <span className="text-text-tertiary">飞书自定义机器人 Webhook 地址</span>
                      <input
                        type="text"
                        value={chEndpoint}
                        onChange={(e) => setChEndpoint(e.target.value)}
                        placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                        className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
                      />
                    </label>
                  )}

                  {chKind === "webhook" && (
                    <label className="space-y-1 text-xs">
                      <span className="text-text-tertiary">回调接收 URL</span>
                      <input
                        type="text"
                        value={chEndpoint}
                        onChange={(e) => setChEndpoint(e.target.value)}
                        placeholder="https://..."
                        className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
                      />
                    </label>
                  )}

                  {chKind === "telegram" && (
                    <label className="space-y-1 text-xs">
                      <span className="text-text-tertiary">Bot Token</span>
                      <input
                        type="text"
                        value={chEndpoint}
                        onChange={(e) => setChEndpoint(e.target.value)}
                        placeholder="从 @BotFather 获取"
                        className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
                      />
                    </label>
                  )}

                  <button
                    type="submit"
                    className="flex items-center justify-center gap-1 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-bg-base hover:opacity-90"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {chKind === "macos" ? "一键开启桌面提醒" : "保存并启用渠道"}
                  </button>

                  {(chKind === "webhook" || chKind === "telegram") && (
                    <label className="space-y-1 text-xs sm:col-span-3">
                      <span className="text-text-tertiary">
                        {chKind === "telegram" ? "接收消息的 Chat ID" : "签名密钥 Secret（可选，用于防伪造）"}
                      </span>
                      <input
                        type="text"
                        value={chSecret}
                        onChange={(e) => setChSecret(e.target.value)}
                        className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
                      />
                    </label>
                  )}
                </form>

                {channels.length === 0 ? (
                  <p className="text-xs text-text-tertiary">暂未配置通知渠道。</p>
                ) : (
                  <div className="divide-y divide-border-subtle rounded border border-border-subtle">
                    {channels.map((ch) => (
                      <div key={ch.channelId} className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-text-primary">{ch.name}</span>
                            <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-accent">
                              {ch.kind}
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-text-tertiary">
                            ID: {ch.channelId.slice(0, 14)}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleTestChannel(ch)}
                            className="flex items-center gap-1 rounded bg-bg-elevated px-2.5 py-1 text-[11px] text-text-secondary hover:text-text-primary"
                          >
                            <Send className="h-3 w-3" />
                            连通测试
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteChannel(ch.channelId)}
                            aria-label={`删除渠道 ${ch.name}`}
                            className="rounded p-1 text-text-tertiary hover:bg-danger/10 hover:text-danger"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 3: QUEUE */}
          {activeTab === "queue" && (
            <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  服务端持久化任务队列 ({queueItems.length})
                </h2>
                <label className="flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeDone}
                    onChange={(e) => setIncludeDone(e.target.checked)}
                  />
                  包含已派发 / 历史任务
                </label>
              </div>
              {queueItems.length === 0 ? (
                <p className="text-xs text-text-tertiary">当前无排队任务。</p>
              ) : (
                <div className="divide-y divide-border-subtle rounded border border-border-subtle text-xs">
                  {queueItems.map((item) => (
                    <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 font-mono">
                          <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-accent">
                            {item.status}
                          </span>
                          <span className="text-text-primary">thread {item.threadId.slice(0, 14)}</span>
                        </div>
                        <div className="font-mono text-[11px] text-text-tertiary">
                          创建：{formatTime(item.createdAt)} · 位置 #{item.position}
                        </div>
                      </div>
                      {item.status === "queued" && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteQueueItem(item.id)}
                          className="rounded bg-danger/10 px-2.5 py-1 text-[11px] text-danger hover:bg-danger/20"
                        >
                          取消任务
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
