// 会话输入框草稿在 sessionStorage 中的存储约定（ChatComposer 与线程生命周期共用）。
export const DRAFT_STORAGE_PREFIX = "codex-web-draft:";

/**
 * 把某个会话尚未发送的草稿迁移到另一个会话。
 * 用于空白草稿会话被透明替换为新会话时，保证用户已敲的半截内容不丢。
 */
export function moveStoredDraft(
  fromThreadId: string | null | undefined,
  toThreadId: string | null | undefined,
): void {
  if (!fromThreadId || !toThreadId || fromThreadId === toThreadId) return;
  try {
    const fromKey = `${DRAFT_STORAGE_PREFIX}${fromThreadId}`;
    const toKey = `${DRAFT_STORAGE_PREFIX}${toThreadId}`;
    const value = sessionStorage.getItem(fromKey);
    sessionStorage.removeItem(fromKey);
    if (value && !sessionStorage.getItem(toKey)) {
      sessionStorage.setItem(toKey, value);
    }
  } catch {
    // sessionStorage unavailable
  }
}
