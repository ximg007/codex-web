import { useState } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, act, fireEvent, waitFor } from "@testing-library/react";
import { useThreadQueue } from "./useThreadQueue";
import { createInitialThreadState, type ThreadViewState } from "@/lib/thread-reducer";
import type { CodexClient } from "@/lib/codex-client";

afterEach(() => {
  vi.useRealTimers();
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createQueueClient() {
  const notifHandlers = new Set<(method: string, params: unknown) => void>();
  const client = {
    listGatewayQueue: vi.fn(),
    enqueueGatewaySubmission: vi.fn().mockResolvedValue({ record: { id: "srv-1" } }),
    removeGatewayQueueItem: vi.fn().mockResolvedValue({ ok: true }),
    onNotification: vi.fn((cb: (method: string, params: unknown) => void) => {
      notifHandlers.add(cb);
      return () => notifHandlers.delete(cb);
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

describe("useThreadQueue state sync & race elimination", () => {
  it("debounces burst gateway queue notifications and ignores out-of-order stale responses", async () => {
    vi.useFakeTimers();
    const { client, spies, emitNotification } = createQueueClient();
    const firstResp = createDeferred<{ items: Array<Record<string, unknown>> }>();
    const secondResp = createDeferred<{ items: Array<Record<string, unknown>> }>();
    spies.listGatewayQueue
      .mockReturnValueOnce(firstResp.promise)
      .mockReturnValueOnce(secondResp.promise);

    function Harness() {
      const [state, setState] = useState<ThreadViewState>(() => ({
        ...createInitialThreadState(),
        threadId: "t-1",
      }));
      useThreadQueue({
        client,
        state,
        setState,
        readOnlyMode: false,
        sendOrSteerMessage: vi.fn().mockResolvedValue(true),
        syncDebounceMs: 40,
      });
      return (
        <div data-testid="queue">
          {state.queuedSubmissions.map((q) => `${q.id}:${q.displayText}`).join("|")}
        </div>
      );
    }

    const { getByTestId } = render(<Harness />);
    expect(spies.listGatewayQueue).toHaveBeenCalledTimes(1);

    // Burst 5 notifications inside debounce window -> should trigger only 1 extra RPC
    act(() => {
      for (let i = 0; i < 5; i++) {
        emitNotification("gateway/queueUpdated", { threadId: "t-1" });
      }
    });
    await act(async () => {
      vi.advanceTimersByTime(45);
    });
    expect(spies.listGatewayQueue).toHaveBeenCalledTimes(2);

    // Newer response resolves FIRST
    await act(async () => {
      secondResp.resolve({
        items: [{ id: "q-new", status: "pending", payload: { displayText: "fresh", input: [] }, createdAt: 200 }],
      });
      await Promise.resolve();
    });
    expect(getByTestId("queue").textContent).toBe("q-new:fresh");

    // Older slow response resolves AFTER -> MUST be ignored!
    await act(async () => {
      firstResp.resolve({
        items: [{ id: "q-old", status: "pending", payload: { displayText: "stale", input: [] }, createdAt: 100 }],
      });
      await Promise.resolve();
    });
    expect(getByTestId("queue").textContent).toBe("q-new:fresh");
  });

  it("dispatches next queued item atomically without clobbering concurrent streaming state", async () => {
    const sendMock = vi.fn().mockResolvedValue(true);
    let externalSetState!: React.Dispatch<React.SetStateAction<ThreadViewState>>;

    function Harness() {
      const [state, setState] = useState<ThreadViewState>(() => ({
        ...createInitialThreadState(),
        threadId: "t-atomic",
        turnActive: false,
        queuedSubmissions: [
          {
            id: "q-1",
            displayText: "follow-up",
            input: [{ type: "text", text: "follow-up", text_elements: [] }],
            createdAtMs: 100,
          },
        ],
      }));
      externalSetState = setState;
      const { handleDispatchNextQueued } = useThreadQueue({
        state,
        setState,
        readOnlyMode: false,
        sendOrSteerMessage: sendMock,
      });
      return (
        <div>
          <button type="button" onClick={() => void handleDispatchNextQueued()}>
            dispatch
          </button>
          <div data-testid="queue-len">{state.queuedSubmissions.length}</div>
          <div data-testid="stream-msg">{state.streamingMessages["m-live"] ?? ""}</div>
        </div>
      );
    }

    const { getByRole, getByTestId } = render(<Harness />);

    await act(async () => {
      // Concurrent streaming delta + queue dispatch in the same React batch
      externalSetState((prev) => ({
        ...prev,
        streamingMessages: { ...prev.streamingMessages, "m-live": "concurrent-delta" },
      }));
      fireEvent.click(getByRole("button", { name: "dispatch" }));
    });

    await waitFor(() => expect(getByTestId("queue-len").textContent).toBe("0"));
    expect(getByTestId("stream-msg").textContent).toBe("concurrent-delta");
    expect(sendMock).toHaveBeenCalledWith("follow-up", [
      { type: "text", text: "follow-up", text_elements: [] },
    ]);
  });
});
