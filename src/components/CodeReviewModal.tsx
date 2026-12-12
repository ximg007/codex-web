import { useState } from "react";
import { GitPullRequest, GitBranch, GitCommit, Sparkles, X, Loader2 } from "lucide-react";
import type { ReviewTarget } from "@/lib/protocol/generated/v2/ReviewTarget";
import { cn } from "@/lib/utils";

export type ReviewMode = "inline" | "detached";

type TargetPreset = "uncommittedChanges" | "baseBranch" | "commit" | "custom";

const PRESET_CARDS: Array<{
  id: TargetPreset;
  title: string;
  desc: string;
  icon: typeof GitPullRequest;
}> = [
  {
    id: "uncommittedChanges",
    title: "当前未提交改动",
    desc: "审查本地工作区尚未 commit 的全部修改（推荐）",
    icon: GitPullRequest,
  },
  {
    id: "baseBranch",
    title: "对比基准分支",
    desc: "与 main / develop 等主干分支对比全部改动",
    icon: GitBranch,
  },
  {
    id: "commit",
    title: "指定 Commit 提交",
    desc: "针对某一次历史提交做定向代码体检",
    icon: GitCommit,
  },
  {
    id: "custom",
    title: "自定义评审指令",
    desc: "用中文指定审查重点（如安全、并发、性能）",
    icon: Sparkles,
  },
];

export function CodeReviewModal({
  open,
  busy,
  onClose,
  onStartReview,
}: {
  open: boolean;
  busy: boolean;
  onClose: () => void;
  onStartReview: (target: ReviewTarget, mode: ReviewMode) => void | Promise<void>;
}) {
  const [preset, setPreset] = useState<TargetPreset>("uncommittedChanges");
  const [branch, setBranch] = useState("main");
  const [commitSha, setCommitSha] = useState("");
  const [commitTitle, setCommitTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [detached, setDetached] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    let target: ReviewTarget;
    if (preset === "uncommittedChanges") {
      target = { type: "uncommittedChanges" };
    } else if (preset === "baseBranch") {
      if (!branch.trim()) {
        setError("请填写需要对比的基准分支名，例如 main。");
        return;
      }
      target = { type: "baseBranch", branch: branch.trim() };
    } else if (preset === "commit") {
      if (!commitSha.trim()) {
        setError("请填写需要评审的 Commit 哈希值。");
        return;
      }
      target = {
        type: "commit",
        sha: commitSha.trim(),
        title: commitTitle.trim() || null,
      };
    } else {
      if (!instructions.trim()) {
        setError("请用一句话说明你想重点评审的范围或方向。");
        return;
      }
      target = { type: "custom", instructions: instructions.trim() };
    }
    void onStartReview(target, detached ? "detached" : "inline");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-bg-overlay p-4"
      role="dialog"
      aria-modal="true"
      aria-label="发起原生代码评审"
    >
      <div className="w-full max-w-lg rounded-xl border border-border-default bg-bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <div className="flex items-center gap-2">
            <GitPullRequest className="h-4 w-4 text-accent" />
            <h2 className="text-sm font-medium text-text-primary">发起原生代码评审</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭代码评审弹窗"
            className="rounded p-1 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {PRESET_CARDS.map((card) => {
              const Icon = card.icon;
              const active = preset === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => {
                    setPreset(card.id);
                    setError(null);
                  }}
                  className={cn(
                    "rounded-lg border p-3 text-left transition-colors",
                    active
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

          {preset === "baseBranch" && (
            <label className="block space-y-1 text-xs">
              <span className="text-text-tertiary">基准分支名</span>
              <input
                type="text"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="例如：main"
                className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
              />
            </label>
          )}

          {preset === "commit" && (
            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="block space-y-1 text-xs">
                <span className="text-text-tertiary">Commit SHA</span>
                <input
                  type="text"
                  value={commitSha}
                  onChange={(e) => setCommitSha(e.target.value)}
                  placeholder="例如：777d9a6"
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary"
                />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="text-text-tertiary">备注标题（可选）</span>
                <input
                  type="text"
                  value={commitTitle}
                  onChange={(e) => setCommitTitle(e.target.value)}
                  placeholder="如：安全修复提交"
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
                />
              </label>
            </div>
          )}

          {preset === "custom" && (
            <label className="block space-y-1 text-xs">
              <span className="text-text-tertiary">评审重点与要求</span>
              <textarea
                rows={3}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="例如：重点审查 server/ 目录下的路径校验、越权风险和竞态问题，按 P0/P1/P2 分级列出"
                className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary"
              />
            </label>
          )}

          <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={detached}
              onChange={(e) => setDetached(e.target.checked)}
              className="rounded border-border-default"
            />
            在独立评审会话中运行（不打断当前对话）
          </label>

          {error && (
            <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busy}
              className="flex items-center gap-1.5 rounded-md bg-accent px-4 py-1.5 text-xs font-medium text-bg-base hover:opacity-90 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitPullRequest className="h-3.5 w-3.5" />}
              开始代码评审
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
