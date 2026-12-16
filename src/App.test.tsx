import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import App from "./App";

vi.mock("@/contexts/CodexContext", () => {
  const value = {
    client: {},
    connectionState: "open",
    serverInfo: { platformFamily: "unix", platformOs: "macos" },
    rateLimits: { rateLimits: { primary: { usedPercent: 0 } } },
    mcpServers: [{ name: "ai-memory", runtimeStatus: "connected" }],
    recentThreads: [],
    threadSections: [],
    unreadThreadIds: new Set<string>(),
    threadsLoading: false,
    activeThreadId: null,
    markThreadRead: vi.fn(),
    upsertRecentThread: vi.fn(),
    touchRecentThread: vi.fn(),
    refreshRecentThreads: vi.fn(),
    createThreadSection: vi.fn(),
    deleteThreadSection: vi.fn(),
    moveThreadToSection: vi.fn(),
  };
  return {
    CodexProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useCodex: () => value,
    useCodexActions: () => value,
    useCodexRuntime: () => value,
    useCodexRateLimits: () => value,
    useCodexThreads: () => value,
    useCodexActiveThread: () => value,
  };
});

vi.mock("@/pages/ChatPage", () => ({
  default: () => <div data-testid="chat-page">Chat Page</div>,
}));

vi.mock("@/pages/SessionsPage", () => ({
  default: () => <div data-testid="sessions-page">Sessions Page</div>,
}));

describe("App sidebar navigation", () => {
  it("removes the top Sessions nav link while keeping bottom see-all sessions navigation", async () => {
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <App />
      </MemoryRouter>,
    );

    const nav = screen.getByRole("navigation");
    expect(within(nav).queryByRole("link", { name: "会话" })).toBeNull();
    expect(within(nav).getByRole("link", { name: "对话" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "配置" })).toBeTruthy();
    // 自动化 is a disclosure button (toggles its sub-menu), not a link.
    expect(within(nav).queryByRole("link", { name: "自动化" })).toBeNull();
    expect(within(nav).getByRole("button", { name: "自动化" }).getAttribute("aria-expanded")).toBe("false");

    const seeAllBtn = screen.getByRole("button", { name: "查看全部会话" });
    expect(seeAllBtn.getAttribute("aria-current")).toBeNull();

    fireEvent.click(seeAllBtn);
    await waitFor(() => expect(screen.getByTestId("sessions-page")).toBeTruthy());
    expect(seeAllBtn.getAttribute("aria-current")).toBe("page");

    expect(screen.getByText("已连接")).toBeTruthy();
    expect(screen.getByText("unix macos · MCP 1/1")).toBeTruthy();
  });
});
