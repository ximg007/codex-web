import { describe, it, expect } from "vitest";
import { createInitialThreadState } from "./thread-reducer";
import {
  exportThreadToMarkdown,
  exportThreadToUtf8Blob,
  exportThreadToUtf8Bytes,
} from "./thread-export";

describe("exportThreadToMarkdown", () => {
  it("formats thread metadata, user attachments, assistant text, commands, and diff", () => {
    const state = {
      ...createInitialThreadState(),
      threadId: "thread-abc",
      threadName: "Fix Auth Flow",
      model: "gpt-5.3-codex",
      reasoningEffort: "high",
      cwd: "/repo/app",
      turnDiff: "--- a/src/auth.ts\n+++ b/src/auth.ts\n+return true;",
      items: [
        {
          type: "userMessage" as const,
          id: "u1",
          clientId: null,
          content: [
            { type: "mention" as const, name: "auth.ts", path: "/repo/app/src/auth.ts" },
            { type: "skill" as const, name: "security", path: "/skills/sec/SKILL.md" },
            { type: "text" as const, text: "Check token verification", text_elements: [] },
          ],
        },
        {
          type: "commandExecution" as const,
          id: "c1",
          pluginId: null,
          scriptPath: null,
          command: "npm test",
          cwd: "/repo/app",
          processId: null,
          source: "agent" as const,
          status: "completed" as const,
          commandActions: [],
          aggregatedOutput: "All tests passed",
          exitCode: 0,
          durationMs: 420,
        },
        {
          type: "agentMessage" as const,
          id: "a1",
          text: "Verification looks solid.",
          moderation: null,
          phase: null,
          memoryCitation: null,
          delivery: null,
          questions: null,
        },
      ],
    };

    const md = exportThreadToMarkdown(state);
    expect(md).toContain("# Fix Auth Flow");
    expect(md).toContain("`thread-abc`");
    expect(md).toContain("@auth.ts (`/repo/app/src/auth.ts`)");
    expect(md).toContain("$security");
    expect(md).toContain("### Command: `npm test` (completed, exit 0)");
    expect(md).toContain("All tests passed");
    expect(md).toContain("Verification looks solid.");
    expect(md).toContain("```diff");
  });

  it("removes ANSI escapes, control chars, replacement chars, and exports valid UTF-8 BOM stream", async () => {
    const utf8Bytes = new TextEncoder().encode("中文标题");
    const mojibakeTitle = Array.from(utf8Bytes, (b) => String.fromCharCode(b)).join("");

    const state = {
      ...createInitialThreadState(),
      threadId: "thread-utf8",
      threadName: mojibakeTitle,
      items: [
        {
          type: "commandExecution" as const,
          id: "c-ansi",
          pluginId: null,
          scriptPath: null,
          command: "npm test",
          cwd: "/repo/app",
          processId: null,
          source: "agent" as const,
          status: "completed" as const,
          commandActions: [],
          aggregatedOutput: "\u001b[32m✓ 全部通过\u001b[0m\u0000\uFFFD",
          exitCode: 0,
          durationMs: 120,
        },
        {
          type: "agentMessage" as const,
          id: "a-utf8",
          text: "核心结论\u200B：已完成\uFFFD整理<oai-mem-citation>hidden</oai-mem-citation>",
          moderation: null,
          phase: null,
          memoryCitation: null,
          delivery: null,
          questions: null,
        },
      ],
    };

    const md = exportThreadToMarkdown(state);
    expect(md).toContain("# 中文标题");
    expect(md).toContain("✓ 全部通过");
    expect(md).toContain("核心结论：已完成整理");
    expect(md).not.toContain("\u001b[");
    expect(md).not.toContain("\uFFFD");
    expect(md).not.toContain("<oai-mem-citation>");

    const bytes = exportThreadToUtf8Bytes(state, { bom: true });
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const decoded = new TextDecoder("utf-8").decode(bytes);
    expect(decoded).toContain("# 中文标题");
    expect(decoded).toContain("✓ 全部通过");
    expect(decoded).toContain("核心结论：已完成整理");
    expect(decoded).not.toContain("\u001b[");
    expect(decoded).not.toContain("\uFFFD");

    const blob = exportThreadToUtf8Blob(state);
    expect(blob.type).toBe("text/markdown;charset=utf-8");
  });
});
