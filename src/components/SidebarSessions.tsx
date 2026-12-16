import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { stripSessionRules } from "@/lib/session-rules";
import { useNavigate, useLocation } from "react-router-dom";
import {
  Plus,
  Search,
  MessageSquare,
  Pencil,
  GitFork,
  Copy,
  Archive,
  Trash2,
  AlertTriangle,
  Loader2,
  FolderPlus,
  Folder,
  Pin,
  ChevronRight,
  X,
} from "lucide-react";
import {
  useCodexActions,
  useCodexActiveThread,
  useCodexThreads,
} from "@/contexts/CodexContext";
import { cn } from "@/lib/utils";
import { BotThreadBadge } from "@/components/BotThreadBadge";
import { useBotThreadLabels } from "@/components/useBotIndex";
import {
  buildThreadForkTrees,
  getDescendantIdsPostOrder,
  isActiveWriterDeleteError,
  isChildForkDeleteError,
  type ThreadForkTreeNode,
} from "@/lib/thread-tree";
import type { Thread, ThreadSection } from "@/lib/types";
import {
  ContextMenu,
  type ContextMenuItem,
  type ContextMenuState,
} from "@/components/ContextMenu";

function timeAgoShort(unixSeconds: number | null): string {
  if (!unixSeconds) return "";
  const d = new Date(unixSeconds * 1000);
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}分`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}时`;
  if (diff < 604800_000) return `${Math.floor(diff / 86400_000)}天`;
  return d.toLocaleDateString("zh-CN", { month: "short", day: "numeric" });
}

/** Display preview: hides the bot first-turn session rules (persona) block. */
function getThreadPreview(thread: Thread): string {
  return stripSessionRules(rawGetThreadPreview(thread));
}

function rawGetThreadPreview(thread: Thread): string {
  if (thread.preview) return thread.preview;
  if (thread.turns?.length) {
    for (const turn of thread.turns) {
      for (const item of turn.items) {
        if (item.type === "userMessage") {
          const text = item.content
            .filter((c) => c.type === "text")
            .map((c) => (c as { text: string }).text)
            .join(" ");
          if (text) return text;
        }
      }
    }
  }
  return "";
}

function getThreadTitle(thread: Thread): string {
  if (thread.name) return thread.name;
  const preview = getThreadPreview(thread);
  if (preview) {
    const title = preview.split("\n")[0].trim();
    return title.length > 40 ? title.slice(0, 40) + "..." : title;
  }
  return "新对话";
}

export function SidebarSessions({ collapsed }: { collapsed: boolean }) {
  const {
    client,
    markThreadRead,
    upsertRecentThread,
    touchRecentThread,
    refreshRecentThreads,
    createThreadSection,
    deleteThreadSection,
    moveThreadToSection,
  } = useCodexActions();
  const {
    recentThreads,
    threadSections = [],
    unreadThreadIds,
    threadsLoading,
  } = useCodexThreads();
  const { activeThreadId } = useCodexActiveThread();
  const botLabels = useBotThreadLabels();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Thread | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [creatingSection, setCreatingSection] = useState(false);
  const [newSectionName, setNewSectionName] = useState("");
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [expandedForkRoots, setExpandedForkRoots] = useState<Record<string, boolean>>({});
  const renameInputRef = useRef<HTMLInputElement>(null);
  const newSectionInputRef = useRef<HTMLInputElement>(null);

  const urlThreadId = new URLSearchParams(search).get("thread");
  const currentThreadId = urlThreadId || activeThreadId;
  const threads = recentThreads;
  const loading = threadsLoading;

  const deleteDescendantIds = useMemo(
    () => (deleteTarget ? getDescendantIdsPostOrder(deleteTarget.id, threads) : []),
    [deleteTarget, threads],
  );

  const closeDeleteDialog = useCallback(() => {
    if (deleting) return;
    setDeleteTarget(null);
    setDeleteError(null);
  }, [deleting]);

  useEffect(() => {
    if (renamingId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingId]);

  useEffect(() => {
    if (creatingSection && newSectionInputRef.current) {
      newSectionInputRef.current.focus();
    }
  }, [creatingSection]);

  const handleNewChat = () => navigate("/chat", { state: { newChat: Date.now() } });
  const handleResume = useCallback(
    (threadId: string) => {
      markThreadRead?.(threadId);
      navigate(`/chat?thread=${threadId}`);
    },
    [markThreadRead, navigate],
  );

  const handleCreateSection = useCallback(async () => {
    const trimmed = newSectionName.trim();
    setCreatingSection(false);
    setNewSectionName("");
    if (!trimmed) return;
    try {
      await createThreadSection(trimmed);
    } catch {
      // Ignore section creation errors
    }
  }, [newSectionName, createThreadSection]);

  const grouped = useMemo(() => {
    const bySection = new Map<string, ThreadForkTreeNode[]>();
    const unsectioned: ThreadForkTreeNode[] = [];
    const knownSections = new Map<string, ThreadSection>();
    for (const sec of threadSections) {
      knownSections.set(sec.id, sec);
    }
    const allTrees = buildThreadForkTrees(threads).slice(0, 15);
    for (const tree of allTrees) {
      const sec = tree.root.section;
      if (sec?.id) {
        if (!knownSections.has(sec.id)) {
          knownSections.set(sec.id, sec);
        }
        const bucket = bySection.get(sec.id) ?? [];
        bucket.push(tree);
        bySection.set(sec.id, bucket);
      } else {
        unsectioned.push(tree);
      }
    }
    const sectionList = Array.from(knownSections.values()).filter((sec) => {
      const count = bySection.get(sec.id)?.length ?? 0;
      return count > 0 || sec.name.toLowerCase() !== "pinned";
    });
    return { sectionList, bySection, unsectioned };
  }, [threads, threadSections]);

  const commitRename = useCallback(
    async (thread: Thread) => {
      const trimmed = renameDraft.trim();
      setRenamingId(null);
      if (!trimmed || trimmed === (thread.name || "")) return;
      try {
        await client.setThreadName(thread.id, trimmed);
        touchRecentThread(thread.id, { name: trimmed });
      } catch {
        // Ignore rename failure
      }
    },
    [client, renameDraft, touchRecentThread],
  );

  const handleForkThread = useCallback(
    async (thread: Thread) => {
      const baseTitle = getThreadTitle(thread).replace(/\s*\((?:Fork|分支)\)$/i, "");
      const forkTitle = `${baseTitle} (分支)`;
      try {
        const resp = await client.forkThread(thread.id, null);
        let forked = resp.thread;
        try {
          await client.setThreadName(forked.id, forkTitle);
          forked = { ...forked, name: forkTitle };
        } catch {
          // Keep default server title if rename fails
        }
        upsertRecentThread(forked);
        navigate(`/chat?thread=${forked.id}`, { state: { forkedFrom: thread.id } });
      } catch {
        // Ignore fork error in sidebar menu
      }
    },
    [client, navigate, upsertRecentThread],
  );

  const handleArchiveThread = useCallback(
    async (thread: Thread) => {
      try {
        await client.archiveThread(thread.id);
        await refreshRecentThreads();
        if (currentThreadId === thread.id) {
          navigate("/chat", { state: { newChat: Date.now() } });
        }
      } catch {
        // Ignore archive failure
      }
    },
    [client, currentThreadId, navigate, refreshRecentThreads],
  );

  const handleConfirmDelete = useCallback(
    async (cascadeChildren = false) => {
      if (!deleteTarget || deleting) return;
      const targetId = deleteTarget.id;
      const idsToDelete = cascadeChildren
        ? [...deleteDescendantIds, targetId]
        : [targetId];
      setDeleting(true);
      setDeleteError(null);
      try {
        for (const id of idsToDelete) {
          await client.deleteThread(id);
        }
        await refreshRecentThreads();
        if (currentThreadId && idsToDelete.includes(currentThreadId)) {
          navigate("/chat", { state: { newChat: Date.now() } });
        }
        setDeleteTarget(null);
        setDeleteError(null);
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        setDeleteError(raw || "删除对话失败。");
        await refreshRecentThreads();
      } finally {
        setDeleting(false);
      }
    },
    [
      client,
      currentThreadId,
      deleteDescendantIds,
      deleteTarget,
      deleting,
      navigate,
      refreshRecentThreads,
    ],
  );

  const handleArchiveFromDeleteDialog = useCallback(async () => {
    if (!deleteTarget || deleting) return;
    const target = deleteTarget;
    setDeleting(true);
    setDeleteError(null);
    try {
      await handleArchiveThread(target);
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, deleting, handleArchiveThread]);

  const openSessionContextMenu = useCallback(
    (e: MouseEvent<HTMLButtonElement>, thread: Thread) => {
      if (e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();

      const sectionItems: ContextMenuItem[] = [];
      for (const sec of threadSections) {
        if (thread.section?.id === sec.id) continue;
        const isPinned = sec.name.toLowerCase() === "pinned";
        sectionItems.push({
          id: `move-sec-${sec.id}`,
          label: isPinned ? "置顶对话" : `移动到「${sec.name}」`,
          icon: isPinned ? <Pin className="h-3.5 w-3.5" /> : <Folder className="h-3.5 w-3.5" />,
          dividerBefore: sectionItems.length === 0,
          onSelect: () => {
            void moveThreadToSection(thread.id, sec.id);
          },
        });
      }
      if (thread.section) {
        const currentSecLabel =
          thread.section.name.toLowerCase() === "pinned" ? "置顶" : thread.section.name;
        sectionItems.push({
          id: "remove-from-sec",
          label: `移出「${currentSecLabel}」`,
          icon: <X className="h-3.5 w-3.5" />,
          dividerBefore: sectionItems.length === 0,
          onSelect: () => {
            void moveThreadToSection(thread.id, null);
          },
        });
      }

      const items: ContextMenuItem[] = [
        {
          id: "open",
          label: "打开对话",
          icon: <MessageSquare className="h-3.5 w-3.5" />,
          onSelect: () => handleResume(thread.id),
        },
        {
          id: "rename",
          label: "重命名",
          icon: <Pencil className="h-3.5 w-3.5" />,
          onSelect: () => {
            setRenameDraft(thread.name || getThreadTitle(thread));
            setRenamingId(thread.id);
          },
        },
        {
          id: "fork",
          label: "创建分支",
          icon: <GitFork className="h-3.5 w-3.5" />,
          onSelect: () => {
            void handleForkThread(thread);
          },
        },
        ...sectionItems,
        {
          id: "copy-id",
          label: "复制会话 ID",
          icon: <Copy className="h-3.5 w-3.5" />,
          dividerBefore: true,
          onSelect: () => {
            navigator.clipboard?.writeText(thread.id).catch(() => {});
          },
        },
        {
          id: "archive",
          label: "归档",
          icon: <Archive className="h-3.5 w-3.5" />,
          dividerBefore: true,
          onSelect: () => {
            void handleArchiveThread(thread);
          },
        },
        {
          id: "delete",
          label: "删除...",
          icon: <Trash2 className="h-3.5 w-3.5" />,
          danger: true,
          onSelect: () => {
            setDeleteError(null);
            setDeleteTarget(thread);
          },
        },
      ];

      setContextMenu({ x: e.clientX, y: e.clientY, items });
    },
    [handleArchiveThread, handleForkThread, handleResume, moveThreadToSection, threadSections],
  );

  // Active route check (non-chat pages highlight nothing in sessions list)
  const isOnChat = pathname === "/" || pathname === "/chat";
  const isOnSessions = pathname === "/sessions" || pathname.startsWith("/sessions/");

  if (collapsed) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-between">
        <button
          type="button"
          onClick={handleNewChat}
          className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/20 text-accent hover:bg-accent/30 transition-colors"
          title="新建对话"
          aria-label="新建对话"
        >
          <Plus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => navigate("/sessions")}
          aria-current={isOnSessions ? "page" : undefined}
          className={cn(
            "flex h-8 w-8 items-center justify-center rounded-md transition-colors",
            isOnSessions
              ? "bg-accent-dim text-accent"
              : "text-text-tertiary hover:bg-bg-elevated hover:text-text-primary",
          )}
          title="查看全部会话"
          aria-label="查看全部会话"
        >
          <Search className="h-4 w-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* New chat button */}
      <div className="flex items-center gap-1.5 px-3 pb-2">
        <button
          onClick={handleNewChat}
          className="flex flex-1 items-center gap-2 rounded-md bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30 transition-colors"
        >
          <Plus className="h-3 w-3" />
          新建对话
        </button>
        <button
          type="button"
          onClick={() => setCreatingSection((prev) => !prev)}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-bg-elevated/60 text-text-tertiary hover:text-text-primary transition-colors"
          title="新建分组"
          aria-label="新建分组"
        >
          <FolderPlus className="h-3.5 w-3.5" />
        </button>
      </div>

      {creatingSection && (
        <div className="px-3 pb-2">
          <input
            ref={newSectionInputRef}
            type="text"
            aria-label="新分组名称"
            value={newSectionName}
            onChange={(e) => setNewSectionName(e.target.value)}
            onBlur={() => {
              void handleCreateSection();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleCreateSection();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setCreatingSection(false);
                setNewSectionName("");
              }
            }}
            placeholder="输入分组名称..."
            className="w-full rounded border border-accent/60 bg-bg-base px-2 py-1 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none"
          />
        </div>
      )}

      {/* Sessions list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 space-y-2">
        {loading && threads.length === 0 && (
          <div className="px-2 py-3 text-center text-[10px] text-text-tertiary">
            加载中...
          </div>
        )}

        {!loading && threads.length === 0 && (
          <div className="px-2 py-3 text-center text-[10px] text-text-tertiary">
            暂无对话
          </div>
        )}

        {(() => {
          const renderThreadRow = (
            thread: Thread,
            options?: {
              isChild?: boolean;
              depth?: number;
              forkCount?: number;
              forksExpanded?: boolean;
              onToggleForks?: () => void;
            },
          ) => {
            const title = getThreadTitle(thread);
            const isActive = isOnChat && currentThreadId === thread.id;
            const isRunning = thread.status?.type === "active";
            const isUnread = Boolean(!isActive && unreadThreadIds?.has(thread.id));
            const isRenaming = renamingId === thread.id;
            const isChild = Boolean(options?.isChild);
            const forkCount = options?.forkCount ?? 0;
            if (isRenaming) {
              return (
                <div key={thread.id} className="px-1 py-0.5">
                  <input
                    ref={renameInputRef}
                    type="text"
                    aria-label="重命名对话"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={() => {
                      void commitRename(thread);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void commitRename(thread);
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setRenamingId(null);
                      }
                    }}
                    className="w-full rounded border border-accent/60 bg-bg-base px-2 py-1 text-xs text-text-primary focus:outline-none"
                  />
                </div>
              );
            }
            return (
              <div
                key={thread.id}
                className={cn(
                  "flex items-center gap-0.5",
                  isChild && (options?.depth ?? 1) > 1 && "pl-2",
                )}
              >
                <button
                  onClick={() => handleResume(thread.id)}
                  onContextMenu={(e) => openSessionContextMenu(e, thread)}
                  className={cn(
                    "flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                    isActive
                      ? "bg-accent-dim text-accent"
                      : isUnread
                        ? "font-medium text-text-primary hover:bg-bg-elevated"
                        : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
                  )}
                  title={`${title} (${thread.id.slice(0, 8)} · 右键更多操作)`}
                >
                  {isRunning && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent pulse-dot" />}
                  {!isRunning && isUnread && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-info"
                      aria-label="有未读消息"
                      title="有未读消息"
                    />
                  )}
                  {isChild && <GitFork className="h-3 w-3 shrink-0 text-text-tertiary/80" />}
                  <span className="min-w-0 flex-1 truncate">{title}</span>
                  <BotThreadBadge label={botLabels.get(thread.id)} className="max-w-[5.5rem]" />
                  <span className="shrink-0 text-[9px] text-text-tertiary">
                    {timeAgoShort(thread.updatedAt)}
                  </span>
                </button>
                {forkCount > 0 && options?.onToggleForks && (
                  <button
                    type="button"
                    onClick={options.onToggleForks}
                    aria-expanded={Boolean(options.forksExpanded)}
                    aria-label={`${options.forksExpanded ? "收起" : "展开"} ${forkCount} 个子分支`}
                    title={`${options.forksExpanded ? "隐藏" : "显示"} ${forkCount} 个子分支`}
                    className={cn(
                      "flex shrink-0 items-center gap-0.5 rounded px-1 py-1 text-[10px] font-mono transition-colors",
                      options.forksExpanded
                        ? "bg-accent/15 text-accent"
                        : "text-text-tertiary hover:bg-bg-elevated hover:text-text-primary",
                    )}
                  >
                    <ChevronRight
                      className={cn(
                        "h-2.5 w-2.5 transition-transform",
                        options.forksExpanded && "rotate-90",
                      )}
                    />
                    <GitFork className="h-2.5 w-2.5" />
                    <span>{forkCount}</span>
                  </button>
                )}
              </div>
            );
          };

          const renderThreadTree = (tree: ThreadForkTreeNode) => {
            const hasActiveChild = tree.forks.some((entry) => entry.thread.id === currentThreadId);
            const explicit = expandedForkRoots[tree.root.id];
            const isExpanded = explicit !== undefined ? explicit : hasActiveChild;

            return (
              <div key={tree.root.id} className="space-y-0.5">
                {renderThreadRow(tree.root, {
                  forkCount: tree.forks.length,
                  forksExpanded: isExpanded,
                  onToggleForks: () =>
                    setExpandedForkRoots((prev) => ({
                      ...prev,
                      [tree.root.id]: !isExpanded,
                    })),
                })}
                {tree.forks.length > 0 && isExpanded && (
                  <div
                    className="ml-2.5 space-y-0.5 border-l border-border-subtle/80 pl-1.5"
                    aria-label={`${getThreadTitle(tree.root)} 的子分支`}
                  >
                    {tree.forks.map((entry) =>
                      renderThreadRow(entry.thread, {
                        isChild: true,
                        depth: entry.depth,
                      }),
                    )}
                  </div>
                )}
              </div>
            );
          };

          return (
            <>
              {grouped.sectionList.map((sec) => {
                const secThreads = grouped.bySection.get(sec.id) ?? [];
                const isCollapsed = Boolean(collapsedSections[sec.id]);
                const isPinned = sec.name.toLowerCase() === "pinned";
                return (
                  <div key={sec.id} className="space-y-0.5">
                    <div className="group flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedSections((prev) => ({ ...prev, [sec.id]: !prev[sec.id] }))
                        }
                        className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-text-secondary"
                      >
                        <ChevronRight
                          className={cn(
                            "h-2.5 w-2.5 shrink-0 transition-transform",
                            !isCollapsed && "rotate-90",
                          )}
                        />
                        {isPinned ? (
                          <Pin className="h-2.5 w-2.5 shrink-0 text-accent" />
                        ) : (
                          <Folder className="h-2.5 w-2.5 shrink-0 text-info" />
                        )}
                        <span className="truncate">{isPinned ? "置顶" : sec.name}</span>
                        <span className="font-mono text-[9px]">({secThreads.length})</span>
                      </button>
                      {!isPinned && (
                        <button
                          type="button"
                          onClick={() => {
                            void deleteThreadSection(sec.id);
                          }}
                          className="rounded p-0.5 opacity-0 group-hover:opacity-100 hover:text-danger transition-opacity"
                          title={`删除分组「${sec.name}」`}
                          aria-label={`删除分组 ${sec.name}`}
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                    {!isCollapsed && (
                      <div className="space-y-0.5">
                        {secThreads.length > 0 ? (
                          secThreads.map(renderThreadTree)
                        ) : (
                          <div className="px-3 py-1 text-[10px] text-text-tertiary/70">
                            右键点击对话可移动到此
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {grouped.unsectioned.length > 0 && (
                <div className="space-y-0.5">
                  {grouped.sectionList.length > 0 && (
                    <div className="px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                      最近
                    </div>
                  )}
                  {grouped.unsectioned.map(renderThreadTree)}
                </div>
              )}
            </>
          );
        })()}
      </div>

      {/* See all link */}
      <div className="shrink-0 border-t border-border-subtle px-3 py-2">
        <button
          type="button"
          onClick={() => navigate("/sessions")}
          aria-current={isOnSessions ? "page" : undefined}
          className={cn(
            "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
            isOnSessions
              ? "bg-accent-dim text-accent"
              : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
          )}
        >
          <span className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span>查看全部会话</span>
          </span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60" />
        </button>
      </div>

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className="absolute inset-0 bg-bg-overlay"
            onClick={closeDeleteDialog}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="删除对话"
            className="relative z-10 mx-4 w-full max-w-sm rounded-lg border border-border-default bg-bg-surface p-5 shadow-xl slide-up"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-danger/20">
                <AlertTriangle className="h-4 w-4 text-danger" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-medium text-text-primary">删除对话</h3>
                <p className="mt-1 truncate text-xs text-text-secondary">
                  确定永久删除「{getThreadTitle(deleteTarget)}」吗？
                </p>
              </div>
            </div>

            {deleteDescendantIds.length > 0 && (
              <div className="mt-3 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
                该会话包含 <strong className="font-mono">{deleteDescendantIds.length}</strong> 个子 Fork 分支。需按「子 → 父」顺序先删子分支，或改用「归档」隐藏。
              </div>
            )}

            {deleteError && (
              <div
                role="alert"
                className="mt-3 space-y-1 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
              >
                <div className="font-medium">删除失败</div>
                <div className="break-words font-mono text-[11px] opacity-90">{deleteError}</div>
                {isChildForkDeleteError(deleteError) && (
                  <div className="text-[11px] text-warning">
                    提示：该会话存在子 Fork 分支，请先删除子分支或改用「归档」。
                  </div>
                )}
                {isActiveWriterDeleteError(deleteError) && (
                  <div className="text-[11px] text-warning">
                    提示：该会话正被另一个 Codex 终端/桌面端或标签页占用写入，请先关闭占用窗口后再删除，或先点「归档」隐藏。
                  </div>
                )}
              </div>
            )}

            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={closeDeleteDialog}
                className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
              >
                取消
              </button>
              {(deleteDescendantIds.length > 0 ||
                (deleteError &&
                  (isChildForkDeleteError(deleteError) ||
                    isActiveWriterDeleteError(deleteError)))) && (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => {
                    void handleArchiveFromDeleteDialog();
                  }}
                  className="flex items-center gap-1.5 rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-primary hover:bg-accent/15 hover:text-accent disabled:opacity-50"
                >
                  <Archive className="h-3 w-3" />
                  归档
                </button>
              )}
              {deleteDescendantIds.length > 0 ? (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => {
                    void handleConfirmDelete(true);
                  }}
                  className="flex items-center gap-1.5 rounded-md bg-danger/20 px-3 py-1.5 text-xs text-danger hover:bg-danger/30 disabled:opacity-50"
                >
                  {deleting && <Loader2 className="h-3 w-3 animate-spin" />}
                  {deleting ? "删除中..." : `删除分支树 (${deleteDescendantIds.length + 1})`}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => {
                    void handleConfirmDelete(false);
                  }}
                  className="flex items-center gap-1.5 rounded-md bg-danger/20 px-3 py-1.5 text-xs text-danger hover:bg-danger/30 disabled:opacity-50"
                >
                  {deleting && <Loader2 className="h-3 w-3 animate-spin" />}
                  {deleting ? "删除中..." : "删除"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
