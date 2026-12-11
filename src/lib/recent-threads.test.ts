import { describe, it, expect } from "vitest";
import { mergeRecentThreads, patchThreadInList, upsertThreadInList } from "./recent-threads";
import type { Thread } from "./types";

function makeThread(id: string, updatedAt: number, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    sessionId: `sess-${id}`,
    forkedFromId: null,
    parentThreadId: null,
    preview: "",
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: "full" as Thread["historyMode"],
    modelProvider: "openai",
    model: "gpt-5",
    reasoningEffort: "medium",
    createdAt: updatedAt,
    updatedAt,
    recencyAt: updatedAt,
    status: { type: "idle" },
    path: null,
    cwd: "/workspace",
    cliVersion: "0.177.1",
    originator: "codex-web",
    source: "appServer" as Thread["source"],
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: null,
    turns: [],
    ...overrides,
  };
}

describe("recent-threads reconciliation", () => {
  it("preserves newly started local threads not yet returned by thread/list", () => {
    const local = new Map<string, Thread>();
    const brandNew = makeThread("new-1", 2000, { preview: "Hello Codex" });
    local.set(brandNew.id, brandNew);

    const server = [makeThread("old-1", 1000, { preview: "Old chat" })];
    const merged = mergeRecentThreads(server, local);

    expect(merged.map((t) => t.id)).toEqual(["new-1", "old-1"]);
    expect(merged[0].preview).toBe("Hello Codex");
    expect(local.has("new-1")).toBe(true);
  });

  it("graduates local thread to server authority once returned by thread/list", () => {
    const local = new Map<string, Thread>();
    local.set("t-1", makeThread("t-1", 2000, { preview: "First prompt" }));

    const server = [makeThread("t-1", 2005, { name: "Generated Title", preview: "First prompt" })];
    const merged = mergeRecentThreads(server, local);

    expect(merged).toHaveLength(1);
    expect(merged[0].name).toBe("Generated Title");
    expect(local.has("t-1")).toBe(false);
  });

  it("updates preview and promotes thread to top when first message is sent", () => {
    const initial = [
      makeThread("old-1", 1500, { preview: "Older" }),
      makeThread("new-1", 1400, { preview: "" }),
    ];
    const next = patchThreadInList(initial, "new-1", {
      preview: "Build feature X",
      updatedAt: 2000,
    });
    expect(next[0].id).toBe("new-1");
    expect(next[0].preview).toBe("Build feature X");
  });

  it("upserts without dropping existing preview", () => {
    const initial = [makeThread("t-1", 1500, { preview: "Keep me" })];
    const next = upsertThreadInList(initial, makeThread("t-1", 1600, { preview: "" }));
    expect(next).toHaveLength(1);
    expect(next[0].preview).toBe("Keep me");
    expect(next[0].updatedAt).toBe(1600);
  });
});
