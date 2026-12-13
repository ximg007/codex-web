import type { ThreadViewState } from "./thread-reducer";
import { formatServiceTierLabel } from "./service-tier";
import type { ThreadItem, UserInput } from "./types";
import {
  createUtf8ExportBlob,
  encodeToUtf8Bytes,
  toUtf8String,
} from "./text-encoding";

function formatUserInput(parts: UserInput[]): string {
  return parts
    .map((part) => {
      switch (part.type) {
        case "text":
          return toUtf8String(part.text);
        case "mention":
          return `@${toUtf8String(part.name)} (\`${toUtf8String(part.path)}\`)`;
        case "skill":
          return `$${toUtf8String(part.name)}`;
        case "localImage":
          return `![image](${toUtf8String(part.path)})`;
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
      return `## Assistant\n\n${toUtf8String(item.text)}`;
    case "reasoning": {
      const summary = item.summary
        .map((entry) => toUtf8String(entry))
        .filter((entry) => entry.trim().length > 0);
      if (summary.length === 0) return null;
      return `<details>\n<summary>Reasoning</summary>\n\n${summary.join("\n\n")}\n\n</details>`;
    }
    case "commandExecution": {
      const header = `### Command: \`${toUtf8String(item.command)}\` (${item.status}${item.exitCode !== null ? `, exit ${item.exitCode}` : ""})`;
      const cleanOutput = item.aggregatedOutput ? toUtf8String(item.aggregatedOutput).trim() : "";
      if (cleanOutput) {
        return `${header}\n\n\`\`\`text\n${cleanOutput}\n\`\`\``;
      }
      return header;
    }
    case "fileChange": {
      const lines = item.changes.map((change) => {
        const kind = change.kind.type;
        return `- **${kind}** \`${toUtf8String(change.path)}\``;
      });
      return `### File Changes (${item.status})\n\n${lines.join("\n")}`;
    }
    case "mcpToolCall":
      return `### MCP Tool: \`${toUtf8String(item.server)}/${toUtf8String(item.tool)}\` (${item.status})`;
    case "webSearch":
      return `### Web Search: \`${toUtf8String(item.query)}\``;
    case "plan":
      return `### Plan\n\n${toUtf8String(item.text)}`;
    case "contextCompaction":
      return `---\n*Context compacted*\n---`;
    default:
      return null;
  }
}

export function exportThreadToMarkdown(state: ThreadViewState): string {
  const title = toUtf8String(state.threadName || "") || "Codex Session";
  const metaLines = [
    `# ${title}`,
    "",
    `- **Thread ID**: \`${state.threadId ?? "unknown"}\``,
    state.model ? `- **Model**: \`${state.model}\`` : null,
    state.reasoningEffort ? `- **Reasoning Effort**: \`${state.reasoningEffort}\`` : null,
    state.serviceTier ? `- **Service Tier**: \`${formatServiceTierLabel(state.serviceTier)}\`` : null,
    state.cwd ? `- **Workspace**: \`${toUtf8String(state.cwd)}\`` : null,
    `- **Exported At**: ${new Date().toISOString()}`,
  ].filter((line): line is string => line !== null);

  const sections = state.items
    .map(formatItem)
    .filter((section): section is string => Boolean(section && section.trim()));

  const cleanDiff = state.turnDiff ? toUtf8String(state.turnDiff).trim() : "";
  if (cleanDiff) {
    sections.push(`## Latest Unified Diff\n\n\`\`\`diff\n${cleanDiff}\n\`\`\``);
  }

  return toUtf8String([...metaLines, "", "---", "", ...sections].join("\n\n").trim() + "\n");
}

export function exportThreadToUtf8Bytes(
  state: ThreadViewState,
  options: { bom?: boolean } = { bom: true },
): Uint8Array<ArrayBuffer> {
  return encodeToUtf8Bytes(exportThreadToMarkdown(state), options);
}

export function exportThreadToUtf8Blob(
  state: ThreadViewState,
  options: { bom?: boolean } = { bom: true },
): Blob {
  return createUtf8ExportBlob(exportThreadToMarkdown(state), "text/markdown", options);
}
