import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import MemoryPage from "./MemoryPage";

vi.mock("@/contexts/CodexContext", () => {
  const value = { activeThreadId: "thread-active-123" };
  return {
    useCodex: () => value,
    useCodexActiveThread: () => value,
  };
});

describe("MemoryPage (/memory)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mockJson(data: unknown, status = 200) {
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(JSON.stringify(data)),
      json: () => Promise.resolve(data),
    });
  }

  it("lists ai-memory recent pages, previews full body, and injects into active thread", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method || "GET";
      if (url === "/api/gateway/memory/status") {
        return mockJson({ available: true, workspace: "default", project: "adisonlau" });
      }
      if (url.startsWith("/api/gateway/memory/recent")) {
        return mockJson({
          available: true,
          hits: [{ path: "decisions/gateway.md", title: "网关架构决策", snippet: "采用单权威网关模式" }],
        });
      }
      if (url.startsWith("/api/gateway/memory/page")) {
        return mockJson({
          available: true,
          page: { path: "decisions/gateway.md", title: "网关架构决策", body: "# 决策\n单权威网关 + WAL" },
        });
      }
      if (url === "/api/gateway/memory/inject" && method === "POST") {
        return mockJson({
          injected: true,
          threadId: "thread-active-123",
          path: "decisions/gateway.md",
          title: "网关架构决策",
          chars: 120,
        });
      }
      return mockJson({});
    });

    render(<MemoryPage />);

    await waitFor(() => {
      expect(screen.getByText("网关架构决策")).toBeInTheDocument();
      expect(screen.getByText("ai-memory 在线")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("网关架构决策"));
    await waitFor(() => {
      expect(screen.getByText(/单权威网关 \+ WAL/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "一键注入当前对话" }));
    await waitFor(() => {
      expect(screen.getByText(/已将「网关架构决策」.*精准注入当前会话上下文/)).toBeInTheDocument();
    });
  });
});
