import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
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
import { useCodex } from "@/contexts/CodexContext";
import { cn } from "@/lib/utils";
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
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}h`;
  if (diff < 604800_000) return `${Math.floor(diff / 86400_000)}d`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function getThreadPreview(thread: Thread): string {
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
  return "New Chat";
}

export function SidebarSessions({ collapsed }: { collapsed: boolean }) {
  const {
    client,
    recentThreads,
    threadSections = [],
    threadsLoading,
    activeThreadId,
    upsertRecentThread,
    touchRecentThread,
    refreshRecentThreads,
    createThreadSection,
    deleteThreadSection,
    moveThreadToSection,
  } = useCodex();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Thread | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [creatingSection, setCreatingSection] = useState(false);
  const [newSectionName, setNewSectionName] = useState("");
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const renameInputRef = useRef<HTMLInputElement>(null);
  const newSectionInputRef = useRef<HTMLInputElement>(null);

  const urlThreadId = new URLSearchParams(search).get("thread");
  const currentThreadId = urlThreadId || activeThreadId;
  const threads = recentThreads.slice(0, 12);
  const loading = threadsLoading;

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
  const handleResume = (threadId: string) => navigate(`/chat?thread=${threadId}`);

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
    const bySection = new Map<string, Thread[]>();
    const unsectioned: Thread[] = [];
    const knownSections = new Map<string, ThreadSection>();
    for (const sec of threadSections) {
      knownSections.set(sec.id, sec);
    }
    for (const thread of threads) {
      if (thread.section?.id) {
        if (!knownSections.has(thread.section.id)) {
          knownSections.set(thread.section.id, thread.section);
        }
        const bucket = bySection.get(thread.section.id) ?? [];
        bucket.push(thread);
        bySection.set(thread.section.id, bucket);
      } else {
        unsectioned.push(thread);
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
      const baseTitle = getThreadTitle(thread).replace(/\s*\(Fork\)$/i, "");
      const forkTitle = `${baseTitle} (Fork)`;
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

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget || deleting) return;
    const targetId = deleteTarget.id;
    setDeleting(true);
    try {
      await client.deleteThread(targetId);
      await refreshRecentThreads();
      if (currentThreadId === targetId) {
        navigate("/chat", { state: { newChat: Date.now() } });
      }
      setDeleteTarget(null);
    } catch {
      // Keep dialog open on failure
    } finally {
      setDeleting(false);
    }
  }, [client, currentThreadId, deleteTarget, deleting, navigate, refreshRecentThreads]);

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
          label: isPinned ? "Pin conversation" : `Move to "${sec.name}"`,
          icon: isPinned ? <Pin className="h-3.5 w-3.5" /> : <Folder className="h-3.5 w-3.5" />,
          dividerBefore: sectionItems.length === 0,
          onSelect: () => {
            void moveThreadToSection(thread.id, sec.id);
          },
        });
      }
      if (thread.section) {
        sectionItems.push({
          id: "remove-from-sec",
          label: `Remove from "${thread.section.name}"`,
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
          label: "Open conversation",
          icon: <MessageSquare className="h-3.5 w-3.5" />,
          onSelect: () => handleResume(thread.id),
        },
        {
          id: "rename",
          label: "Rename",
          icon: <Pencil className="h-3.5 w-3.5" />,
          onSelect: () => {
            setRenameDraft(thread.name || getThreadTitle(thread));
            setRenamingId(thread.id);
          },
        },
        {
          id: "fork",
          label: "Fork conversation",
          icon: <GitFork className="h-3.5 w-3.5" />,
          onSelect: () => {
            void handleForkThread(thread);
          },
        },
        ...sectionItems,
        {
          id: "copy-id",
          label: "Copy thread ID",
          icon: <Copy className="h-3.5 w-3.5" />,
          dividerBefore: true,
          onSelect: () => {
            navigator.clipboard?.writeText(thread.id).catch(() => {});
          },
        },
        {
          id: "archive",
          label: "Archive",
          icon: <Archive className="h-3.5 w-3.5" />,
          dividerBefore: true,
          onSelect: () => {
            void handleArchiveThread(thread);
          },
        },
        {
          id: "delete",
          label: "Delete...",
          icon: <Trash2 className="h-3.5 w-3.5" />,
          danger: true,
          onSelect: () => setDeleteTarget(thread),
        },
      ];

      setContextMenu({ x: e.clientX, y: e.clientY, items });
    },
    [handleArchiveThread, handleForkThread, moveThreadToSection, threadSections],
  );

  // Active route check (non-chat pages highlight nothing in sessions list)
  const isOnChat = pathname === "/" || pathname === "/chat";

  if (collapsed) {
    // Collapsed: show "new chat" button only
    return (
      <div className="px-0 flex flex-col items-center py-2">
        <button
          onClick={handleNewChat}
          className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/20 text-accent hover:bg-accent/30 transition-colors"
          title="New chat"
        >
          <Plus className="h-4 w-4" />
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
          New chat
        </button>
        <button
          type="button"
          onClick={() => setCreatingSection((prev) => !prev)}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-bg-elevated/60 text-text-tertiary hover:text-text-primary transition-colors"
          title="New server section"
          aria-label="New section"
        >
          <FolderPlus className="h-3.5 w-3.5" />
        </button>
      </div>

      {creatingSection && (
        <div className="px-3 pb-2">
          <input
            ref={newSectionInputRef}
            type="text"
            aria-label="New section name"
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
            placeholder="Section name..."
            className="w-full rounded border border-accent/60 bg-bg-base px-2 py-1 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none"
          />
        </div>
      )}

      {/* Sessions list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 space-y-2">
        {loading && threads.length === 0 && (
          <div className="px-2 py-3 text-center text-[10px] text-text-tertiary">
            Loading...
          </div>
        )}

        {!loading && threads.length === 0 && (
          <div className="px-2 py-3 text-center text-[10px] text-text-tertiary">
            No conversations yet
          </div>
        )}

        {(() => {
          const renderThreadRow = (thread: Thread) => {
            const title = getThreadTitle(thread);
            const isActive = isOnChat && currentThreadId === thread.id;
            const isRunning = thread.status?.type === "active";
            const isRenaming = renamingId === thread.id;
            if (isRenaming) {
              return (
                <div key={thread.id} className="px-1 py-0.5">
                  <input
                    ref={renameInputRef}
                    type="text"
                    aria-label="Rename conversation"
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
              <button
                key={thread.id}
                onClick={() => handleResume(thread.id)}
                onContextMenu={(e) => openSessionContextMenu(e, thread)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                  isActive
                    ? "bg-accent-dim text-accent"
                    : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
                )}
                title={`${title} (right-click for actions)`}
              >
                {isRunning && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent pulse-dot" />}
                <span className="min-w-0 flex-1 truncate">{title}</span>
                <span className="shrink-0 text-[9px] text-text-tertiary">
                  {timeAgoShort(thread.updatedAt)}
                </span>
              </button>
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
                        <span className="truncate">{sec.name}</span>
                        <span className="font-mono text-[9px]">({secThreads.length})</span>
                      </button>
                      {!isPinned && (
                        <button
                          type="button"
                          onClick={() => {
                            void deleteThreadSection(sec.id);
                          }}
                          className="rounded p-0.5 opacity-0 group-hover:opacity-100 hover:text-danger transition-opacity"
                          title={`Delete section "${sec.name}"`}
                          aria-label={`Delete section ${sec.name}`}
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                    {!isCollapsed && (
                      <div className="space-y-0.5">
                        {secThreads.length > 0 ? (
                          secThreads.map(renderThreadRow)
                        ) : (
                          <div className="px-3 py-1 text-[10px] text-text-tertiary/70">
                            Right-click a chat to move here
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
                      Recent
                    </div>
                  )}
                  {grouped.unsectioned.map(renderThreadRow)}
                </div>
              )}
            </>
          );
        })()}
      </div>

      {/* See all link */}
      {threads.length > 0 && (
        <div className="shrink-0 border-t border-border-subtle px-3 py-1.5">
          <button
            onClick={() => navigate("/sessions")}
            className="flex items-center gap-1 text-[10px] text-text-tertiary hover:text-text-primary transition-colors"
          >
            <Search className="h-2.5 w-2.5" />
            View all sessions
          </button>
        </div>
      )}

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className="absolute inset-0 bg-bg-overlay"
            onClick={() => !deleting && setDeleteTarget(null)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Delete conversation"
            className="relative z-10 mx-4 w-full max-w-sm rounded-lg border border-border-default bg-bg-surface p-5 shadow-xl slide-up"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-danger/20">
                <AlertTriangle className="h-4 w-4 text-danger" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-medium text-text-primary">Delete conversation</h3>
                <p className="mt-1 truncate text-xs text-text-secondary">
                  Delete "{getThreadTitle(deleteTarget)}" permanently?
                </p>
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => {
                  void handleConfirmDelete();
                }}
                className="flex items-center gap-1.5 rounded-md bg-danger/20 px-3 py-1.5 text-xs text-danger hover:bg-danger/30 disabled:opacity-50"
              >
                {deleting && <Loader2 className="h-3 w-3 animate-spin" />}
                {deleting ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
