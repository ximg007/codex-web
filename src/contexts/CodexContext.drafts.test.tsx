import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { CodexProvider, useCodexActions, useCodexThreads } from "./CodexContext";
import { makeThread } from "@/test/fixtures";
import type { Thread } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  listThreads: vi.fn(),
  listLoadedThreads: vi.fn(),
}));

vi.mock("@/lib/codex-client", () => {
  class MockCodexClient {
    connectionState = "open" as const;
    connect = vi.fn().mockResolvedValue(undefined);
    disconnect = vi.fn();
    initialize = vi.fn().mockResolvedValue({ userAgent: "test" });
    readConfig = vi.fn().mockResolvedValue({ config: {} });
    listModels = vi.fn().mockResolvedValue({ data: [] });
    listSkills = vi.fn().mockResolvedValue({ data: [] });
    listMcpServerStatuses = vi.fn().mockResolvedValue({ data: [] });
    readRateLimits = vi.fn().mockResolvedValue({ rateLimits: null });
    listThreads = mocks.listThreads;
    listLoadedThreads = mocks.listLoadedThreads;
    readThread = vi.fn().mockResolvedValue({ thread: { forkedFromId: null } });
    listThreadSections = vi.fn().mockResolvedValue({ data: [] });
    verifyAliveOrReconnect = vi.fn().mockResolvedValue(true);
    onStatus = vi.fn(() => () => {});
    onInitialized = vi.fn(() => () => {});
    onNotification = vi.fn(() => () => {});
  }
  return { CodexClient: MockCodexClient };
});

const KEY = "codex-web-empty-draft-threads";
const draft = (id: string, ts = 1700000100): Thread =>
  makeThread({ id, name: null, preview: "", turns: [], createdAt: ts, updatedAt: ts });

type Actions = ReturnType<typeof useCodexActions>;
let actions: Actions | null = null;
let threads: Thread[] = [];
function Probe() {
  actions = useCodexActions();
  threads = useCodexThreads().recentThreads;
  return null;
}

async function mount() {
  render(
    <CodexProvider>
      <Probe />
    </CodexProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
}
const storedIds = () =>
  (JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as Thread[]).map((t) => t.id).sort();
const ids = () => threads.map((t) => t.id).sort();

describe("empty draft threads survive refresh", () => {
  beforeEach(() => {
    sessionStorage.clear();
    mocks.listThreads.mockReset();
    mocks.listLoadedThreads.mockReset();
    actions = null;
    threads = [];
  });

  it("remembers new empty drafts and forgets them once they get content", async () => {
    mocks.listThreads.mockResolvedValue({ data: [], nextCursor: null });
    mocks.listLoadedThreads.mockResolvedValue({ data: [], nextCursor: null });
    await mount();
    act(() => {
      actions!.upsertRecentThread(draft("d1"));
      actions!.upsertRecentThread(draft("d2"));
    });
    expect(storedIds()).toEqual(["d1", "d2"]);
    act(() => actions!.touchRecentThread("d1", { preview: "hello" }));
    expect(storedIds()).toEqual(["d2"]);
  });

  it("restores still-loaded drafts after a page reload and drops unloaded ones", async () => {
    sessionStorage.setItem(KEY, JSON.stringify([draft("d-alive"), draft("d-gone")]));
    mocks.listThreads.mockResolvedValue({
      data: [makeThread({ id: "s1", preview: "persisted" })],
      nextCursor: null,
    });
    mocks.listLoadedThreads.mockResolvedValue({ data: ["s1", "d-alive"], nextCursor: null });
    await mount();
    await act(async () => {
      await actions!.refreshRecentThreads();
    });
    expect(ids()).toEqual(["d-alive", "s1"]);
    expect(storedIds()).toEqual(["d-alive"]);
  });

  it("does not prune non-active empty drafts that are still loaded on refresh", async () => {
    mocks.listThreads.mockResolvedValue({ data: [], nextCursor: null });
    mocks.listLoadedThreads.mockResolvedValue({ data: ["d1", "d2"], nextCursor: null });
    await mount();
    act(() => {
      actions!.upsertRecentThread(draft("d1"));
      actions!.upsertRecentThread(draft("d2"));
    });
    await act(async () => {
      await actions!.refreshRecentThreads();
    });
    expect(ids()).toEqual(["d1", "d2"]);
  });
});
