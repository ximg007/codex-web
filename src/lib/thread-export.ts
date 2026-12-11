import type { ThreadViewState } from "./thread-reducer";
import type { ThreadItem, UserInput } from "./types";

function formatUserInput(parts: UserInput[]): string {
  return parts
    .map((part) => {
      switch (part.type) {
        case "text":
          return part.text;
        case "mention":
          return `@${part.name} (\`${part.path}\`)`;
        case "skill":
          return `$${part.name}`;
        case "localImage":
          return `![image](${part.path})`;
        case "image":
          return "url" in part ? `![attached image](${part.url.slice(0, 48)}...)` : "[attached image]";
        default:
          return `[${part.type}]`;
      }
    })
    .join("\n");
}

function formatItem(item: ThreadItem): string | null {
  switch (item.type) {
    case "userMessage":
      return `## User\n\n${formatUserInput(item.content)}`;
    case "agentMessage":
      return `## Assistant\n\n${item.text}`;
    case "reasoning": {
      const summary = item.summary.filter((entry) => entry.trim().length > 0);
      if (summary.length === 0) return null;
      return `<details>\n<summary>Reasoning</summary>\n\n${summary.join("\n\n")}\n\n</details>`;
    }
    case "commandExecution": {
      const header = `### Command: \`${item.command}\` (${item.status}${item.exitCode !== null ? `, exit ${item.exitCode}` : ""})`;
      if (item.aggregatedOutput?.trim()) {
        return `${header}\n\n\`\`\`text\n${item.aggregatedOutput.trim()}\n\`\`\``;
      }
      return header;
    }
    case "fileChange": {
      const lines = item.changes.map((change) => {
        const kind = change.kind.type;
        return `- **${kind}** \`${change.path}\``;
      });
      return `### File Changes (${item.status})\n\n${lines.join("\n")}`;
    }
    case "mcpToolCall":
      return `### MCP Tool: \`${item.server}/${item.tool}\` (${item.status})`;
    case "webSearch":
      return `### Web Search: \`${item.query}\``;
    case "plan":
      return `### Plan\n\n${item.text}`;
    case "contextCompaction":
      return `---\n*Context compacted*\n---`;
    default:
      return null;
  }
}

export function exportThreadToMarkdown(state: ThreadViewState): string {
  const title = state.threadName || "Codex Session";
  const metaLines = [
    `# ${title}`,
    "",
    `- **Thread ID**: \`${state.threadId ?? "unknown"}\``,
    state.model ? `- **Model**: \`${state.model}\`` : null,
    state.reasoningEffort ? `- **Reasoning Effort**: \`${state.reasoningEffort}\`` : null,
    state.cwd ? `- **Workspace**: \`${state.cwd}\`` : null,
    `- **Exported At**: ${new Date().toISOString()}`,
  ].filter((line): line is string => line !== null);

  const sections = state.items
    .map(formatItem)
    .filter((section): section is string => Boolean(section && section.trim()));

  if (state.turnDiff?.trim()) {
    sections.push(`## Latest Unified Diff\n\n\`\`\`diff\n${state.turnDiff.trim()}\n\`\`\``);
  }

  return [...metaLines, "", "---", "", ...sections].join("\n\n").trim() + "\n";
}
