import { describe, it, expect } from "vitest";
import {
  estimateTokens,
  analyzeThreadContext,
  buildPinnedContextBrief,
} from "./context-prune";
import type { ThreadItem } from "./types";

describe("context-prune", () => {
  it("estimates token counts for CJK and ASCII strings", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("hello world")).toBeGreaterThan(0);
    expect(estimateTokens("这是中文上下文分析")).toBeGreaterThan(estimateTokens("abcdefghi"));
  });

  it("ranks heaviest items and breaks down context footprint by category", () => {
    const items: ThreadItem[] = [
      {
        id: "u1",
        type: "userMessage",
        clientId: null,
        content: [{ type: "text", text: "Run tests please", text_elements: [] }],
      },
      {
        id: "cmd1",
        type: "commandExecution",
        pluginId: null,
        scriptPath: null,
        source: "agent",
        command: "npm test",
        cwd: "/repo",
        processId: null,
        status: "completed",
        commandActions: [],
        aggregatedOutput: "x".repeat(4000),
        exitCode: 0,
        durationMs: 1200,
      },
      {
        id: "a1",
        type: "agentMessage",
        text: "All tests passed.",
        phase: null,
        moderation: null,
        memoryCitation: null,
        delivery: null,
        questions: null,
      },
    ];

    const analysis = analyzeThreadContext(items);
    expect(analysis.categories[0].key).toBe("command");
    expect(analysis.heaviestItems[0].itemId).toBe("cmd1");
    expect(analysis.totalEstimatedTokens).toBeGreaterThan(1000);
  });

  it("builds a clean pinned context handoff brief excluding unpinned tool noise", () => {
    const items: ThreadItem[] = [
      {
        id: "u1",
        type: "userMessage",
        clientId: null,
        content: [{ type: "text", text: "不要改动数据库表名", text_elements: [] }],
      },
      {
        id: "cmd1",
        type: "commandExecution",
        pluginId: null,
        scriptPath: null,
        source: "agent",
        command: "cat huge.log",
        cwd: "/repo",
        processId: null,
        status: "completed",
        commandActions: [],
        aggregatedOutput: "NOISE".repeat(500),
        exitCode: 0,
        durationMs: 50,
      },
      {
        id: "a1",
        type: "agentMessage",
        text: "确认保持原有 schema，采用增量迁移。",
        phase: null,
        moderation: null,
        memoryCitation: null,
        delivery: null,
        questions: null,
      },
    ];

    const brief = buildPinnedContextBrief({
      threadName: "重构计划",
      goal: {
        threadId: "t1",
        objective: "完成 P12 上下文裁剪",
        status: "active",
        tokenBudget: 128000,
        tokensUsed: 1200,
        timeUsedSeconds: 10,
        createdAt: 1700000000,
        updatedAt: 1700000000,
      },
      items,
      pinnedItemIds: ["u1", "a1"],
    });

    expect(brief).toContain("重构计划");
    expect(brief).toContain("完成 P12 上下文裁剪");
    expect(brief).toContain("不要改动数据库表名");
    expect(brief).toContain("确认保持原有 schema");
    expect(brief).not.toContain("NOISE");
  });
});
