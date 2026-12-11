import { describe, it, expect } from "vitest";
import { createInitialThreadState } from "./thread-reducer";
import { exportThreadToMarkdown } from "./thread-export";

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
});
