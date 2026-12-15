import type { Thread } from "./types";

/** sessionStorage key：记住本标签页里还没发过消息的空白对话，刷新页面后补回侧边栏。 */
export const EMPTY_DRAFT_THREADS_STORAGE_KEY = "codex-web-empty-draft-threads";
const MAX_STORED_DRAFTS = 30;
const MAX_LOADED_PAGES = 20;

type LoadedThreadsClient = {
  listLoadedThreads: (
    cursor?: string | null,
    limit?: number | null,
  ) => Promise<{ data: string[]; nextCursor: string | null }>;
};

/**
 * 空白草稿会话：从未发送过任何消息、也没被命名过。
 * 这类会话在引擎侧还没有落盘的 rollout，切走后再 resume 必然失败；
 * 但它没有任何历史需要保护，所以不应降级成只读快照。
 * preview / name 双重兜底，避免 listThreadTurns 偶发失败时把有历史的会话误判为空。
 */
export function isEmptyDraftThread(thread: Thread | null | undefined): thread is Thread {
  if (!thread) return false;
  const turns = Array.isArray(thread.turns) ? thread.turns : [];
  return turns.length === 0 && !(thread.preview ?? "").trim() && !(thread.name ?? "").trim();
}

/** 可以存进 sessionStorage 的空白草稿：在 isEmptyDraftThread 基础上再校验 id（存储内容可能被篡改/损坏）。 */
export function isStorableEmptyDraft(thread: Thread | null | undefined): thread is Thread {
  return isEmptyDraftThread(thread) && typeof thread.id === "string" && thread.id.length > 0;
}

export function readStoredEmptyDrafts(): Thread[] {
  try {
    const raw = sessionStorage.getItem(EMPTY_DRAFT_THREADS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as Thread[]).filter((entry) => isStorableEmptyDraft(entry));
  } catch {
    return [];
  }
}

/** 只保存仍是空白的草稿；一旦有了内容（会出现在 thread/list 里）就自动从存储中移除。 */
export function writeStoredEmptyDrafts(threads: Iterable<Thread>): void {
  try {
    const drafts = Array.from(threads)
      .filter((entry) => isStorableEmptyDraft(entry))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_STORED_DRAFTS)
      .map((entry) => ({ ...entry, turns: [] }));
    if (drafts.length === 0) {
      sessionStorage.removeItem(EMPTY_DRAFT_THREADS_STORAGE_KEY);
    } else {
      sessionStorage.setItem(EMPTY_DRAFT_THREADS_STORAGE_KEY, JSON.stringify(drafts));
    }
  } catch {
    // sessionStorage unavailable
  }
}

/** 引擎内存中已加载的会话 id（thread/loaded/list，自动翻页）。查询失败返回 null。 */
export async function fetchLoadedThreadIds(
  client: LoadedThreadsClient,
): Promise<Set<string> | null> {
  try {
    const ids = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_LOADED_PAGES; page += 1) {
      const resp: { data: string[]; nextCursor: string | null } =
        await client.listLoadedThreads(cursor, null);
      for (const id of resp?.data ?? []) ids.add(id);
      cursor = resp?.nextCursor ?? null;
      if (!cursor) break;
    }
    return ids;
  } catch {
    return null;
  }
}

/** 会话是否仍加载在引擎内存中。查询失败一律视为未加载（走更保守的替换路径）。 */
export async function isThreadLoaded(
  client: LoadedThreadsClient,
  threadId: string,
): Promise<boolean> {
  const ids = await fetchLoadedThreadIds(client);
  return ids?.has(threadId) ?? false;
}
