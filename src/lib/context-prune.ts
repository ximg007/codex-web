import type { ThreadGoal, ThreadItem } from "@/lib/types";

export type ContextCategoryKey =
  | "user"
  | "assistant"
  | "command"
  | "fileChange"
  | "tool"
  | "reasoning";

export interface ContextCategoryStat {
  key: ContextCategoryKey;
  label: string;
  chars: number;
  estimatedTokens: number;
  count: number;
}

export interface HeavyContextItem {
  itemId: string;
  type: ThreadItem["type"];
  label: string;
  chars: number;
  estimatedTokens: number;
}

export interface ThreadContextAnalysis {
  totalChars: number;
  totalEstimatedTokens: number;
  categories: ContextCategoryStat[];
  heaviestItems: HeavyContextItem[];
}

const CATEGORY_LABELS: Record<ContextCategoryKey, string> = {
  user: "用户消息",
  assistant: "助手回复",
  command: "命令输出",
  fileChange: "文件差异",
  tool: "工具/MCP",
  reasoning: "推理过程",
};

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjkCount += 1;
    }
  }
  const nonCjkCount = text.length - cjkCount;
  return Math.ceil(cjkCount / 1.5 + nonCjkCount / 4);
}

function extractItemFootprint(item: ThreadItem): {
  category: ContextCategoryKey;
  label: string;
  text: string;
} | null {
  switch (item.type) {
    case "userMessage": {
      const text = item.content
        .map((part) => (part.type === "text" ? part.text : part.type === "mention" ? part.name : part.type))
        .join("\n");
      return {
        category: "user",
        label: text.trim().slice(0, 48) || "用户消息",
        text,
      };
    }
    case "agentMessage":
      return {
        category: "assistant",
        label: item.text.trim().slice(0, 48) || "助手回复",
        text: item.text,
      };
    case "commandExecution": {
      const text = `${item.command}\n${item.aggregatedOutput || ""}`;
      return {
        category: "command",
        label: `$ ${item.command.slice(0, 48)}`,
        text,
      };
    }
    case "fileChange": {
      const text = item.changes.map((c) => `${c.path}\n${c.diff || ""}`).join("\n");
      return {
        category: "fileChange",
        label: `变更 ${item.changes.length} 个文件`,
        text,
      };
    }
    case "reasoning": {
      const text = [...item.summary, ...item.content].join("\n");
      return {
        category: "reasoning",
        label: (item.summary[0] || "推理过程").slice(0, 48),
        text,
      };
    }
    case "mcpToolCall": {
      const text = `${item.server}/${item.tool}\n${JSON.stringify(item.arguments ?? "")}\n${JSON.stringify(item.result ?? "")}`;
      return {
        category: "tool",
        label: `${item.server}/${item.tool}`,
        text,
      };
    }
    case "webSearch":
      return {
        category: "tool",
        label: `搜索: ${item.query.slice(0, 40)}`,
        text: `${item.query}\n${JSON.stringify(item.results ?? "")}`,
      };
    case "plan":
      return {
        category: "assistant",
        label: "执行计划",
        text: item.text,
      };
    default:
      return null;
  }
}

export function analyzeThreadContext(items: ThreadItem[]): ThreadContextAnalysis {
  const buckets: Record<ContextCategoryKey, { chars: number; tokens: number; count: number }> = {
    user: { chars: 0, tokens: 0, count: 0 },
    assistant: { chars: 0, tokens: 0, count: 0 },
    command: { chars: 0, tokens: 0, count: 0 },
    fileChange: { chars: 0, tokens: 0, count: 0 },
    tool: { chars: 0, tokens: 0, count: 0 },
    reasoning: { chars: 0, tokens: 0, count: 0 },
  };
  const heavy: HeavyContextItem[] = [];

  for (const item of items) {
    const info = extractItemFootprint(item);
    if (!info) continue;
    const chars = info.text.length;
    const tokens = estimateTokens(info.text);
    buckets[info.category].chars += chars;
    buckets[info.category].tokens += tokens;
    buckets[info.category].count += 1;
    if (item.id && tokens > 0) {
      heavy.push({
        itemId: item.id,
        type: item.type,
        label: info.label,
        chars,
        estimatedTokens: tokens,
      });
    }
  }

  const categories: ContextCategoryStat[] = (Object.keys(buckets) as ContextCategoryKey[])
    .map((key) => ({
      key,
      label: CATEGORY_LABELS[key],
      chars: buckets[key].chars,
      estimatedTokens: buckets[key].tokens,
      count: buckets[key].count,
    }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.estimatedTokens - a.estimatedTokens);

  const totalChars = categories.reduce((sum, entry) => sum + entry.chars, 0);
  const totalEstimatedTokens = categories.reduce((sum, entry) => sum + entry.estimatedTokens, 0);
  const heaviestItems = heavy.sort((a, b) => b.estimatedTokens - a.estimatedTokens).slice(0, 5);

  return {
    totalChars,
    totalEstimatedTokens,
    categories,
    heaviestItems,
  };
}

export function extractPinnableMessageText(item: ThreadItem): { role: "用户" | "助手"; text: string } | null {
  if (item.type === "userMessage") {
    const text = item.content
      .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
      .map((part) => part.text)
      .join("\n")
      .trim();
    return text ? { role: "用户", text } : null;
  }
  if (item.type === "agentMessage") {
    const text = item.text.trim();
    return text ? { role: "助手", text } : null;
  }
  return null;
}

export function buildPinnedContextBrief({
  threadName,
  goal,
  items,
  pinnedItemIds,
}: {
  threadName?: string | null;
  goal?: ThreadGoal | null;
  items: ThreadItem[];
  pinnedItemIds: string[];
}): string {
  const pinnedSet = new Set(pinnedItemIds);
  const sections: string[] = [];
  sections.push(
    `# 关键上下文继承${threadName ? `（来自：${threadName}）` : ""}`,
  );
  if (goal?.objective) {
    sections.push(`## 当前目标\n${goal.objective}`);
  }
  const excerpts: string[] = [];
  for (const item of items) {
    if (!item.id || !pinnedSet.has(item.id)) continue;
    const msg = extractPinnableMessageText(item);
    if (!msg) continue;
    excerpts.push(`### ${msg.role}\n${msg.text}`);
  }
  if (excerpts.length > 0) {
    sections.push(`## 已钉选的关键对话（已剔除冗余工具输出）\n${excerpts.join("\n\n")}`);
  }
  sections.push("请基于以上精简上下文继续推进下一步任务：");
  return sections.join("\n\n");
}
