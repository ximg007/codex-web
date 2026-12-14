import { useRef, useState } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { isEmptyDraftThread, useThreadLifecycle } from "./useThreadLifecycle";
import { createInitialThreadState } from "@/lib/thread-reducer";
import type { CodexClient } from "@/lib/codex-client";
import type { Thread } from "@/lib/types";

function makeThread(id: string, overrides: Partial<Thread> = {}): Thread {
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
    createdAt: 1700000000,
    updatedAt: 1700000001,
    recencyAt: 1700000001,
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

function createClient() {
  const spies = {
    resumeThread: vi.fn(),
    startThread: vi.fn(),
    readThread: vi.fn(),
    getThreadGoal: vi.fn().mockResolvedValue({ goal: null }),
    listThreadTurns: vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    unsubscribeThread: vi.fn().mockResolvedValue(undefined),
    onNotification: vi.fn(() => () => {}),
    onServerRequest: vi.fn(() => () => {}),
  };
  return { client: spies as unknown as CodexClient, spies };
}

function Harness({
  client,
  resumeThreadId,
  onReplaceEmptyThread,
}: {
  client: CodexClient;
  resumeThreadId: string;
  onReplaceEmptyThread?: (staleThreadId: string, freshThread: Thread) => void;
}) {
  const [state, setState] = useState(() => createInitialThreadState());
  const [, setError] = useState<string | null>(null);
  const [, setThreadNotFound] = useState(false);
  const [readOnly, setReadOnlyMode] = useState(false);
  const [, setConnectionLost] = useState(false);
  const generationRef = useRef(0);
  const activeThreadIdRef = useRef<string | null>(null);

  useThreadLifecycle({
    client,
    initialized: true,
    isActive: true,
    connectionState: "open",
    reconnectEpoch: 0,
    resumeThreadId,
    newChatKey: 0,
    newChatNonce: 0,
    threadModel: { model: "gpt-5", modelProvider: "openai" },
    state,
    setState,
    generationRef,
    activeThreadIdRef,
    upsertRecentThread: () => {},
    onReplaceEmptyThread,
    onBeforeLoadReset: () => {},
    setError,
    setThreadNotFound,
    setReadOnlyMode,
    setConnectionLost,
  });

  return (
    <div>
      <span data-testid="thread-id">{state.threadId ?? ""}</span>
      <span data-testid="read-only">{String(readOnly)}</span>
    </div>
  );
}

describe("empty draft thread recovery", () => {
  beforeEach(() => sessionStorage.clear());

  it("isEmptyDraftThread only matches threads without turns, preview or name", () => {
    expect(isEmptyDraftThread(makeThread("a"))).toBe(true);
    expect(isEmptyDraftThread(makeThread("b", { preview: "hello" }))).toBe(false);
    expect(isEmptyDraftThread(makeThread("c", { name: "重命名过" }))).toBe(false);
  });

  it("replaces an unrecoverable empty draft with a fresh writable thread instead of read-only", async () => {
    const { client, spies } = createClient();
    spies.resumeThread.mockRejectedValue(new Error("no rollout found"));
    spies.readThread.mockResolvedValue({ thread: makeThread("draft-a") });
    spies.startThread.mockResolvedValue({
      thread: makeThread("draft-fresh"),
      model: "gpt-5",
      modelProvider: "openai",
    });
    sessionStorage.setItem("codex-web-draft:draft-a", "半截草稿");
    const onReplace = vi.fn();

    const { getByTestId } = render(
      <Harness client={client} resumeThreadId="draft-a" onReplaceEmptyThread={onReplace} />,
    );

    await waitFor(() => expect(getByTestId("thread-id").textContent).toBe("draft-fresh"));
    expect(getByTestId("read-only").textContent).toBe("false");
    expect(onReplace).toHaveBeenCalledWith("draft-a", expect.objectContaining({ id: "draft-fresh" }));
    expect(spies.startThread).toHaveBeenCalledWith({ model: "gpt-5", modelProvider: "openai" });
    expect(sessionStorage.getItem("codex-web-draft:draft-a")).toBeNull();
    expect(sessionStorage.getItem("codex-web-draft:draft-fresh")).toBe("半截草稿");
  });

  it("keeps the read-only snapshot for recycled threads that have history", async () => {
    const { client, spies } = createClient();
    spies.resumeThread.mockRejectedValue(new Error("thread unloaded"));
    spies.readThread.mockResolvedValue({ thread: makeThread("old", { preview: "hello" }) });

    const { getByTestId } = render(<Harness client={client} resumeThreadId="old" />);

    await waitFor(() => expect(getByTestId("read-only").textContent).toBe("true"));
    expect(getByTestId("thread-id").textContent).toBe("old");
    expect(spies.startThread).not.toHaveBeenCalled();
  });
});
