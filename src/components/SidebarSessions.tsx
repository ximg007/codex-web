import { useNavigate, useLocation } from "react-router-dom";
import { Plus, Search } from "lucide-react";
import { useCodex } from "@/contexts/CodexContext";
import { cn } from "@/lib/utils";
import type { Thread } from "@/lib/types";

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
  const { recentThreads, threadsLoading, activeThreadId } = useCodex();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();

  const urlThreadId = new URLSearchParams(search).get("thread");
  const currentThreadId = urlThreadId || activeThreadId;
  const threads = recentThreads.slice(0, 8);
  const loading = threadsLoading;

  const handleNewChat = () => navigate("/chat", { state: { newChat: Date.now() } });
  const handleResume = (threadId: string) => navigate(`/chat?thread=${threadId}`);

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
      <div className="px-3 pb-2">
        <button
          onClick={handleNewChat}
          className="flex w-full items-center gap-2 rounded-md bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30 transition-colors"
        >
          <Plus className="h-3 w-3" />
          New chat
        </button>
      </div>

      {/* Sessions list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2">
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

        <div className="space-y-0.5">
          {threads.map((thread) => {
            const title = getThreadTitle(thread);
            const isActive = isOnChat && currentThreadId === thread.id;
            const isRunning = thread.status?.type === "active";
            return (
              <button
                key={thread.id}
                onClick={() => handleResume(thread.id)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                  isActive
                    ? "bg-accent-dim text-accent"
                    : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
                )}
                title={title}
              >
                {isRunning && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent pulse-dot" />}
                <span className="min-w-0 flex-1 truncate">{title}</span>
                <span className="shrink-0 text-[9px] text-text-tertiary">
                  {timeAgoShort(thread.updatedAt)}
                </span>
              </button>
            );
          })}
        </div>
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
    </div>
  );
}
