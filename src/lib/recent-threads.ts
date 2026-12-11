import type { Thread } from "./types";

const MAX_RECENT_THREADS = 12;

export function mergeRecentThreads(
  serverThreads: Thread[],
  localThreads: Map<string, Thread>,
  limit = MAX_RECENT_THREADS,
): Thread[] {
  const merged = new Map<string, Thread>();

  for (const thread of serverThreads) {
    merged.set(thread.id, thread);
    if (localThreads.has(thread.id)) {
      const local = localThreads.get(thread.id)!;
      merged.set(thread.id, {
        ...thread,
        name: thread.name || local.name,
        preview: thread.preview || local.preview,
        updatedAt: Math.max(thread.updatedAt, local.updatedAt),
      });
      localThreads.delete(thread.id);
    }
  }

  for (const [id, thread] of localThreads.entries()) {
    if (!merged.has(id)) {
      merged.set(id, thread);
    }
  }

  return Array.from(merged.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

export function upsertThreadInList(
  threads: Thread[],
  incoming: Thread,
  limit = MAX_RECENT_THREADS,
): Thread[] {
  const existing = threads.find((item) => item.id === incoming.id);
  const nextThread: Thread = existing
    ? {
        ...existing,
        ...incoming,
        name: incoming.name || existing.name,
        preview: incoming.preview || existing.preview,
        updatedAt: Math.max(existing.updatedAt, incoming.updatedAt),
      }
    : incoming;

  const rest = threads.filter((item) => item.id !== incoming.id);
  return [nextThread, ...rest]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

export function patchThreadInList(
  threads: Thread[],
  threadId: string,
  patch: Partial<Pick<Thread, "name" | "preview" | "updatedAt" | "status">>,
): Thread[] {
  let found = false;
  const updated = threads.map((item) => {
    if (item.id !== threadId) return item;
    found = true;
    return {
      ...item,
      ...patch,
      preview: item.preview || patch.preview || "",
      updatedAt: Math.max(item.updatedAt, patch.updatedAt ?? item.updatedAt),
    };
  });
  if (!found) return threads;
  return updated.sort((a, b) => b.updatedAt - a.updatedAt);
}
