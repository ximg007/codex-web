/**
 * Bot sessions prepend a session-rules block (persona) to the first user turn
 * (see buildSessionRules in server/bot-runtime.mjs). The engine derives the
 * thread preview from that first user message, so titles would start with the
 * rules and leak the persona. These helpers strip the block for display only.
 */
export const SESSION_RULES_HEADER = "【会话规则】以下是本会话的角色设定与工作规则，整个会话都要遵守。";

const PERSONA_CLOSE = "</persona>";

/**
 * Returns the text after the session-rules block, trimmed.
 * - Text that does not start with the header is returned unchanged.
 * - A rules-only or truncated preview (no closing tag) returns "" so callers fall back to a default title.
 */
export function stripSessionRules(text: string | null | undefined): string {
  if (text == null) return "";
  const s = String(text);
  if (!s.trimStart().startsWith(SESSION_RULES_HEADER)) return s;
  const end = s.indexOf(PERSONA_CLOSE);
  if (end < 0) return "";
  return s.slice(end + PERSONA_CLOSE.length).trim();
}
