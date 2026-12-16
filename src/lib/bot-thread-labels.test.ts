import { describe, it, expect } from "vitest";
import { botThreadLabels } from "./bot-nav";

describe("botThreadLabels (T8)", () => {
  it("maps bot threads to bot names; invalid definitions and unknown bots fall back to the id; malformed rows are skipped", () => {
    const index = {
      rootExists: true,
      bots: [{ id: "b1", name: "示例甲", automations: [] }],
      errors: [{ id: "broken", errors: ["x"] }],
      threadCounts: {},
    };
    const threads = [
      { threadId: "t1", botId: "b1", createdAt: 1, blocked: false },
      { threadId: "t2", botId: "broken", createdAt: 2, blocked: false },
      { threadId: "t3", botId: "gone", createdAt: 3, blocked: true },
      { threadId: "", botId: "b1", createdAt: 4, blocked: false },
      { threadId: "t5", botId: "", createdAt: 5, blocked: false },
      null,
    ] as never;
    const m = botThreadLabels(index, threads);
    expect([...m.entries()]).toEqual([
      ["t1", { botId: "b1", name: "示例甲" }],
      ["t2", { botId: "broken", name: "broken" }],
      ["t3", { botId: "gone", name: "gone" }],
    ]);
    expect(botThreadLabels(null, []).size).toBe(0);
  });
});
