import type { ThreadItem } from "./types";

export interface ThreadSearchMatch {
  itemId: string;
  itemIndex: number;
  snippet: string;
}

export function extractItemSearchText(item: ThreadItem): string {
  switch (item.type) {
    case "userMessage":
      return item.content
        .map((part) => {
          if (part.type === "text") return part.text;
          if (part.type === "mention") return `${part.name} ${part.path}`;
          if (part.type === "skill") return `${part.name} ${part.path}`;
          if (part.type === "localImage") return part.path;
          return "";
        })
        .join("\n");
    case "agentMessage":
      return item.text ?? "";
    case "reasoning":
      return [...(item.summary ?? []), ...(item.content ?? [])].join("\n");
    case "commandExecution":
      return `${item.command}\n${item.aggregatedOutput ?? ""}`;
    case "fileChange":
      return item.changes.map((c) => `${c.path}\n${c.diff ?? ""}`).join("\n");
    case "plan":
      return item.text ?? "";
    case "mcpToolCall":
      return `${item.server}/${item.tool}\n${JSON.stringify(item.arguments ?? {})}`;
    case "webSearch":
      return item.query ?? "";
    case "collabAgentToolCall":
      return `${item.tool}\n${item.prompt ?? ""}`;
    default:
      return item.type;
  }
}

export function searchThreadItems(items: ThreadItem[], rawQuery: string): ThreadSearchMatch[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  const matches: ThreadSearchMatch[] = [];
  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    const text = extractItemSearchText(item);
    const pos = text.toLowerCase().indexOf(query);
    if (pos < 0) continue;
    const start = Math.max(0, pos - 24);
    const end = Math.min(text.length, pos + query.length + 36);
    const prefix = start > 0 ? "…" : "";
    const suffix = end < text.length ? "…" : "";
    const snippet = `${prefix}${text.slice(start, end).replace(/\s+/g, " ")}${suffix}`;
    matches.push({
      itemId: item.id || String(idx),
      itemIndex: idx,
      snippet,
    });
  }
  return matches;
}
