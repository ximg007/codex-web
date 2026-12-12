import { useState } from "react";
import {
  Sparkles,
  Save,
  Play,
  Plus,
  Trash2,
  Loader2,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import {
  upsertPolicyRule,
  deletePolicyRule,
  dryRunPolicyRule,
  updateDefaultBudget,
  parseConfigIntent,
  type PolicyRuleRecord,
  type PolicyDryRunResult,
  type DefaultBudgetConfig,
} from "@/lib/gateway-api";
import { WizardStepper, type WizardStepItem } from "@/components/WizardStepper";
import { cn } from "@/lib/utils";

const POLICY_WIZARD_STEPS: WizardStepItem[] = [
  { step: 1, title: "描述需求或选模板", hint: "一句话或一键预设" },
  { step: 2, title: "确认业务选项", hint: "无需手写正则代码" },
  { step: 3, title: "核对并启用", hint: "三步完成闭环" },
];

const BUDGET_PRESETS = [
  { id: "light", label: "轻量省钱档", desc: "20万 Token · 15 轮 · 5 分钟", tokens: 200000, turns: 15, mins: 5 },
  { id: "standard", label: "常规开发档", desc: "60万 Token · 30 轮 · 15 分钟", tokens: 600000, turns: 30, mins: 15 },
  { id: "deep", label: "深度长任务档", desc: "150万 Token · 60 轮 · 30 分钟", tokens: 1500000, turns: 60, mins: 30 },
];

const POLICY_PRESETS = [
  {
    id: "allow-git-readonly",
    title: "放行只读 Git 查询",
    desc: "自动允许 git status / diff / log，减少打扰",
    name: "放行只读 Git 查询",
    scope: "all" as const,
    method: "item/commandExecution/requestApproval",
    action: "allow" as const,
    commandRegex: "^git\\s+(status|diff|log)(\\s|$)",
    priority: 30,
  },
  {
    id: "allow-tests",
    title: "放行项目测试命令",
    desc: "自动允许 npm test / vitest / pytest 验证",
    name: "放行项目测试命令",
    scope: "all" as const,
    method: "item/commandExecution/requestApproval",
    action: "allow" as const,
    commandRegex: "^(npm\\s+test|npm\\s+run\\s+test|npx\\s+vitest|vitest|pytest)(\\s|$)",
    priority: 30,
  },
  {
    id: "deny-force-push",
    title: "全局拦截 Git 强推",
    desc: "无论交互还是后台都禁止 git push --force",
    name: "全局拦截 Git 强推",
    scope: "all" as const,
    method: "item/commandExecution/requestApproval",
    action: "deny" as const,
    commandRegex: "git\\s+push.*(--force|-f\\b)",
    priority: 10,
  },
  {
    id: "deny-headless-write",
    title: "后台任务禁止改文件",
    desc: "自动化任务运行期间严格阻止写入任何代码文件",
    name: "后台任务禁止改文件",
    scope: "headless" as const,
    method: "item/fileChange/requestApproval",
    action: "deny" as const,
    commandRegex: "",
    priority: 10,
  },
];

const DRY_RUN_SCENARIOS = [
  { id: "rm", label: "高危删库命令", desc: "后台尝试强制删除目录", method: "item/commandExecution/requestApproval", command: "rm -rf /tmp/demo", isHeadless: true },
  { id: "push", label: "Git 强制推送", desc: "尝试覆盖远端分支历史", method: "item/commandExecution/requestApproval", command: "git push --force origin main", isHeadless: true },
  { id: "test", label: "运行项目测试", desc: "常规 npm test 回归校验", method: "item/commandExecution/requestApproval", command: "npm test", isHeadless: false },
  { id: "write", label: "后台修改文件", desc: "只读自动任务尝试写文件", method: "item/fileChange/requestApproval", command: "", isHeadless: true },
];

const ACTION_LABELS: Record<string, string> = {
  allow: "自动放行",
  deny: "自动拦截",
  ask: "人工确认",
};

const SCOPE_LABELS: Record<string, string> = {
  all: "全部场景（对话 + 后台）",
  headless: "仅后台自动任务",
  interactive: "仅手动对话",
};

const METHOD_LABELS: Record<string, string> = {
  "item/commandExecution/requestApproval": "执行终端命令",
  "item/fileChange/requestApproval": "修改项目文件",
  "item/permissions/requestApproval": "申请额外权限",
  "*": "所有操作",
};

export function OpsGuardrailsPanel({
  rules,
  budget,
  onBudgetChange,
  onRefreshRules,
  onNotice,
}: {
  rules: PolicyRuleRecord[];
  budget: DefaultBudgetConfig;
  onBudgetChange: (next: DefaultBudgetConfig) => void;
  onRefreshRules: () => Promise<void>;
  onNotice: (notice: { ok: boolean; message: string } | null) => void;
}) {
  const [budgetTokensInput, setBudgetTokensInput] = useState(() =>
    budget.maxTotalTokens ? String(budget.maxTotalTokens) : "",
  );
  const [budgetTurnsInput, setBudgetTurnsInput] = useState(() =>
    budget.maxTurns ? String(budget.maxTurns) : "",
  );
  const [budgetWallMinInput, setBudgetWallMinInput] = useState(() =>
    budget.maxWallClockMs ? String(Math.max(1, Math.round(budget.maxWallClockMs / 60000))) : "",
  );
  const [savingBudget, setSavingBudget] = useState(false);

  // 3-step guided policy wizard
  const [policyStep, setPolicyStep] = useState<1 | 2 | 3>(1);
  const [policyNlText, setPolicyNlText] = useState("");
  const [parsingNl, setParsingNl] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [ruleName, setRuleName] = useState("");
  const [ruleScope, setRuleScope] = useState<"all" | "headless" | "interactive">("all");
  const [ruleMethod, setRuleMethod] = useState("item/commandExecution/requestApproval");
  const [ruleAction, setRuleAction] = useState<"allow" | "deny" | "ask">("deny");
  const [ruleRegex, setRuleRegex] = useState("");
  const [ruleCwdPrefix, setRuleCwdPrefix] = useState("");
  const [rulePriority, setRulePriority] = useState("30");

  // Scenario dry-run
  const [dryCommand, setDryCommand] = useState("rm -rf /tmp/demo");
  const [dryCwd, setDryCwd] = useState("");
  const [dryHeadless, setDryHeadless] = useState(true);
  const [showCustomDryRun, setShowCustomDryRun] = useState(false);
  const [dryResult, setDryResult] = useState<PolicyDryRunResult | null>(null);

  const handleSaveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBudget(true);
    onNotice(null);
    try {
      const res = await updateDefaultBudget({
        enabled: budget.enabled,
        maxTotalTokens: budgetTokensInput.trim() ? Number(budgetTokensInput.trim()) : null,
        maxTurns: budgetTurnsInput.trim() ? Number(budgetTurnsInput.trim()) : null,
        maxWallClockMs: budgetWallMinInput.trim() ? Number(budgetWallMinInput.trim()) * 60000 : null,
      });
      onBudgetChange(res.budget);
      onNotice({ ok: true, message: "费用与时长安全护栏已保存并生效。" });
    } catch (err) {
      onNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setSavingBudget(false);
    }
  };

  const handleParseNl = async () => {
    if (!policyNlText.trim()) {
      onNotice({ ok: false, message: "请先用一句话描述想要的安全规则。" });
      return;
    }
    setParsingNl(true);
    onNotice(null);
    try {
      const res = await parseConfigIntent<Partial<PolicyRuleRecord>>({
        target: "policy",
        text: policyNlText.trim(),
      });
      const cfg = res.config;
      setRuleName(String(cfg.name || policyNlText.trim().slice(0, 28)));
      setRuleScope((cfg.scope as "all" | "headless" | "interactive") || "all");
      setRuleMethod(String(cfg.method || "item/commandExecution/requestApproval"));
      setRuleAction((cfg.action as "allow" | "deny" | "ask") || "deny");
      setRuleRegex(cfg.commandRegex ? String(cfg.commandRegex) : "");
      setRuleCwdPrefix(cfg.cwdPrefix ? String(cfg.cwdPrefix) : "");
      setRulePriority(String(cfg.priority ?? 30));
      setPolicyStep(2);
      onNotice({
        ok: true,
        message: `${res.summary}（${res.source === "llm" ? "AI 智能解析" : "快速规则解析"}，请核对第 2 步业务选项）`,
      });
    } catch (err) {
      onNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setParsingNl(false);
    }
  };

  const applyPreset = (preset: (typeof POLICY_PRESETS)[number]) => {
    setRuleName(preset.name);
    setRuleScope(preset.scope);
    setRuleMethod(preset.method);
    setRuleAction(preset.action);
    setRuleRegex(preset.commandRegex);
    setRuleCwdPrefix("");
    setRulePriority(String(preset.priority));
    setPolicyStep(2);
    onNotice({ ok: true, message: `已载入模板「${preset.title}」，核对后点下一步即可启用。` });
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleName.trim()) {
      onNotice({ ok: false, message: "请填写规则名称。" });
      return;
    }
    onNotice(null);
    try {
      await upsertPolicyRule({
        name: ruleName.trim(),
        scope: ruleScope,
        method: ruleMethod,
        commandRegex: ruleRegex.trim() || null,
        cwdPrefix: ruleCwdPrefix.trim() || null,
        action: ruleAction,
        priority: Number(rulePriority) || 30,
        enabled: true,
      });
      setRuleName("");
      setRuleRegex("");
      setRuleCwdPrefix("");
      setPolicyNlText("");
      setPolicyStep(1);
      await onRefreshRules();
      onNotice({ ok: true, message: "安全规则已启用并立即生效。" });
    } catch (err) {
      onNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const runScenarioDryRun = async (sc: (typeof DRY_RUN_SCENARIOS)[number]) => {
    onNotice(null);
    try {
      const res = await dryRunPolicyRule({
        method: sc.method,
        command: sc.command,
        cwd: dryCwd,
        isHeadless: sc.isHeadless,
      });
      setDryResult(res);
    } catch (err) {
      onNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleCustomDryRun = async (e: React.FormEvent) => {
    e.preventDefault();
    onNotice(null);
    try {
      const res = await dryRunPolicyRule({
        method: "item/commandExecution/requestApproval",
        command: dryCommand,
        cwd: dryCwd,
        isHeadless: dryHeadless,
      });
      setDryResult(res);
    } catch (err) {
      onNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div className="space-y-4">
      {/* 1. BudgetGuard Smart Presets */}
      <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-medium text-text-primary">费用与时长安全护栏（超限自动刹车）</h2>
            <p className="mt-0.5 text-xs text-text-secondary">
              直接点选推荐档位或微调上限，防止任务死循环多花钱；超限时网关自动中断。
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs text-text-primary cursor-pointer">
            <input
              type="checkbox"
              checked={budget.enabled}
              onChange={(e) => onBudgetChange({ ...budget, enabled: e.target.checked })}
              className="rounded border-border-default"
            />
            开启自动刹车
          </label>
        </div>

        <div className="grid gap-2 sm:grid-cols-3">
          {BUDGET_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                onBudgetChange({ ...budget, enabled: true });
                setBudgetTokensInput(String(preset.tokens));
                setBudgetTurnsInput(String(preset.turns));
                setBudgetWallMinInput(String(preset.mins));
              }}
              className="rounded-md border border-border-subtle bg-bg-base p-2.5 text-left transition-colors hover:border-accent/50 hover:bg-bg-elevated"
            >
              <div className="text-xs font-medium text-text-primary">{preset.label}</div>
              <div className="mt-0.5 text-[11px] text-text-secondary">{preset.desc}</div>
            </button>
          ))}
        </div>

        <form onSubmit={handleSaveBudget} className="grid gap-3 sm:grid-cols-4 items-end">
          <label className="space-y-1 text-xs">
            <span className="text-text-tertiary">单次最大 Token（留空不限）</span>
            <input
              type="number"
              min="1"
              value={budgetTokensInput}
              onChange={(e) => setBudgetTokensInput(e.target.value)}
              placeholder="如 600000"
              className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-text-tertiary">最多连续轮次</span>
            <input
              type="number"
              min="1"
              value={budgetTurnsInput}
              onChange={(e) => setBudgetTurnsInput(e.target.value)}
              placeholder="如 30"
              className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-text-tertiary">最长运行时间（分钟）</span>
            <input
              type="number"
              min="1"
              value={budgetWallMinInput}
              onChange={(e) => setBudgetWallMinInput(e.target.value)}
              placeholder="如 15"
              className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
            />
          </label>
          <button
            type="submit"
            disabled={savingBudget}
            className="flex items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-bg-base hover:opacity-90 disabled:opacity-50"
          >
            {savingBudget ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            保存预算
          </button>
        </form>
      </section>

      {/* 2. Policy 3-Step Guided Wizard */}
      <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
        <div>
          <h2 className="text-xs font-medium text-text-primary">安全审批规则向导（三步配置 · 免写正则）</h2>
          <p className="mt-0.5 text-xs text-text-secondary">
            用大白话告诉系统“允许做什么”或“禁止做什么”，或直接选择下方场景模板，3 步即可生效。
          </p>
        </div>

        <WizardStepper steps={POLICY_WIZARD_STEPS} currentStep={policyStep} onSelectStep={setPolicyStep} />

        {policyStep === 1 && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={policyNlText}
                onChange={(e) => setPolicyNlText(e.target.value)}
                placeholder="一句话描述规则，例如：在 /Users/adisonlau/codex-web 允许自动运行 npm test"
                className="min-w-[220px] flex-1 rounded-md border border-border-default bg-bg-base px-3 py-2 text-xs text-text-primary"
              />
              <button
                type="button"
                disabled={parsingNl}
                onClick={() => void handleParseNl()}
                className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-2 text-xs font-medium text-bg-base hover:opacity-90 disabled:opacity-50"
              >
                {parsingNl ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                AI 智能解析并下一步
              </button>
            </div>

            <div className="text-[11px] text-text-tertiary">或者直接点击常用安全场景预设：</div>
            <div className="grid gap-2 sm:grid-cols-2">
              {POLICY_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className="rounded-md border border-border-subtle bg-bg-base p-3 text-left transition-colors hover:border-accent/50 hover:bg-bg-elevated"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-text-primary">{preset.title}</span>
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[10px]",
                        preset.action === "deny" ? "bg-danger/15 text-danger" : "bg-accent-dim text-accent",
                      )}
                    >
                      {ACTION_LABELS[preset.action]}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-text-secondary">{preset.desc}</div>
                </button>
              ))}
            </div>
          </div>
        )}

        {policyStep === 2 && (
          <div className="space-y-3 rounded-md border border-border-subtle bg-bg-base/60 p-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="text-text-tertiary">规则名称</span>
                <input
                  type="text"
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder="给这条规则起个好记的名字"
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-text-tertiary">命中后怎么处理</span>
                <select
                  value={ruleAction}
                  onChange={(e) => setRuleAction(e.target.value as "allow" | "deny" | "ask")}
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
                >
                  <option value="deny">自动拦截（禁止执行）</option>
                  <option value="allow">自动放行（免弹窗确认）</option>
                  <option value="ask">每次弹窗让我确认</option>
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-text-tertiary">适用场景</span>
                <select
                  value={ruleScope}
                  onChange={(e) => setRuleScope(e.target.value as "all" | "headless" | "interactive")}
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
                >
                  <option value="all">全部场景（对话 + 后台）</option>
                  <option value="headless">仅后台自动任务</option>
                  <option value="interactive">仅手动对话</option>
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-text-tertiary">管控操作类型</span>
                <select
                  value={ruleMethod}
                  onChange={(e) => setRuleMethod(e.target.value)}
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
                >
                  <option value="item/commandExecution/requestApproval">执行终端命令</option>
                  <option value="item/fileChange/requestApproval">修改项目文件</option>
                  <option value="item/permissions/requestApproval">申请额外权限</option>
                  <option value="*">所有操作</option>
                </select>
              </label>
              <label className="space-y-1 text-xs sm:col-span-2">
                <span className="text-text-tertiary">限定项目目录（留空表示全局生效）</span>
                <input
                  type="text"
                  value={ruleCwdPrefix}
                  onChange={(e) => setRuleCwdPrefix(e.target.value)}
                  placeholder="/Users/adisonlau/codex-web"
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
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
                高级技术参数（命令正则与优先级，新手无需填写）
              </button>
              {showAdvanced && (
                <div className="mt-2 grid gap-2.5 sm:grid-cols-3">
                  <label className="space-y-1 text-xs sm:col-span-2">
                    <span className="text-text-tertiary">命令匹配正则</span>
                    <input
                      type="text"
                      value={ruleRegex}
                      onChange={(e) => setRuleRegex(e.target.value)}
                      placeholder="留空则匹配该类型全部命令"
                      className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-text-tertiary">优先级（越小越先匹配）</span>
                    <input
                      type="number"
                      value={rulePriority}
                      onChange={(e) => setRulePriority(e.target.value)}
                      className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
                    />
                  </label>
                </div>
              )}
            </div>

            <div className="flex justify-between pt-1">
              <button
                type="button"
                onClick={() => setPolicyStep(1)}
                className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
              >
                上一步
              </button>
              <button
                type="button"
                onClick={() => setPolicyStep(3)}
                className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-bg-base hover:opacity-90"
              >
                下一步：核对生效
              </button>
            </div>
          </div>
        )}

        {policyStep === 3 && (
          <form onSubmit={handleCreateRule} className="space-y-3 rounded-md border border-accent/40 bg-bg-base p-3.5 text-xs">
            <div className="font-medium text-text-primary">确认规则摘要（启用后立即生效）</div>
            <p className="leading-relaxed text-text-secondary">
              规则「<span className="font-medium text-text-primary">{ruleName || "未命名规则"}</span>」将在
              <span className="mx-1 text-accent">{SCOPE_LABELS[ruleScope]}</span>中生效：当系统尝试
              <span className="mx-1 text-text-primary">{METHOD_LABELS[ruleMethod] || ruleMethod}</span>
              {ruleCwdPrefix ? `（限定目录 ${ruleCwdPrefix}）` : "（全局目录）"}时，执行
              <span className="mx-1 font-medium text-text-primary">「{ACTION_LABELS[ruleAction]}」</span>。
            </p>
            <div className="flex justify-between pt-1">
              <button
                type="button"
                onClick={() => setPolicyStep(2)}
                className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
              >
                返回修改
              </button>
              <button
                type="submit"
                className="flex items-center gap-1.5 rounded-md bg-accent px-4 py-1.5 text-xs font-medium text-bg-base hover:opacity-90"
              >
                <Plus className="h-3.5 w-3.5" />
                确认并启用规则
              </button>
            </div>
          </form>
        )}
      </section>

      {/* 3. One-Click Scenario Dry-Run */}
      <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-medium text-text-primary">策略效果一键演练（不执行真实命令）</h2>
            <p className="mt-0.5 text-xs text-text-secondary">
              点击下方常见场景卡片，立即验证系统会拦截、放行还是询问你。
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCustomDryRun((v) => !v)}
            className="text-[11px] text-text-tertiary hover:text-text-primary"
          >
            {showCustomDryRun ? "收起自定义输入" : "自定义命令测试"}
          </button>
        </div>

        <div className="grid gap-2 sm:grid-cols-4">
          {DRY_RUN_SCENARIOS.map((sc) => (
            <button
              key={sc.id}
              type="button"
              onClick={() => void runScenarioDryRun(sc)}
              className="rounded-md border border-border-subtle bg-bg-base p-2.5 text-left transition-colors hover:border-accent/50 hover:bg-bg-elevated"
            >
              <div className="flex items-center gap-1.5 text-xs font-medium text-text-primary">
                <Play className="h-3 w-3 text-accent" />
                {sc.label}
              </div>
              <div className="mt-0.5 text-[11px] text-text-secondary">{sc.desc}</div>
            </button>
          ))}
        </div>

        {showCustomDryRun && (
          <form onSubmit={handleCustomDryRun} className="grid gap-2.5 sm:grid-cols-4 items-end pt-1">
            <label className="space-y-1 text-xs sm:col-span-2">
              <span className="text-text-tertiary">自定义命令</span>
              <input
                type="text"
                value={dryCommand}
                onChange={(e) => setDryCommand(e.target.value)}
                className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-text-tertiary">目录（可选）</span>
              <input
                type="text"
                value={dryCwd}
                onChange={(e) => setDryCwd(e.target.value)}
                placeholder="/Users/adisonlau/codex-web"
                className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
              />
            </label>
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer">
                <input type="checkbox" checked={dryHeadless} onChange={(e) => setDryHeadless(e.target.checked)} />
                后台任务
              </label>
              <button
                type="submit"
                className="flex items-center gap-1 rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-primary hover:bg-accent-dim hover:text-accent"
              >
                <Play className="h-3 w-3" />
                试跑
              </button>
            </div>
          </form>
        )}

        {dryResult && (
          <div className="rounded-md border border-border-default bg-bg-base p-3 text-xs space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-text-tertiary">演练结果：</span>
              <span
                className={cn(
                  "rounded px-2 py-0.5 font-medium",
                  dryResult.decision.action === "deny"
                    ? "bg-danger/15 text-danger"
                    : dryResult.decision.action === "allow"
                      ? "bg-accent-dim text-accent"
                      : "bg-bg-elevated text-text-secondary",
                )}
              >
                {ACTION_LABELS[dryResult.decision.action] || dryResult.decision.action}
              </span>
              <span className="font-mono text-[11px] text-text-tertiary">{dryResult.decision.ruleId}</span>
            </div>
            <div className="text-text-secondary">{dryResult.decision.reason}</div>
          </div>
        )}
      </section>

      {/* 4. Existing Policy Rules List */}
      <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
        <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
          已生效的安全规则 ({rules.length})
        </h2>
        {rules.length === 0 ? (
          <p className="text-xs text-text-tertiary">
            尚未添加自定义安全规则（内置高危命令自动拦截始终开启）。
          </p>
        ) : (
          <div className="divide-y divide-border-subtle rounded-md border border-border-subtle">
            {rules.map((rule) => (
              <div key={rule.ruleId} className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-text-primary">{rule.name}</span>
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[10px]",
                        rule.action === "deny"
                          ? "bg-danger/15 text-danger"
                          : rule.action === "allow"
                            ? "bg-accent-dim text-accent"
                            : "bg-bg-elevated text-text-secondary",
                      )}
                    >
                      {ACTION_LABELS[rule.action] || rule.action}
                    </span>
                    <span className="text-[10px] text-text-tertiary">
                      {SCOPE_LABELS[rule.scope] || rule.scope}
                    </span>
                  </div>
                  <div className="text-[11px] text-text-secondary break-all">
                    {METHOD_LABELS[rule.method] || rule.method}
                    {rule.cwdPrefix ? ` · 目录 ${rule.cwdPrefix}` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await upsertPolicyRule({ ...rule, enabled: !rule.enabled });
                      await onRefreshRules();
                    }}
                    className="rounded bg-bg-elevated px-2 py-1 text-[11px] text-text-secondary hover:text-text-primary"
                  >
                    {rule.enabled ? "已启用" : "已停用"}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await deletePolicyRule(rule.ruleId);
                      await onRefreshRules();
                      onNotice({ ok: true, message: "已删除规则。" });
                    }}
                    aria-label={`删除规则 ${rule.name}`}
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
  );
}
