import { useCallback, useEffect, useMemo, useState } from "react";
import { stripSessionRules } from "@/lib/session-rules";
import { useNavigate } from "react-router-dom";
import { MessageSquare, Trash2, Loader2, Plus, AlertTriangle, Search, X, Archive, ArchiveRestore } from "lucide-react";
import { useCodexActions, useCodexRuntime } from "@/contexts/CodexContext";
import { cn } from "@/lib/utils";
import { isActiveWriterDeleteError, isChildForkDeleteError } from "@/lib/thread-tree";
import type { Thread } from "@/lib/types";

// ── Helpers ───────────────────────────────────────────────────────────

function timeAgo(unixSeconds: number | null): string {
  if (!unixSeconds) return "";
  const d = new Date(unixSeconds * 1000);
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}小时前`;
  if (diff < 604800_000) return `${Math.floor(diff / 86400_000)}天前`;
  if (diff < 2592000_000) return `${Math.floor(diff / 604800_000)}周前`;
  if (diff < 31536000_000) return `${Math.floor(diff / 2592000_000)}个月前`;
  return d.toLocaleDateString("zh-CN", { year: "numeric", month: "short", day: "numeric" });
}

function dateGroupLabel(unixSeconds: number | null): string {
  if (!unixSeconds) return "更早";
  const d = new Date(unixSeconds * 1000);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today.getTime() - 86400_000);
  const weekAgo = new Date(today.getTime() - 7 * 86400_000);

  if (d >= today) return "今天";
  if (d >= yesterday) return "昨天";
  if (d >= weekAgo) return "本周";
  return "更早";
}

/** Display preview: hides the bot first-turn session rules (persona) block. */
function getPreview(thread: Thread): string {
  return stripSessionRules(rawGetPreview(thread));
}

function rawGetPreview(thread: Thread): string {
  if (thread.preview) return thread.preview;
  if (thread.turns?.length) {
    for (const turn of thread.turns) {
      for (const item of turn.items) {
        if (item.type === "userMessage") {
          const text = item.content
            .filter((c) => c.type === "text")
            .map((c) => (c as { text: string }).text)
            .join("\n");
          if (text) return text;
        }
      }
    }
  }
  return "";
}

function getDisplayName(thread: Thread): string {
  if (thread.name) return thread.name;
  const preview = getPreview(thread);
  if (preview) {
    const title = preview.split("\n")[0].trim();
    return title.length > 60 ? title.slice(0, 60) + "..." : title;
  }
  return "未命名会话";
}

// ── Confirm dialog ────────────────────────────────────────────────────

function ConfirmDialog({
  open,
  onConfirm,
  onCancel,
  onArchive,
  title,
  message,
  errorMessage,
  loading,
}: {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onArchive?: () => void;
  title: string;
  message: string;
  errorMessage?: string | null;
  loading?: boolean;
}) {
  if (!open) return null;
  const showArchiveFallback = Boolean(
    onArchive &&
      errorMessage &&
      (isChildForkDeleteError(errorMessage) || isActiveWriterDeleteError(errorMessage)),
  );
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-bg-overlay" onClick={onCancel} />
      <div className="relative z-10 mx-4 w-full max-w-sm rounded-lg border border-border-default bg-bg-surface p-5 shadow-xl slide-up">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-danger/20">
            <AlertTriangle className="h-4 w-4 text-danger" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-medium text-text-primary">{title}</h3>
            <p className="mt-1 text-xs text-text-secondary">{message}</p>
          </div>
        </div>
        {errorMessage && (
          <div
            role="alert"
            className="mt-3 space-y-1 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
          >
            <div className="font-medium">删除失败</div>
            <div className="break-words font-mono text-[11px] opacity-90">{errorMessage}</div>
            {isChildForkDeleteError(errorMessage) && (
              <div className="text-[11px] text-warning">
                提示：该会话存在子 Fork 分支，请先删除子分支或改用「归档」。
              </div>
            )}
            {isActiveWriterDeleteError(errorMessage) && (
              <div className="text-[11px] text-warning">
                提示：该会话正被其他终端/桌面端或标签页占用写入，请先关闭占用窗口，或点击「归档」隐藏。
              </div>
            )}
          </div>
        )}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button
            onClick={onCancel}
            className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
          >
            取消
          </button>
          {showArchiveFallback && onArchive && (
            <button
              onClick={onArchive}
              disabled={loading}
              className="flex items-center gap-1.5 rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-primary hover:bg-accent/15 hover:text-accent disabled:opacity-50"
            >
              <Archive className="h-3 w-3" />
              归档
            </button>
          )}
          <button
            onClick={onConfirm}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-md bg-danger/20 px-3 py-1.5 text-xs text-danger hover:bg-danger/30 disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
            {loading ? "删除中..." : "删除"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Thread card ───────────────────────────────────────────────────────

function ThreadCard({
  thread,
  archived,
  onResume,
  onArchiveToggle,
  onDelete,
}: {
  thread: Thread;
  archived: boolean;
  onResume: (id: string) => void;
  onArchiveToggle: (e: React.MouseEvent, thread: Thread) => void;
  onDelete: (e: React.MouseEvent, thread: Thread) => void;
}) {
  const preview = getPreview(thread);
  const displayName = getDisplayName(thread);
  const turnCount = thread.turns?.length ?? 0;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onResume(thread.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onResume(thread.id);
        }
      }}
      className={cn(
        "group flex w-full cursor-pointer items-start gap-3 rounded-lg border border-border-subtle bg-bg-surface p-3 text-left transition-colors hover:border-border-default hover:bg-bg-elevated",
      )}
    >
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-bg-elevated">
        <MessageSquare className="h-4 w-4 text-text-tertiary" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-text-primary">
          {displayName}
        </p>
        <div className="mt-0.5 flex items-center gap-3 text-xs text-text-tertiary">
          <span>{timeAgo(thread.updatedAt)}</span>
          <span className="font-mono">{thread.modelProvider}</span>
          {thread.model && <span className="font-mono">{thread.model}</span>}
          {turnCount > 0 && <span>{turnCount} 轮对话</span>}
        </div>
        {preview && (
          <p className="mt-1 truncate text-xs text-text-secondary">
            {preview}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
        <button
          type="button"
          onClick={(e) => onArchiveToggle(e, thread)}
          className="rounded p-1.5 text-text-tertiary hover:text-text-primary"
          title={archived ? "取消归档会话" : "归档会话"}
        >
          {archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={(e) => onDelete(e, thread)}
          className="rounded p-1.5 text-text-tertiary hover:text-danger"
          title="删除会话"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────

export default function SessionsPage() {
  const { client, refreshRecentThreads } = useCodexActions();
  const { initialized } = useCodexRuntime();
  const navigate = useNavigate();
  const [threads, setThreads] = useState<Thread[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Thread | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const loadThreads = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await client.listThreads(50, null, { archived: showArchived });
      const sorted = [...resp.data].sort((a, b) => b.updatedAt - a.updatedAt);
      setThreads(sorted);
      setNextCursor(resp.nextCursor);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [client, showArchived]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const resp = await client.listThreads(50, nextCursor, { archived: showArchived });
      const sorted = [...resp.data].sort((a, b) => b.updatedAt - a.updatedAt);
      setThreads((prev) => [...prev, ...sorted]);
      setNextCursor(resp.nextCursor);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoadingMore(false);
    }
  }, [client, nextCursor, loadingMore, showArchived]);

  useEffect(() => {
    if (!initialized) return;
    loadThreads();
  }, [initialized, loadThreads]);

  const handleNew = () => navigate("/chat", { state: { newChat: Date.now() } });
  const handleResume = (threadId: string) => navigate(`/chat?thread=${threadId}`);
  const handleDeleteClick = (e: React.MouseEvent, thread: Thread) => {
    e.stopPropagation();
    setDeleteError(null);
    setDeleteTarget(thread);
  };

  const handleArchiveToggle = async (e: React.MouseEvent, thread: Thread) => {
    e.stopPropagation();
    try {
      if (showArchived) {
        await client.unarchiveThread(thread.id);
      } else {
        await client.archiveThread(thread.id);
      }
      setThreads((prev) => prev.filter((item) => item.id !== thread.id));
      refreshRecentThreads();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await client.deleteThread(deleteTarget.id);
      setThreads((prev) => prev.filter((t) => t.id !== deleteTarget.id));
      refreshRecentThreads();
      setDeleteTarget(null);
      setDeleteError(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  const handleArchiveFromDeleteDialog = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await client.archiveThread(deleteTarget.id);
      setThreads((prev) => prev.filter((item) => item.id !== deleteTarget.id));
      refreshRecentThreads();
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  // Filter threads by search query
  const filteredThreads = useMemo(() => {
    if (!searchQuery.trim()) return threads;
    const q = searchQuery.toLowerCase();
    return threads.filter((t) => {
      const name = getDisplayName(t).toLowerCase();
      const preview = getPreview(t).toLowerCase();
      return name.includes(q) || preview.includes(q);
    });
  }, [threads, searchQuery]);

  // Group threads by date
  const grouped = useMemo(() => {
    const groups: Record<string, Thread[]> = {};
    for (const thread of filteredThreads) {
      const label = dateGroupLabel(thread.updatedAt);
      if (!groups[label]) groups[label] = [];
      groups[label].push(thread);
    }
    return groups;
  }, [filteredThreads]);

  const groupOrder = ["今天", "昨天", "本周", "更早"];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header */}
      <div className="flex h-12 items-center justify-between border-b border-border-subtle px-4 pl-12 lg:pl-4">
        <div className="flex items-center gap-3">
          <h1 className="text-sm font-medium text-text-primary">会话列表</h1>
          <div className="flex rounded-md border border-border-subtle bg-bg-surface p-0.5 text-xs">
            <button
              onClick={() => setShowArchived(false)}
              className={cn(
                "rounded px-2 py-0.5 transition-colors",
                !showArchived ? "bg-accent/20 text-accent" : "text-text-tertiary hover:text-text-primary",
              )}
            >
              活跃
            </button>
            <button
              onClick={() => setShowArchived(true)}
              className={cn(
                "rounded px-2 py-0.5 transition-colors",
                showArchived ? "bg-accent/20 text-accent" : "text-text-tertiary hover:text-text-primary",
              )}
            >
              已归档
            </button>
          </div>
        </div>
        <button
          onClick={handleNew}
          className="flex items-center gap-1.5 rounded-md bg-accent/20 px-3 py-1.5 text-xs text-accent hover:bg-accent/30"
        >
          <Plus className="h-3 w-3" /> 新建对话
        </button>
      </div>

      {/* Search bar */}
      <div className="border-b border-border-subtle px-4 py-2">
        <div className="relative mx-auto max-w-3xl">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索会话..."
            className="w-full rounded-md border border-border-subtle bg-bg-surface py-1.5 pl-9 pr-8 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent/50 focus:outline-none"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-text-tertiary hover:text-text-primary"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-3xl">
          {loading && (
            <div className="flex items-center justify-center py-20">
              <Loader2 className="h-5 w-5 animate-spin text-accent" />
            </div>
          )}

          {error && (
            <div className="mb-4 flex items-center justify-between rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
              <span>{error}</span>
              <button
                onClick={loadThreads}
                className="ml-3 shrink-0 rounded-md bg-bg-surface px-2.5 py-1 text-xs text-danger hover:bg-danger/20 transition-colors"
              >
                重试
              </button>
            </div>
          )}

          {!loading && threads.length === 0 && (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <MessageSquare className="mb-3 h-8 w-8 text-text-tertiary" />
              <p className="text-sm text-text-secondary">
                {showArchived ? "暂无已归档会话" : "暂无会话"}
              </p>
              <button
                onClick={handleNew}
                className="mt-3 rounded-md bg-accent/20 px-3 py-1.5 text-xs text-accent hover:bg-accent/30"
              >
                开启第一段对话
              </button>
            </div>
          )}

          {!loading && threads.length > 0 && filteredThreads.length === 0 && (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <Search className="mb-3 h-8 w-8 text-text-tertiary" />
              <p className="text-sm text-text-secondary">未找到匹配“{searchQuery}”的会话</p>
              <button
                onClick={() => setSearchQuery("")}
                className="mt-3 rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
              >
                清除搜索
              </button>
            </div>
          )}

          {/* Grouped session list */}
          {!loading && filteredThreads.length > 0 && (
            <div className="space-y-6">
              {groupOrder.map((label) => {
                const groupThreads = grouped[label];
                if (!groupThreads || groupThreads.length === 0) return null;
                return (
                  <div key={label}>
                    <h2 className="mb-2 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                      {label}
                    </h2>
                    <div className="space-y-1.5">
                      {groupThreads.map((thread) => (
                        <ThreadCard
                          key={thread.id}
                          thread={thread}
                          archived={showArchived}
                          onResume={handleResume}
                          onArchiveToggle={handleArchiveToggle}
                          onDelete={handleDeleteClick}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Load more */}
          {!loading && nextCursor && !searchQuery.trim() && (
            <div className="mt-2 flex justify-center">
              <button
                onClick={loadMore}
                disabled={loadingMore}
                className="flex items-center gap-1.5 rounded-md border border-border-subtle bg-bg-surface px-4 py-2 text-xs text-text-secondary hover:text-text-primary hover:border-border-default disabled:opacity-50 transition-colors"
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" />
                    加载中...
                  </>
                ) : (
                  "加载更多"
                )}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onConfirm={handleDeleteConfirm}
        onCancel={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onArchive={!showArchived ? handleArchiveFromDeleteDialog : undefined}
        title="删除会话？"
        message={`此操作将永久删除「${deleteTarget ? getDisplayName(deleteTarget) : "该会话"}」及其全部消息。`}
        errorMessage={deleteError}
        loading={deleting}
      />
    </div>
  );
}
