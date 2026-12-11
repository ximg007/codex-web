import { describe, it, expect } from "vitest";
import { searchThreadItems } from "./thread-search";
import type { ThreadItem } from "./types";

describe("searchThreadItems", () => {
  const items = [
    {
      type: "userMessage",
      id: "u1",
      content: [{ type: "text", text: "Please check WebSocket reconnect logic", text_elements: [] }],
    },
    {
      type: "commandExecution",
      id: "c1",
      command: "vitest run src/lib/codex-client.test.ts",
      aggregatedOutput: "All 10 websocket tests passed",
      status: "completed",
      cwd: "/repo",
      commandActions: [],
      exitCode: 0,
      durationMs: 120,
    },
    {
      type: "agentMessage",
      id: "a1",
      text: "The WebSocket backoff timer is capped at 10s.",
    },
  ] as unknown as ThreadItem[];

  it("matches case-insensitively across messages and command executions", () => {
    const matches = searchThreadItems(items, "websocket");
    expect(matches.map((m) => m.itemId)).toEqual(["u1", "c1", "a1"]);
    expect(matches[0].snippet).toContain("WebSocket");
  });

  it("returns empty array for blank query", () => {
    expect(searchThreadItems(items, "   ")).toEqual([]);
  });
});
