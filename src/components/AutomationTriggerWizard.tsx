import { useState } from "react";
import { Sparkles, Plus, Loader2, ChevronDown, ChevronRight } from "lucide-react";
import { createTrigger, parseConfigIntent, type TriggerRecord } from "@/lib/gateway-api";
import { WizardStepper, type WizardStepItem } from "@/components/WizardStepper";
import { cn } from "@/lib/utils";

const TRIGGER_STEPS: WizardStepItem[] = [
  { step: 1, title: "一句话描述或选蓝图", hint: "AI 自动填好参数" },
  { step: 2, title: "选择时机与安全级别", hint: "免写 Cron 表达式" },
  { step: 3, title: "核对并创建", hint: "三步完成闭环" },
];

const SCHEDULE_PRESETS = [
  { id: "daily-9", label: "每天早上 09:00", cron: "0 9 * * *" },
  { id: "weekday-18", label: "工作日 18:00（收盘/下班）", cron: "0 18 * * 1-5" },
  { id: "hourly", label: "每小时整点", cron: "0 * * * *" },
  { id: "every-30m", label: "每 30 分钟一次", cron: "*/30 * * * *" },
  { id: "monday-9", label: "每周一早上 09:00", cron: "0 9 * * 1" },
];

const BLUEPRINTS = [
  {
    id: "daily-repo-health",
    title: "每日仓库健康巡检",
    desc: "每天早上 09:00 自动检查代码状态、测试与异常",
    badge: "每天 09:00 · 只读安全",
    name: "每日仓库健康巡检",
    kind: "cron" as const,
    cron: "0 9 * * *",
    watchPath: "/Users/adisonlau/codex-web",
    secret: "codex-webhook-secret",
    cwd: "/Users/adisonlau/codex-web",
    sandboxProfile: "read-only" as const,
    promptTemplate: "检查当前仓库 git status、最近提交与 npm run check 状态，输出精简健康摘要。",
  },
  {
    id: "fs-watch-review",
    title: "核心代码变动自动审查",
    desc: "监听源码目录变动，自动生成只读安全风险提示",
    badge: "文件变动触发 · 只读安全",
    name: "核心目录变更审查",
    kind: "fs_watch" as const,
    cron: "0 9 * * *",
    watchPath: "/Users/adisonlau/codex-web/server",
    secret: "codex-webhook-secret",
    cwd: "/Users/adisonlau/codex-web",
    sandboxProfile: "read-only" as const,
    promptTemplate: "检测刚变更的文件（{{event.filename}}），列出潜在安全边界或竞态风险。",
  },
  {
    id: "ci-webhook-triage",
    title: "外部 CI 失败自动诊断",
    desc: "接收构建失败回调，自动定位根因并给最小修复建议",
    badge: "外部回调 · 只读安全",
    name: "CI 失败自动归因",
    kind: "webhook" as const,
    cron: "0 9 * * *",
    watchPath: "/Users/adisonlau/codex-web",
    secret: "ci-webhook-secret",
    cwd: "/Users/adisonlau/codex-web",
    sandboxProfile: "read-only" as const,
    promptTemplate: "根据 Webhook 负载分析本次 CI 失败根因并给出最小修复建议。",
  },
];

function describeSchedule(kind: "cron" | "fs_watch" | "webhook", cron: string, watchPath: string): string {
  if (kind === "fs_watch") return `监听目录变动：${watchPath || "当前目录"}`;
  if (kind === "webhook") return "收到外部 Webhook 签名请求时触发";
  const preset = SCHEDULE_PRESETS.find((item) => item.cron === cron.trim());
  return preset ? `定时执行：${preset.label}` : `自定义定时（${cron}）`;
}

export function AutomationTriggerWizard({
  onCreated,
  onNotice,
}: {
  onCreated: () => Promise<void>;
  onNotice: (notice: { ok: boolean; message: string } | null) => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [nlText, setNlText] = useState("");
  const [parsing, setParsing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<"cron" | "fs_watch" | "webhook">("cron");
  const [cron, setCron] = useState("0 9 * * *");
  const [watchPath, setWatchPath] = useState("/Users/adisonlau/codex-web");
  const [secret, setSecret] = useState("codex-webhook-secret");
  const [cwd, setCwd] = useState("/Users/adisonlau/codex-web");
  const [sandboxProfile, setSandboxProfile] = useState<"read-only" | "workspace-write">("read-only");
  const [promptTemplate, setPromptTemplate] = useState("");

  const handleParseNl = async () => {
    if (!nlText.trim()) {
      onNotice({ ok: false, message: "请先用一句话描述你想自动执行的任务。" });
      return;
    }
    setParsing(true);
    onNotice(null);
    try {
      const res = await parseConfigIntent<Partial<TriggerRecord>>({
        target: "trigger",
        text: nlText.trim(),
        defaultCwd: cwd,
      });
      const cfg = res.config;
      const nextKind = (cfg.kind as "cron" | "fs_watch" | "webhook") || "cron";
      setName(String(cfg.name || nlText.trim().slice(0, 24)));
      setKind(nextKind);
      const specObj = (cfg.spec && typeof cfg.spec === "object" ? cfg.spec : {}) as Record<string, unknown>;
      if (nextKind === "cron" && typeof specObj.cron === "string") setCron(specObj.cron);
      if (nextKind === "fs_watch" && typeof specObj.watchPath === "string") setWatchPath(specObj.watchPath);
      if (nextKind === "webhook" && typeof specObj.secret === "string") setSecret(specObj.secret);
      if (typeof cfg.cwd === "string" && cfg.cwd) setCwd(cfg.cwd);
      setSandboxProfile(cfg.sandboxProfile === "workspace-write" ? "workspace-write" : "read-only");
      setPromptTemplate(String(cfg.promptTemplate || nlText.trim()));
      setStep(2);
      onNotice({
        ok: true,
        message: `${res.summary}（${res.source === "llm" ? "AI 智能解析" : "快速规则解析"}，请核对第 2 步选项）`,
      });
    } catch (err) {
      onNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setParsing(false);
    }
  };

  const applyBlueprint = (bp: (typeof BLUEPRINTS)[number]) => {
    setName(bp.name);
    setKind(bp.kind);
    setCron(bp.cron);
    setWatchPath(bp.watchPath);
    setSecret(bp.secret);
    setCwd(bp.cwd);
    setSandboxProfile(bp.sandboxProfile);
    setPromptTemplate(bp.promptTemplate);
    setStep(2);
    onNotice({ ok: true, message: `已载入蓝图「${bp.title}」，核对后点下一步即可完成创建。` });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !promptTemplate.trim()) {
      onNotice({ ok: false, message: "请先填写任务名称和执行内容。" });
      return;
    }
    setCreating(true);
    onNotice(null);
    try {
      const spec: Record<string, unknown> =
        kind === "cron"
          ? { cron: cron.trim() || "0 9 * * *" }
          : kind === "fs_watch"
            ? { watchPath: watchPath.trim() || cwd.trim() }
            : { secret: secret.trim() || "codex-webhook-secret" };
      await createTrigger({
        name: name.trim(),
        kind,
        spec,
        promptTemplate: promptTemplate.trim(),
        cwd: cwd.trim() || null,
        sandboxProfile,
        enabled: true,
      });
      setNlText("");
      setName("");
      setPromptTemplate("");
      setStep(1);
      await onCreated();
      onNotice({ ok: true, message: "自动化任务已创建并开始运行。" });
    } catch (err) {
      onNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setCreating(false);
    }
  };

  const matchedPresetCron = SCHEDULE_PRESETS.some((item) => item.cron === cron.trim()) ? cron.trim() : "__custom__";

  return (
    <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
      <div>
        <h2 className="text-xs font-medium text-text-primary">新建自动化任务（三步向导 · 免写 Cron）</h2>
        <p className="mt-0.5 text-xs text-text-secondary">
          用一句话告诉系统“什么时候自动做什么”，或直接选择场景蓝图，3 步即可上线。
        </p>
      </div>

      <WizardStepper steps={TRIGGER_STEPS} currentStep={step} onSelectStep={setStep} />

      {step === 1 && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={nlText}
              onChange={(e) => setNlText(e.target.value)}
              placeholder="例如：每天早上9点检查 codex-web 仓库的测试和 git 状态并汇报"
              className="min-w-[220px] flex-1 rounded-md border border-border-default bg-bg-base px-3 py-2 text-xs text-text-primary"
            />
            <button
              type="button"
              disabled={parsing}
              onClick={() => void handleParseNl()}
              className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-2 text-xs font-medium text-bg-base hover:opacity-90 disabled:opacity-50"
            >
              {parsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              AI 智能解析并下一步
            </button>
          </div>

          <div className="text-[11px] text-text-tertiary">或者直接点击快捷蓝图（一键载入）：</div>
          <div className="grid gap-2.5 sm:grid-cols-3">
            {BLUEPRINTS.map((bp) => (
              <button
                key={bp.id}
                type="button"
                onClick={() => applyBlueprint(bp)}
                className="rounded-md border border-border-subtle bg-bg-base p-3 text-left transition-colors hover:border-accent/50 hover:bg-bg-elevated"
              >
                <div className="text-xs font-medium text-text-primary">{bp.title}</div>
                <div className="mt-1 text-[11px] text-text-secondary">{bp.desc}</div>
                <div className="mt-2 text-[10px] text-accent">{bp.badge}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-3 rounded-md border border-border-subtle bg-bg-base/60 p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="text-text-tertiary">任务名称</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：每日代码健康体检"
                className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-text-tertiary">触发方式</span>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as "cron" | "fs_watch" | "webhook")}
                className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
              >
                <option value="cron">按时间表定时运行</option>
                <option value="fs_watch">文件夹变动时自动运行</option>
                <option value="webhook">外部系统 Webhook 通知时运行</option>
              </select>
            </label>

            {kind === "cron" && (
              <label className="space-y-1 text-xs">
                <span className="text-text-tertiary">执行频率</span>
                <select
                  value={matchedPresetCron}
                  onChange={(e) => {
                    if (e.target.value !== "__custom__") {
                      setCron(e.target.value);
                    } else {
                      setShowAdvanced(true);
                    }
                  }}
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
                >
                  {SCHEDULE_PRESETS.map((item) => (
                    <option key={item.id} value={item.cron}>
                      {item.label}
                    </option>
                  ))}
                  <option value="__custom__">自定义时间（在下方高级项设置）</option>
                </select>
              </label>
            )}

            {kind === "fs_watch" && (
              <label className="space-y-1 text-xs">
                <span className="text-text-tertiary">要监听的文件夹路径</span>
                <input
                  type="text"
                  value={watchPath}
                  onChange={(e) => setWatchPath(e.target.value)}
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
                />
              </label>
            )}

            <label className="space-y-1 text-xs">
              <span className="text-text-tertiary">安全权限级别</span>
              <select
                value={sandboxProfile}
                onChange={(e) => setSandboxProfile(e.target.value as "read-only" | "workspace-write")}
                className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
              >
                <option value="read-only">只读巡检（绝不改动代码，推荐）</option>
                <option value="workspace-write">允许修改工作区文件</option>
              </select>
            </label>

            <label className="space-y-1 text-xs sm:col-span-2">
              <span className="text-text-tertiary">要让 AI 执行什么任务</span>
              <textarea
                rows={2}
                value={promptTemplate}
                onChange={(e) => setPromptTemplate(e.target.value)}
                placeholder="用中文写清楚任务目标，例如：检查最新改动、运行单测并汇报风险"
                className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
              />
            </label>
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex items-center gap-1 text-[11px] text-text-tertiary hover:text-text-primary"
            >
              {showAdvanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              高级技术参数（项目目录、Cron 原始表达式与签名密钥）
            </button>
            {showAdvanced && (
              <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="text-text-tertiary">执行目录 (cwd)</span>
                  <input
                    type="text"
                    value={cwd}
                    onChange={(e) => setCwd(e.target.value)}
                    className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
                  />
                </label>
                {kind === "cron" && (
                  <label className="space-y-1 text-xs">
                    <span className="text-text-tertiary">5 段 Cron 表达式</span>
                    <input
                      type="text"
                      value={cron}
                      onChange={(e) => setCron(e.target.value)}
                      className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
                    />
                  </label>
                )}
                {kind === "webhook" && (
                  <label className="space-y-1 text-xs">
                    <span className="text-text-tertiary">HMAC 签名密钥</span>
                    <input
                      type="text"
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                      className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
                    />
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="flex justify-between pt-1">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
            >
              上一步
            </button>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-bg-base hover:opacity-90"
            >
              下一步：核对创建
            </button>
          </div>
        </div>
      )}

      {step === 3 && (
        <form onSubmit={handleSubmit} className="space-y-3 rounded-md border border-accent/40 bg-bg-base p-3.5 text-xs">
          <div className="font-medium text-text-primary">确认自动化任务清单</div>
          <dl className="grid gap-1.5 sm:grid-cols-2 text-text-secondary">
            <div>
              <dt className="inline text-text-tertiary">任务名称：</dt>
              <dd className="inline font-medium text-text-primary">{name || "未命名任务"}</dd>
            </div>
            <div>
              <dt className="inline text-text-tertiary">触发时机：</dt>
              <dd className="inline text-accent">{describeSchedule(kind, cron, watchPath)}</dd>
            </div>
            <div>
              <dt className="inline text-text-tertiary">安全级别：</dt>
              <dd className="inline">{sandboxProfile === "read-only" ? "只读巡检（安全）" : "允许修改工作区"}</dd>
            </div>
            <div>
              <dt className="inline text-text-tertiary">工作目录：</dt>
              <dd className="inline font-mono">{cwd || "默认目录"}</dd>
            </div>
          </dl>
          <div className="rounded bg-bg-surface p-2 text-[11px] text-text-secondary">
            <span className="text-text-tertiary">执行指令：</span>
            {promptTemplate || "（未填写）"}
          </div>
          <div className="flex justify-between pt-1">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
            >
              返回修改
            </button>
            <button
              type="submit"
              disabled={creating}
              className={cn(
                "flex items-center gap-1.5 rounded-md bg-accent px-4 py-1.5 text-xs font-medium text-bg-base hover:opacity-90 disabled:opacity-50",
              )}
            >
              {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              确认并开启任务
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
