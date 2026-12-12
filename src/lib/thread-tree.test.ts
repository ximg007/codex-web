import { describe, it, expect } from "vitest";
import {
  buildThreadForkTrees,
  getDescendantIdsPostOrder,
  isActiveWriterDeleteError,
  isChildForkDeleteError,
} from "./thread-tree";
import type { Thread } from "./types";

function makeThread(id: string, forkedFromId: string | null, updatedAt: number): Thread {
  return {
    id,
    name: id,
    preview: id,
    forkedFromId,
    parentThreadId: null,
    updatedAt,
    section: null,
    status: { type: "idle" },
  } as unknown as Thread;
}

describe("thread-tree", () => {
  it("groups multi-level child forks under their main root thread and sorts by recency", () => {
    const threads = [
      makeThread("root-a", null, 100),
      makeThread("fork-a1", "root-a", 150),
      makeThread("fork-a1-sub", "fork-a1", 300),
      makeThread("fork-a2", "root-a", 120),
      makeThread("root-b", null, 200),
    ];

    const trees = buildThreadForkTrees(threads);
    expect(trees.map((node) => node.root.id)).toEqual(["root-a", "root-b"]);
    expect(trees[0].forks.map((f) => [f.thread.id, f.depth])).toEqual([
      ["fork-a1", 1],
      ["fork-a1-sub", 2],
      ["fork-a2", 1],
    ]);
    expect(trees[1].forks).toEqual([]);
  });

  it("returns descendants strictly in deepest-child-first post-order for safe deletion", () => {
    const threads = [
      makeThread("root", null, 100),
      makeThread("c1", "root", 110),
      makeThread("c1-leaf", "c1", 120),
      makeThread("c2", "root", 130),
    ];

    const order = getDescendantIdsPostOrder("root", threads);
    expect(order.indexOf("c1-leaf")).toBeLessThan(order.indexOf("c1"));
    expect(order).toHaveLength(3);
    expect(order).not.toContain("root");
  });

  it("detects child-fork deletion error messages", () => {
    expect(isChildForkDeleteError("cannot delete thread with child forks")).toBe(true);
    expect(isChildForkDeleteError("FOREIGN KEY constraint failed")).toBe(true);
    expect(isChildForkDeleteError("network timeout")).toBe(false);
  });

  it("detects active-writer deletion lock error messages", () => {
    expect(isActiveWriterDeleteError("thread abc already has an active writer")).toBe(true);
    expect(isActiveWriterDeleteError("network timeout")).toBe(false);
  });
});
