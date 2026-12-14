import { StrictMode, useRef, useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, waitFor, act, fireEvent } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useThreadLifecycle } from "./useThreadLifecycle";
import { createInitialThreadState } from "@/lib/thread-reducer";
import { DEFAULT_NEW_THREAD_MODEL } from "@/lib/models";
import type { CodexClient, ConnectionState } from "@/lib/codex-client";
import type { Thread } from "@/lib/types";

function makeThread(id: string, turns: Thread["turns"] = []): Thread {
  return {
    id,
    sessionId: `sess-${id}`,
    forkedFromId: null,
    parentThreadId: null,
    preview: "hello",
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
    name: `Thread ${id}`,
    turns,
  };
}

function createMockClient() {
  const notifHandlers = new Set<(method: string, params: unknown) => void>();
  const reqHandlers = new Set<(method: string, id: string | number, params: unknown) => void>();

  const client = {
    resumeThread: vi.fn(),
    startThread: vi.fn(),
    readThread: vi.fn(),
    getThreadGoal: vi.fn().mockResolvedValue({ goal: null }),
    listThreadTurns: vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    unsubscribeThread: vi.fn().mockResolvedValue(undefined),
    onNotification: vi.fn((cb: (method: string, params: unknown) => void) => {
      notifHandlers.add(cb);
      return () => notifHandlers.delete(cb);
    }),
    onServerRequest: vi.fn((cb: (method: string, id: string | number, params: unknown) => void) => {
      reqHandlers.add(cb);
      return () => reqHandlers.delete(cb);
    }),
  };

  return {
    client: client as unknown as CodexClient,
    spies: client,
    emitNotification: (method: string, params: unknown) => {
      notifHandlers.forEach((cb) => cb(method, params));
    },
  };
}

const noop = () => {};

function Harness({
  client,
  initialized = true,
  isActive = true,
  connectionState = "open",
  reconnectEpoch = 0,
  resumeThreadId = null,
  newChatKey = 0,
  newChatNonce = 0,
  initialActiveThreadId = null,
}: {
  client: CodexClient;
  initialized?: boolean;
  isActive?: boolean;
  connectionState?: ConnectionState;
  reconnectEpoch?: number;
  resumeThreadId?: string | null;
  newChatKey?: number;
  newChatNonce?: number;
  initialActiveThreadId?: string | null;
}) {
  const [state, setState] = useState(() => createInitialThreadState());
  const [, setError] = useState<string | null>(null);
  const [, setThreadNotFound] = useState(false);
  const [, setReadOnlyMode] = useState(false);
  const [, setConnectionLost] = useState(false);
  const generationRef = useRef(0);
  const activeThreadIdRef = useRef<string | null>(initialActiveThreadId);
  if (state.threadId) {
    activeThreadIdRef.current = state.threadId;
  }

  useThreadLifecycle({
    client,
    initialized,
    isActive,
    connectionState,
    reconnectEpoch,
    resumeThreadId,
    newChatKey,
    newChatNonce,
    threadModel: { model: "gpt-5", modelProvider: "openai" },
    state,
    setState,
    generationRef,
    activeThreadIdRef,
    upsertRecentThread: noop,
    onBeforeLoadReset: noop,
    setError,
    setThreadNotFound,
    setReadOnlyMode,
    setConnectionLost,
  });

  return (
    <div>
      <span data-testid="thread-id">{state.threadId ?? ""}</span>
      <span data-testid="item-count">{state.items.length}</span>
    </div>
  );
}

describe("useThreadLifecycle", () => {
  it("never calls unsubscribeThread under StrictMode or when toggling menu visibility", async () => {
    const { client, spies, emitNotification } = createMockClient();
    spies.resumeThread.mockResolvedValue({
      thread: makeThread("thread-alpha"),
      model: "gpt-5",
      modelProvider: "openai",
    });

    const { rerender, getByTestId, unmount } = render(
      <StrictMode>
        <Harness client={client} resumeThreadId="thread-alpha" isActive={true} />
      </StrictMode>,
    );

    await waitFor(() => expect(getByTestId("thread-id").textContent).toBe("thread-alpha"));
    expect(spies.unsubscribeThread).not.toHaveBeenCalled();

    act(() => {
      emitNotification("item/started", {
        threadId: "thread-alpha",
        turnId: "turn-1",
        item: {
          type: "userMessage",
          id: "msg-1",
          content: [{ type: "text", text: "Hello across menu switch", text_elements: [] }],
        },
      });
    });
    expect(getByTestId("item-count").textContent).toBe("1");

    const resumeCallsBeforeSwitch = spies.resumeThread.mock.calls.length;

    // Switch away to another menu (e.g. /tools -> isActive=false, resumeThreadId=null)
    rerender(
      <StrictMode>
        <Harness client={client} resumeThreadId={null} isActive={false} />
      </StrictMode>,
    );
    expect(getByTestId("item-count").textContent).toBe("1");

    // Switch back to Chat with same thread
    rerender(
      <StrictMode>
        <Harness client={client} resumeThreadId="thread-alpha" isActive={true} />
      </StrictMode>,
    );

    expect(getByTestId("thread-id").textContent).toBe("thread-alpha");
    expect(getByTestId("item-count").textContent).toBe("1");
    expect(spies.resumeThread).toHaveBeenCalledTimes(resumeCallsBeforeSwitch);
    expect(spies.unsubscribeThread).not.toHaveBeenCalled();

    unmount();
    expect(spies.unsubscribeThread).not.toHaveBeenCalled();
  });

  it("re-subscribes via resumeThread on WebSocket reconnect", async () => {
    const { client, spies } = createMockClient();
    spies.resumeThread.mockResolvedValue({
      thread: makeThread("thread-reconnect"),
      model: "gpt-5",
      modelProvider: "openai",
    });

    const { rerender, getByTestId } = render(
      <Harness client={client} resumeThreadId="thread-reconnect" reconnectEpoch={0} />,
    );

    await waitFor(() => expect(getByTestId("thread-id").textContent).toBe("thread-reconnect"));
    expect(spies.resumeThread).toHaveBeenCalledTimes(1);

    rerender(<Harness client={client} resumeThreadId="thread-reconnect" reconnectEpoch={1} />);

    await waitFor(() => expect(spies.resumeThread).toHaveBeenCalledTimes(2));
    expect(spies.resumeThread).toHaveBeenLastCalledWith("thread-reconnect");
  });

  it("does not reload when URL syncs resumeThreadId after starting a new chat", async () => {
    const { client, spies } = createMockClient();
    spies.startThread.mockResolvedValue({
      thread: makeThread("thread-fresh"),
      model: "gpt-5",
      modelProvider: "openai",
    });

    const { rerender, getByTestId } = render(
      <Harness client={client} resumeThreadId={null} newChatNonce={12345} />,
    );

    await waitFor(() => expect(getByTestId("thread-id").textContent).toBe("thread-fresh"));
    expect(spies.startThread).toHaveBeenCalledTimes(1);

    // URL sync updates resumeThreadId to the newly started thread id and clears newChatNonce
    rerender(<Harness client={client} resumeThreadId="thread-fresh" newChatNonce={0} />);

    expect(spies.resumeThread).not.toHaveBeenCalled();
    expect(spies.startThread).toHaveBeenCalledTimes(1);
    expect(getByTestId("thread-id").textContent).toBe("thread-fresh");
  });

  it("switches to another Recent thread and starts New Chat without snapping URL back to previous thread", async () => {
    const { client, spies } = createMockClient();
    spies.resumeThread.mockImplementation(async (id: string) => ({
      thread: makeThread(id),
      model: "gpt-5",
      modelProvider: "openai",
    }));
    spies.startThread.mockResolvedValue({
      thread: makeThread("thread-brand-new"),
      model: "gpt-5",
      modelProvider: "openai",
    });

    function RouterChatHarness() {
      const navigate = useNavigate();
      const location = useLocation();
      const [searchParams] = useSearchParams();
      const resumeThreadId = searchParams.get("thread");
      const navState = location.state as { newChat?: number } | null;
      const newChatNonce = navState?.newChat ?? 0;
      const [state, setState] = useState(() => createInitialThreadState());
      const [, setError] = useState<string | null>(null);
      const [, setThreadNotFound] = useState(false);
      const [, setReadOnlyMode] = useState(false);
      const [, setConnectionLost] = useState(false);
      const generationRef = useRef(0);
      const activeThreadIdRef = useRef<string | null>(null);
      if (state.threadId) activeThreadIdRef.current = state.threadId;

      useThreadLifecycle({
        client,
        initialized: true,
        isActive: true,
        connectionState: "open",
        reconnectEpoch: 0,
        resumeThreadId,
        newChatKey: 0,
        newChatNonce,
        threadModel: { model: "gpt-5", modelProvider: "openai" },
        newThreadModel: { model: DEFAULT_NEW_THREAD_MODEL, modelProvider: "openai" },
        state,
        setState,
        generationRef,
        activeThreadIdRef,
        upsertRecentThread: noop,
        onBeforeLoadReset: noop,
        onSyncThreadUrl: (threadId) => {
          if (searchParams.get("thread") !== threadId || Boolean(navState?.newChat)) {
            navigate(`/chat?thread=${threadId}`, { replace: true, state: null });
          }
        },
        setError,
        setThreadNotFound,
        setReadOnlyMode,
        setConnectionLost,
      });

      return (
        <div>
          <span data-testid="active-thread">{state.threadId ?? ""}</span>
          <span data-testid="current-url">{`${location.pathname}${location.search}`}</span>
          <button onClick={() => navigate("/chat?thread=thread-older")}>Open Older</button>
          <button onClick={() => navigate("/chat", { state: { newChat: 99999 } })}>New Chat</button>
        </div>
      );
    }

    const { getByTestId, getByText } = render(
      <MemoryRouter initialEntries={["/chat?thread=thread-latest"]}>
        <RouterChatHarness />
      </MemoryRouter>,
    );

    await waitFor(() => expect(getByTestId("active-thread").textContent).toBe("thread-latest"));
    expect(getByTestId("current-url").textContent).toBe("/chat?thread=thread-latest");

    // Click an older thread in Recent sidebar -> must load thread-older, NOT snap back to thread-latest
    fireEvent.click(getByText("Open Older"));
    await waitFor(() => expect(getByTestId("active-thread").textContent).toBe("thread-older"));
    await waitFor(() => expect(getByTestId("current-url").textContent).toBe("/chat?thread=thread-older"));
    expect(spies.resumeThread).toHaveBeenCalledWith("thread-older");

    // Click New Chat -> must start a fresh thread and sync URL to it, NOT snap back to thread-older
    fireEvent.click(getByText("New Chat"));
    await waitFor(() => expect(getByTestId("active-thread").textContent).toBe("thread-brand-new"));
    await waitFor(() =>
      expect(getByTestId("current-url").textContent).toBe("/chat?thread=thread-brand-new"),
    );
    expect(spies.startThread).toHaveBeenCalledTimes(1);
    expect(spies.startThread).toHaveBeenCalledWith({
      model: DEFAULT_NEW_THREAD_MODEL,
      modelProvider: "openai",
    });
  });

  it("uses newThreadModel when falling back to startThread after active thread resume fails", async () => {
    const { client, spies } = createMockClient();
    spies.resumeThread.mockRejectedValue(new Error("missing"));
    spies.startThread.mockResolvedValue({
      thread: makeThread("thread-fallback"),
      model: DEFAULT_NEW_THREAD_MODEL,
      modelProvider: "openai",
    });

    function FallbackHarness() {
      const [state, setState] = useState(() => createInitialThreadState());
      const [, setError] = useState<string | null>(null);
      const [, setThreadNotFound] = useState(false);
      const [, setReadOnlyMode] = useState(false);
      const [, setConnectionLost] = useState(false);
      const generationRef = useRef(0);
      const activeThreadIdRef = useRef<string | null>("thread-gone");

      useThreadLifecycle({
        client,
        initialized: true,
        isActive: true,
        connectionState: "open",
        reconnectEpoch: 0,
        resumeThreadId: null,
        newChatKey: 0,
        newChatNonce: 0,
        threadModel: { model: "gpt-5", modelProvider: "openai" },
        newThreadModel: { model: DEFAULT_NEW_THREAD_MODEL, modelProvider: "openai" },
        state,
        setState,
        generationRef,
        activeThreadIdRef,
        upsertRecentThread: noop,
        onBeforeLoadReset: noop,
        setError,
        setThreadNotFound,
        setReadOnlyMode,
        setConnectionLost,
      });

      return <span data-testid="thread-id">{state.threadId ?? ""}</span>;
    }

    const { getByTestId } = render(<FallbackHarness />);
    await waitFor(() => expect(getByTestId("thread-id").textContent).toBe("thread-fallback"));
    expect(spies.startThread).toHaveBeenCalledWith({
      model: DEFAULT_NEW_THREAD_MODEL,
      modelProvider: "openai",
    });
  });

  it("hydrates turns via listThreadTurns when resumeThread returns metadata without turns", async () => {
    const { client, spies } = createMockClient();
    spies.resumeThread.mockResolvedValue({
      thread: makeThread("thread-paginated", []),
      model: "gpt-5",
      modelProvider: "openai",
      turnsBackwardsCursor: "cursor-latest",
    });
    spies.listThreadTurns.mockResolvedValue({
      data: [
        {
          id: "turn-2",
          status: "completed",
          itemsView: "full",
          items: [
            { type: "agentMessage", id: "msg-2", text: "second" },
          ],
        },
        {
          id: "turn-1",
          status: "completed",
          itemsView: "full",
          items: [
            {
              type: "userMessage",
              id: "msg-1",
              content: [{ type: "text", text: "first", text_elements: [] }],
            },
          ],
        },
      ],
      nextCursor: "cursor-older",
      backwardsCursor: "cursor-latest",
    });

    const { getByTestId } = render(
      <Harness client={client} resumeThreadId="thread-paginated" />,
    );

    await waitFor(() => expect(getByTestId("thread-id").textContent).toBe("thread-paginated"));
    await waitFor(() => expect(getByTestId("item-count").textContent).toBe("2"));
    expect(spies.listThreadTurns).toHaveBeenCalledWith("thread-paginated", {
      cursor: "cursor-latest",
      limit: 20,
      sortDirection: "desc",
      itemsView: "full",
    });
  });

  it("re-hydrates turns on external thread/reverted notifications", async () => {
    const { client, spies, emitNotification } = createMockClient();
    spies.resumeThread.mockResolvedValue({
      thread: makeThread("thread-rev", []),
      model: "gpt-5",
      modelProvider: "openai",
      turnsBackwardsCursor: "cur-2",
    });
    spies.readThread.mockResolvedValue({
      thread: makeThread("thread-rev", []),
    });
    spies.listThreadTurns
      .mockResolvedValueOnce({
        data: [
          {
            id: "turn-2",
            status: "completed",
            itemsView: "full",
            items: [{ type: "agentMessage", id: "m2", text: "second" }],
          },
          {
            id: "turn-1",
            status: "completed",
            itemsView: "full",
            items: [
              {
                type: "userMessage",
                id: "m1",
                content: [{ type: "text", text: "first", text_elements: [] }],
              },
            ],
          },
        ],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        data: [
          {
            id: "turn-1",
            status: "completed",
            itemsView: "full",
            items: [
              {
                type: "userMessage",
                id: "m1",
                content: [{ type: "text", text: "first", text_elements: [] }],
              },
            ],
          },
        ],
        nextCursor: null,
      });

    const { getByTestId } = render(<Harness client={client} resumeThreadId="thread-rev" />);
    await waitFor(() => expect(getByTestId("item-count").textContent).toBe("2"));

    act(() => {
      emitNotification("thread/reverted", { threadId: "thread-rev" });
    });

    await waitFor(() => expect(getByTestId("item-count").textContent).toBe("1"));
    expect(spies.readThread).toHaveBeenCalledWith("thread-rev", false);
  });

  it("batches high-frequency streaming deltas atomically and preserves FIFO order before item/completed", async () => {
    const { client, spies, emitNotification } = createMockClient();
    spies.resumeThread.mockResolvedValueOnce({ thread: makeThread("thread-stream") });

    let renderCount = 0;
    function StreamHarness() {
      renderCount += 1;
      const [state, setState] = useState(createInitialThreadState);
      const generationRef = useRef(0);
      const activeThreadIdRef = useRef<string | null>(null);
      const [, setError] = useState<string | null>(null);
      const [, setThreadNotFound] = useState(false);
      const [, setReadOnlyMode] = useState(false);
      const [, setConnectionLost] = useState(false);

      useThreadLifecycle({
        client,
        initialized: true,
        connectionState: "open",
        reconnectEpoch: 0,
        resumeThreadId: "thread-stream",
        newChatKey: 0,
        newChatNonce: 0,
        threadModel: { model: "", modelProvider: "" },
        state,
        setState,
        generationRef,
        activeThreadIdRef,
        upsertRecentThread: noop,
        onBeforeLoadReset: noop,
        setError,
        setThreadNotFound,
        setReadOnlyMode,
        setConnectionLost,
        deltaDebounceMs: 25,
        deltaMaxWaitMs: 60,
      });

      const liveText =
        state.streamingMessages["msg-1"] ??
        (state.items.find((i) => i.id === "msg-1" && i.type === "agentMessage") as { text?: string } | undefined)?.text ??
        "";
      return (
        <div>
          <div data-testid="tid">{state.threadId ?? ""}</div>
          <div data-testid="text">{liveText}</div>
        </div>
      );
    }

    const { getByTestId } = render(<StreamHarness />);
    await waitFor(() => expect(getByTestId("tid").textContent).toBe("thread-stream"));

    const rendersBeforeBurst = renderCount;
    act(() => {
      emitNotification("item/started", {
        threadId: "thread-stream",
        turnId: "turn-1",
        item: { type: "agentMessage", id: "msg-1", text: "" },
      });
      for (let i = 0; i < 60; i++) {
        emitNotification("item/agentMessage/delta", {
          threadId: "thread-stream",
          turnId: "turn-1",
          itemId: "msg-1",
          delta: `${i},`,
        });
      }
    });

    await waitFor(() => expect(getByTestId("text").textContent).toContain("59,"));
    // 60 deltas must coalesce into a tiny handful of renders, never 60 separate renders
    expect(renderCount - rendersBeforeBurst).toBeLessThan(8);

    // Now emit a trailing delta immediately followed by item/completed boundary
    act(() => {
      emitNotification("item/agentMessage/delta", {
        threadId: "thread-stream",
        turnId: "turn-1",
        itemId: "msg-1",
        delta: "END",
      });
      emitNotification("item/completed", {
        threadId: "thread-stream",
        turnId: "turn-1",
        item: {
          type: "agentMessage",
          id: "msg-1",
          text: "FINAL_COMPLETE",
        },
      });
    });

    expect(getByTestId("text").textContent).toBe("FINAL_COMPLETE");
  });

  it("discards pending deltas when switching threads so stale data never leaks", async () => {
    const { client, spies, emitNotification } = createMockClient();
    spies.resumeThread
      .mockResolvedValueOnce({ thread: makeThread("thread-a") })
      .mockResolvedValueOnce({ thread: makeThread("thread-b") });

    const { getByTestId, rerender } = render(
      <Harness client={client} resumeThreadId="thread-a" />,
    );
    await waitFor(() => expect(getByTestId("thread-id").textContent).toBe("thread-a"));

    act(() => {
      emitNotification("item/started", {
        threadId: "thread-a",
        turnId: "t1",
        item: { type: "agentMessage", id: "a-msg", text: "" },
      });
      emitNotification("item/agentMessage/delta", {
        threadId: "thread-a",
        turnId: "t1",
        itemId: "a-msg",
        delta: "stale-chunk",
      });
    });

    // Switch immediately before debounce timer flushes
    rerender(<Harness client={client} resumeThreadId="thread-b" />);
    await waitFor(() => expect(getByTestId("thread-id").textContent).toBe("thread-b"));
    expect(getByTestId("item-count").textContent).toBe("0");
  });
});
