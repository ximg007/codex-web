import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CodexClient } from "./codex-client";

// ── Mock WebSocket ──────────────────────────────────────────────────────

type WsEventListener = ((event: unknown) => void) | null;

interface MockWebSocket {
  url: string;
  onopen: WsEventListener;
  onclose: WsEventListener;
  onerror: WsEventListener;
  onmessage: WsEventListener;
  readyState: number;
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  _open: () => void;
  _close: (code?: number, reason?: string) => void;
  _error: () => void;
  _message: (data: string) => void;
}

function createMockWebSocket(url: string): MockWebSocket {
  const ws: MockWebSocket = {
    url,
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,
    readyState: 0, // CONNECTING
    send: vi.fn(),
    close: vi.fn(() => {
      ws.readyState = 3; // CLOSED
      if (ws.onclose) ws.onclose({ code: 1000, reason: "", wasClean: true });
    }),
    _open: () => {
      ws.readyState = 1; // OPEN
      if (ws.onopen) ws.onopen({});
    },
    _close: (code = 1000, reason = "") => {
      ws.readyState = 3; // CLOSED
      if (ws.onclose) ws.onclose({ code, reason, wasClean: true });
    },
    _error: () => {
      ws.readyState = 3; // CLOSED
      if (ws.onerror) ws.onerror({});
    },
    _message: (data: string) => {
      if (ws.onmessage) ws.onmessage({ data });
    },
  };
  return ws;
}

let mockWs: MockWebSocket | null = null;

function completeHandshake() {
  if (!mockWs) throw new Error("mockWs not created");
  // The client automatically sends initialize request on open
  const initCall = mockWs.send.mock.calls.find(
    (call) => JSON.parse(call[0]).method === "initialize",
  );
  if (!initCall) throw new Error("initialize request not sent");
  const initReq = JSON.parse(initCall[0]);
  mockWs._message(
    JSON.stringify({
      jsonrpc: "2.0",
      id: initReq.id,
      result: {
        userAgent: "test/0.1.0",
        codexHome: "/test",
        platformFamily: "unix",
        platformOs: "linux",
      },
    }),
  );
}

beforeEach(() => {
  mockWs = null;
  vi.useFakeTimers();

  // Mock global WebSocket with a constructible function
  vi.stubGlobal(
    "WebSocket",
    function MockWebSocketConstructor(this: MockWebSocket, url: string) {
      mockWs = createMockWebSocket(url);
      return mockWs;
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  mockWs = null;
});

// ── Tests ────────────────────────────────────────────────────────────────

describe("CodexClient", () => {
  describe("connect", () => {
    it("resolves when WebSocket opens", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();

      // Simulate successful open
      mockWs!._open();
      completeHandshake();

      await expect(connectPromise).resolves.toBeUndefined();
      expect(client.connectionState).toBe("open");
      expect(client.isInitialized).toBe(true);
    });

    it("rejects with error on WebSocket error event", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();

      mockWs!._error();

      await expect(connectPromise).rejects.toThrow("WebSocket connection failed");
    });

    it("returns early if already connected", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      // Connect again
      const p2 = client.connect();
      // Should resolve immediately without creating a new WebSocket
      await expect(p2).resolves.toBeUndefined();
    });
  });

  describe("request/response cycle", () => {
    it("sends a JSON-RPC request and resolves with the response", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      const resultPromise = client.request("test/method", { foo: "bar" });

      // Check the sent message (after handshake)
      const calls = mockWs!.send.mock.calls.map((c) => JSON.parse(c[0]));
      const sent = calls.find((c) => c.method === "test/method");
      expect(sent).toBeDefined();
      expect(sent.jsonrpc).toBe("2.0");
      expect(sent.params).toEqual({ foo: "bar" });
      expect(sent.id).toBeDefined();

      // Respond
      mockWs!._message(
        JSON.stringify({ jsonrpc: "2.0", id: sent.id, result: { ok: true } }),
      );

      await expect(resultPromise).resolves.toEqual({ ok: true });
    });

    it("rejects on error response", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      const resultPromise = client.request("test/method");
      const calls = mockWs!.send.mock.calls.map((c) => JSON.parse(c[0]));
      const sent = calls.find((c) => c.method === "test/method");

      mockWs!._message(
        JSON.stringify({ jsonrpc: "2.0", id: sent!.id, error: { code: -1, message: "Something went wrong" } }),
      );

      await expect(resultPromise).rejects.toThrow("Something went wrong");
    });

    it("rejects with 'Not connected' if not connected", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      await expect(client.request("test/method")).rejects.toThrow("Not connected");
    });
  });

  describe("notifications", () => {
    it("receives server notifications", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      const handler = vi.fn();
      client.onNotification(handler);

      mockWs!._message(
        JSON.stringify({ jsonrpc: "2.0", method: "item/started", params: { id: "abc" } }),
      );

      expect(handler).toHaveBeenCalledWith("item/started", { id: "abc" });
    });

    it("can unsubscribe from notifications", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      const handler = vi.fn();
      const unsub = client.onNotification(handler);
      unsub();

      mockWs!._message(
        JSON.stringify({ jsonrpc: "2.0", method: "item/started", params: {} }),
      );

      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe("server requests", () => {
    it("handles server requests (approval prompts)", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      const handler = vi.fn();
      client.onServerRequest(handler);

      mockWs!._message(
        JSON.stringify({ jsonrpc: "2.0", method: "execCommandApproval", id: 42, params: { command: "rm -rf /" } }),
      );

      expect(handler).toHaveBeenCalledWith("execCommandApproval", 42, { command: "rm -rf /" });
    });
  });

  describe("respondToServer", () => {
    it("sends a response for a server request", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      client.respondToServer(42, { decision: "accept" });

      expect(mockWs!.send).toHaveBeenCalledWith(
        JSON.stringify({ jsonrpc: "2.0", id: 42, result: { decision: "accept" } }),
      );
    });
  });

  describe("v2 protocol methods", () => {
    it("sends thread/resume, turn/interrupt with turnId, turn/steer, and model/list", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      const resumePromise = client.resumeThread("thread-abc", { excludeTurns: undefined });
      const forkPromise = client.forkThread("thread-abc");
      const readPromise = client.readThread("thread-abc");
      const steerPromise = client.steerTurn("thread-abc", "turn-1", "pivot now");
      const interruptPromise = client.interruptTurn("thread-abc", "turn-1");
      const modelsPromise = client.listModels();

      const sentRequests = mockWs!.send.mock.calls.map((call) => JSON.parse(call[0]));
      const resumeReq = sentRequests.find((entry) => entry.method === "thread/resume");
      const forkReq = sentRequests.find((entry) => entry.method === "thread/fork");
      const readReq = sentRequests.find((entry) => entry.method === "thread/read");
      const steerReq = sentRequests.find((entry) => entry.method === "turn/steer");
      const interruptReq = sentRequests.find((entry) => entry.method === "turn/interrupt");
      const modelsReq = sentRequests.find((entry) => entry.method === "model/list");

      expect(resumeReq?.params).toEqual({ threadId: "thread-abc", excludeTurns: true });
      expect(forkReq?.params).toEqual({ threadId: "thread-abc", lastTurnId: null, excludeTurns: true });
      expect(readReq?.params).toEqual({ threadId: "thread-abc", includeTurns: false });
      expect(steerReq?.params).toEqual({
        threadId: "thread-abc",
        expectedTurnId: "turn-1",
        input: [{ type: "text", text: "pivot now", text_elements: [] }],
      });
      expect(interruptReq?.params).toEqual({ threadId: "thread-abc", turnId: "turn-1" });
      expect(modelsReq?.params).toEqual({ includeHidden: false });

      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: resumeReq.id, result: { thread: { id: "thread-abc" } } }));
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: forkReq.id, result: { thread: { id: "thread-fork" } } }));
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: readReq.id, result: { thread: { id: "thread-abc" } } }));
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: steerReq.id, result: { turnId: "turn-1" } }));
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: interruptReq.id, result: {} }));
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: modelsReq.id, result: { data: [], nextCursor: null } }));

      await expect(resumePromise).resolves.toMatchObject({ thread: { id: "thread-abc" } });
      await expect(forkPromise).resolves.toMatchObject({ thread: { id: "thread-fork" } });
      await expect(readPromise).resolves.toMatchObject({ thread: { id: "thread-abc" } });
      await expect(steerPromise).resolves.toEqual({ turnId: "turn-1" });
      await expect(interruptPromise).resolves.toBeUndefined();
      await expect(modelsPromise).resolves.toEqual({ data: [], nextCursor: null });
    });

    it("sends the service tier on turn/start when Fast mode is selected", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      const turnPromise = client.startTurn("thread-abc", "hello", { serviceTier: "priority" });
      const sentRequests = mockWs!.send.mock.calls.map((call) => JSON.parse(call[0]));
      const turnReq = sentRequests.find((entry) => entry.method === "turn/start");
      expect(turnReq?.params.serviceTier).toBe("priority");
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: turnReq.id, result: { turn: { id: "turn-1" } } }));
      await expect(turnPromise).resolves.toMatchObject({ turn: { id: "turn-1" } });
    });

    it("resets initialized flag when WebSocket closes unexpectedly", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const initStates: boolean[] = [];
      client.onInitialized((_info, initialized) => initStates.push(initialized));

      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      expect(client.isInitialized).toBe(true);
      mockWs!._close(1006, "dropped");
      expect(client.isInitialized).toBe(false);
      expect(initStates).toContain(true);
      expect(initStates[initStates.length - 1]).toBe(false);
    });
  });

  describe("notify", () => {
    it("sends a JSON-RPC notification without id", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      client.notify("initialized", {});

      const calls = mockWs!.send.mock.calls.map((c) => JSON.parse(c[0]));
      const initializedCall = calls.find((c) => c.method === "initialized" && !("id" in c));
      expect(initializedCall).toBeDefined();
      expect(initializedCall).toEqual({ jsonrpc: "2.0", method: "initialized", params: {} });
    });
  });

  describe("connectionState", () => {
    it("starts as closed", () => {
      const client = new CodexClient("ws://test:1234/ws");
      expect(client.connectionState).toBe("closed");
    });

    it("tracks state changes", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const states: string[] = [];
      client.onStatus((s) => states.push(s));

      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      expect(states).toContain("connecting");
      expect(states).toContain("open");
    });

    it("tracks error state", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const states: string[] = [];
      client.onStatus((s) => states.push(s));

      const connectPromise = client.connect();
      mockWs!._error();
      await expect(connectPromise).rejects.toThrow();

      expect(states).toContain("connecting");
      expect(states).toContain("error");
    });
  });

  describe("extended v2 protocol helpers", () => {
    it("sends skills, MCP, fuzzyFileSearch, revertThread, and startReview RPCs with expected params", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      completeHandshake();
      await connectPromise;

      const skillsPromise = client.listSkills(["/repo"], true);
      const lastSent = () =>
        JSON.parse(mockWs!.send.mock.calls[mockWs!.send.mock.calls.length - 1][0]);

      let req = lastSent();
      expect(req.method).toBe("skills/list");
      expect(req.params).toEqual({ cwds: ["/repo"], forceReload: true });
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { data: [] } }));
      await expect(skillsPromise).resolves.toEqual({ data: [] });

      const togglePromise = client.writeSkillConfig({ path: "/skills/a", enabled: false });
      req = lastSent();
      expect(req.method).toBe("skills/config/write");
      expect(req.params).toEqual({ path: "/skills/a", enabled: false });
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} }));
      await togglePromise;

      const mcpPromise = client.listMcpServers("thread-1");
      req = lastSent();
      expect(req.method).toBe("mcpServerStatus/list");
      expect(req.params).toEqual({ threadId: "thread-1" });
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { data: [], nextCursor: null } }));
      await mcpPromise;

      const searchPromise = client.fuzzyFileSearch("App", ["/repo"]);
      req = lastSent();
      expect(req.method).toBe("fuzzyFileSearch");
      expect(req.params).toEqual({ query: "App", roots: ["/repo"], cancellationToken: null });
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { files: [] } }));
      await searchPromise;

      const revertPromise = client.revertThread("thread-1", "turn-2");
      req = lastSent();
      expect(req.method).toBe("thread/revert");
      expect(req.params).toEqual({ threadId: "thread-1", beforeTurnId: "turn-2" });
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { thread: { id: "thread-1" } } }));
      await revertPromise;

      const reviewPromise = client.startReview("thread-1", { type: "uncommittedChanges" });
      req = lastSent();
      expect(req.method).toBe("review/start");
      expect(req.params).toEqual({ threadId: "thread-1", target: { type: "uncommittedChanges" } });
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { turn: { id: "turn-r" }, reviewThreadId: "thread-1" } }));
      await reviewPromise;

      const goalPromise = client.setThreadGoal("thread-1", {
        objective: "Ship P1",
        status: "active",
        tokenBudget: 64000,
      });
      req = lastSent();
      expect(req.method).toBe("thread/goal/set");
      expect(req.params).toEqual({
        threadId: "thread-1",
        origin: "user",
        objective: "Ship P1",
        status: "active",
        tokenBudget: 64000,
      });
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { goal: { threadId: "thread-1", objective: "Ship P1", status: "active", tokenBudget: 64000, tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1 } } }));
      await goalPromise;

      const shellPromise = client.runThreadShellCommand("thread-1", "pwd", 5000);
      req = lastSent();
      expect(req.method).toBe("thread/shellCommand");
      expect(req.params).toEqual({ threadId: "thread-1", command: "pwd", timeoutMs: 5000 });
      mockWs!._message(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} }));
      await shellPromise;

      const turnsPromise = client.listThreadTurns("thread-1", { cursor: "cur-1", limit: 15 });
      req = lastSent();
      expect(req.method).toBe("thread/turns/list");
      expect(req.params).toEqual({
        threadId: "thread-1",
        cursor: "cur-1",
        limit: 15,
        sortDirection: "desc",
        itemsView: "full",
      });
      mockWs!._message(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: { data: [], nextCursor: null, backwardsCursor: null },
        }),
      );
      await turnsPromise;

      const diffPromise = client.gitDiffToRemote("/repo");
      req = lastSent();
      expect(req.method).toBe("gitDiffToRemote");
      expect(req.params).toEqual({ cwd: "/repo" });
      mockWs!._message(
        JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { sha: "abc1234", diff: "" } }),
      );
      await expect(diffPromise).resolves.toEqual({ sha: "abc1234", diff: "" });

      const summaryPromise = client.getConversationSummary("thread-1");
      req = lastSent();
      expect(req.method).toBe("getConversationSummary");
      expect(req.params).toEqual({ conversationId: "thread-1" });
      mockWs!._message(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: { summary: { conversationId: "thread-1", preview: "Hi", cliVersion: "0.177" } },
        }),
      );
      await summaryPromise;
    });

    it("negotiates experimentalApi + optOutNotificationMethods and closes stale sockets on failed liveness probe", async () => {
      const client = new CodexClient("ws://test:1234/ws");
      const connectPromise = client.connect();
      mockWs!._open();
      const initReq = JSON.parse(mockWs!.send.mock.calls[0][0]);
      expect(initReq.method).toBe("initialize");
      expect(initReq.params.capabilities).toEqual({
        experimentalApi: true,
        requestAttestation: false,
        optOutNotificationMethods: [
          "rawResponseItem/completed",
          "rawResponse/completed",
          "hook/started",
          "hook/completed",
        ],
      });
      completeHandshake();
      await connectPromise;

      const probePromise = client.verifyAliveOrReconnect();
      const probeReq = JSON.parse(mockWs!.send.mock.calls[mockWs!.send.mock.calls.length - 1][0]);
      expect(probeReq.method).toBe("thread/loaded/list");
      mockWs!._message(
        JSON.stringify({ jsonrpc: "2.0", id: probeReq.id, error: { code: -32000, message: "stale" } }),
      );
      await expect(probePromise).resolves.toBe(false);
      expect(mockWs!.close).toHaveBeenCalled();
    });
  });
});
