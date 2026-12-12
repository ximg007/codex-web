import type { Thread } from "./types";

export interface ThreadForkChild {
  thread: Thread;
  depth: number;
  parentId: string;
}

export interface ThreadForkTreeNode {
  root: Thread;
  forks: ThreadForkChild[];
  latestUpdatedAt: number;
}

function sortByRecencyDesc(a: Thread, b: Thread): number {
  return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
}

export function buildThreadForkTrees(threads: Thread[]): ThreadForkTreeNode[] {
  const byId = new Map<string, Thread>();
  for (const thread of threads) {
    byId.set(thread.id, thread);
  }

  const childrenByParent = new Map<string, Thread[]>();
  const roots: Thread[] = [];

  for (const thread of threads) {
    const parentId = thread.forkedFromId;
    if (parentId && parentId !== thread.id && byId.has(parentId)) {
      const list = childrenByParent.get(parentId) ?? [];
      list.push(thread);
      childrenByParent.set(parentId, list);
    } else {
      roots.push(thread);
    }
  }

  const result: ThreadForkTreeNode[] = [];
  const visitedGlobal = new Set<string>();

  const collectDescendants = (
    parentId: string,
    depth: number,
    out: ThreadForkChild[],
    visited: Set<string>,
  ) => {
    const children = [...(childrenByParent.get(parentId) ?? [])].sort(sortByRecencyDesc);
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      visitedGlobal.add(child.id);
      out.push({ thread: child, depth, parentId });
      collectDescendants(child.id, depth + 1, out, visited);
    }
  };

  for (const root of roots) {
    if (visitedGlobal.has(root.id)) continue;
    visitedGlobal.add(root.id);
    const forks: ThreadForkChild[] = [];
    const visited = new Set<string>([root.id]);
    collectDescendants(root.id, 1, forks, visited);
    let latestUpdatedAt = root.updatedAt ?? 0;
    for (const entry of forks) {
      if ((entry.thread.updatedAt ?? 0) > latestUpdatedAt) {
        latestUpdatedAt = entry.thread.updatedAt ?? 0;
      }
    }
    result.push({ root, forks, latestUpdatedAt });
  }

  // Defensive fallback for cyclic graphs where no natural root existed
  for (const thread of threads) {
    if (visitedGlobal.has(thread.id)) continue;
    visitedGlobal.add(thread.id);
    result.push({ root: thread, forks: [], latestUpdatedAt: thread.updatedAt ?? 0 });
  }

  return result.sort((a, b) => b.latestUpdatedAt - a.latestUpdatedAt);
}

export function getDescendantIdsPostOrder(threadId: string, threads: Thread[]): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const thread of threads) {
    const parentId = thread.forkedFromId;
    if (parentId && parentId !== thread.id) {
      const list = childrenByParent.get(parentId) ?? [];
      list.push(thread.id);
      childrenByParent.set(parentId, list);
    }
  }

  const out: string[] = [];
  const visited = new Set<string>([threadId]);

  const visit = (id: string) => {
    for (const childId of childrenByParent.get(id) ?? []) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      visit(childId);
      out.push(childId);
    }
  };

  visit(threadId);
  return out;
}

export function isChildForkDeleteError(message: string): boolean {
  return /fork|child|children|dependent|referenced|foreign key|descendant/i.test(message);
}

export function isActiveWriterDeleteError(message: string): boolean {
  return /already has an active writer|active writer/i.test(message);
}
