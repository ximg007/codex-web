import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { within as withinEl } from "@testing-library/react";
import { resetBotIndexStoreForTests } from "@/components/useBotIndex";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { SidebarSessions } from "./SidebarSessions";
import type { Thread } from "@/lib/types";

const mockClient = {
  setThreadName: vi.fn().mockResolvedValue(undefined),
  forkThread: vi.fn().mockResolvedValue({
    thread: { id: "forked-1", name: "Forked", preview: "", updatedAt: 200 },
  }),
  archiveThread: vi.fn().mockResolvedValue(undefined),
  deleteThread: vi.fn().mockResolvedValue(undefined),
};

const mockTouchRecentThread = vi.fn();
const mockUpsertRecentThread = vi.fn();
const mockRefreshRecentThreads = vi.fn().mockResolvedValue(undefined);
const mockCreateThreadSection = vi.fn().mockResolvedValue({
  id: "sec-work",
  name: "Work",
  appearance: null,
});
const mockDeleteThreadSection = vi.fn().mockResolvedValue(undefined);
const mockMoveThreadToSection = vi.fn().mockResolvedValue(undefined);
const mockMarkThreadRead = vi.fn();

const SAMPLE_SECTIONS = [
  { id: "sec-pinned", name: "Pinned", appearance: null },
  { id: "sec-research", name: "Research", appearance: null },
];

const SAMPLE_THREADS = [
  {
    id: "thread-alpha-1234",
    name: "Alpha Session",
    preview: "Hello world",
    forkedFromId: null,
    section: null,
    updatedAt: Math.floor(Date.now() / 1000) - 60,
    status: { type: "idle" },
  },
  {
    id: "thread-beta-5678",
    name: "Beta Unread",
    preview: "New CLI update",
    forkedFromId: null,
    section: null,
    updatedAt: Math.floor(Date.now() / 1000) - 30,
    status: { type: "idle" },
  },
  {
    id: "thread-alpha-fork-1",
    name: "Alpha Fork 1",
    preview: "Child branch 1",
    forkedFromId: "thread-alpha-1234",
    section: null,
    updatedAt: Math.floor(Date.now() / 1000) - 20,
    status: { type: "idle" },
  },
  {
    id: "thread-alpha-fork-2",
    name: "Alpha Fork 1.1",
    preview: "Grandchild branch",
    forkedFromId: "thread-alpha-fork-1",
    section: null,
    updatedAt: Math.floor(Date.now() / 1000) - 10,
    status: { type: "idle" },
  },
  {
    id: "thread-bot-rules",
    name: null,
    preview: "【会话规则】以下是本会话的角色设定与工作规则，整个会话都要遵守。\n\n<persona>\n虚构人设\n</persona>\n帮我规划杭州两日游",
    forkedFromId: null,
    section: null,
    updatedAt: Math.floor(Date.now() / 1000) - 5,
    status: { type: "idle" },
  },
] as unknown as Thread[];

vi.mock("@/contexts/CodexContext", () => {
  const getValue = () => ({
    client: mockClient,
    recentThreads: SAMPLE_THREADS,
    threadSections: SAMPLE_SECTIONS,
    unreadThreadIds: new Set(["thread-beta-5678"]),
    threadsLoading: false,
    activeThreadId: "thread-alpha-1234",
    markThreadRead: mockMarkThreadRead,
    upsertRecentThread: mockUpsertRecentThread,
    touchRecentThread: mockTouchRecentThread,
    refreshRecentThreads: mockRefreshRecentThreads,
    createThreadSection: mockCreateThreadSection,
    deleteThreadSection: mockDeleteThreadSection,
    moveThreadToSection: mockMoveThreadToSection,
  });
  return {
    useCodex: getValue,
    useCodexActions: getValue,
    useCodexThreads: getValue,
    useCodexActiveThread: getValue,
  };
});

describe("SidebarSessions context menu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens context menu on right-click and supports inline rename", async () => {
    render(
      <MemoryRouter initialEntries={["/chat?thread=thread-alpha-1234"]}>
        <SidebarSessions collapsed={false} />
      </MemoryRouter>,
    );

    const sessionBtn = screen.getByText("Alpha Session").closest("button")!;
    fireEvent.contextMenu(sessionBtn, { clientX: 80, clientY: 120 });

    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));

    const renameInput = screen.getByRole("textbox", { name: "重命名对话" });
    fireEvent.change(renameInput, { target: { value: "Renamed Session" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });

    await waitFor(() =>
      expect(mockClient.setThreadName).toHaveBeenCalledWith("thread-alpha-1234", "Renamed Session"),
    );
    expect(mockTouchRecentThread).toHaveBeenCalledWith("thread-alpha-1234", {
      name: "Renamed Session",
    });
  });

  it("preserves native menu on Shift+Right-click and requires confirmation before delete", async () => {
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <SidebarSessions collapsed={false} />
      </MemoryRouter>,
    );

    const sessionBtn = screen.getByText("Beta Unread").closest("button")!;
    fireEvent.contextMenu(sessionBtn, { clientX: 80, clientY: 120, shiftKey: true });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.contextMenu(sessionBtn, { clientX: 80, clientY: 120 });
    fireEvent.click(screen.getByRole("menuitem", { name: "删除..." }));

    expect(screen.getByRole("dialog", { name: "删除对话" })).toBeTruthy();
    expect(mockClient.deleteThread).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() =>
      expect(mockClient.deleteThread).toHaveBeenCalledWith("thread-beta-5678"),
    );
  });

  it("creates server sections and moves sessions into sections via right-click", async () => {
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <SidebarSessions collapsed={false} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "新建分组" }));
    const secInput = screen.getByRole("textbox", { name: "新分组名称" });
    fireEvent.change(secInput, { target: { value: "Quant" } });
    fireEvent.keyDown(secInput, { key: "Enter" });
    await waitFor(() => expect(mockCreateThreadSection).toHaveBeenCalledWith("Quant"));

    const sessionBtn = screen.getByText("Alpha Session").closest("button")!;
    fireEvent.contextMenu(sessionBtn, { clientX: 80, clientY: 120 });
    fireEvent.click(screen.getByRole("menuitem", { name: "置顶对话" }));
    await waitFor(() =>
      expect(mockMoveThreadToSection).toHaveBeenCalledWith("thread-alpha-1234", "sec-pinned"),
    );
  });

  it("renders unread indicator from thread/readState/changed and clears it on click", () => {
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <SidebarSessions collapsed={false} />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText("有未读消息")).toBeTruthy();
    fireEvent.click(screen.getByText("Beta Unread").closest("button")!);
    expect(mockMarkThreadRead).toHaveBeenCalledWith("thread-beta-5678");
  });

  it("collapses child forks under their main thread and expands/collapses on click", () => {
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <SidebarSessions collapsed={false} />
      </MemoryRouter>,
    );

    // Child forks are collapsed by default when main root is active
    expect(screen.queryByText("Alpha Fork 1")).toBeNull();
    expect(screen.queryByText("Alpha Fork 1.1")).toBeNull();

    const toggleBtn = screen.getByRole("button", { name: "展开 2 个子分支" });
    fireEvent.click(toggleBtn);
    expect(screen.getByText("Alpha Fork 1")).toBeTruthy();
    expect(screen.getByText("Alpha Fork 1.1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "收起 2 个子分支" }));
    expect(screen.queryByText("Alpha Fork 1")).toBeNull();
  });

  it("deletes parent thread with child forks in strict child->parent order and shows explicit errors on failure", async () => {
    const deleteOrder: string[] = [];
    mockClient.deleteThread.mockImplementation(async (id: string) => {
      deleteOrder.push(id);
    });

    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <SidebarSessions collapsed={false} />
      </MemoryRouter>,
    );

    const rootBtn = screen.getByText("Alpha Session").closest("button")!;
    fireEvent.contextMenu(rootBtn, { clientX: 80, clientY: 120 });
    fireEvent.click(screen.getByRole("menuitem", { name: "删除..." }));

    expect(screen.getByText(/子 Fork 分支/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "归档" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "删除分支树 (3)" }));

    await waitFor(() =>
      expect(deleteOrder).toEqual([
        "thread-alpha-fork-2",
        "thread-alpha-fork-1",
        "thread-alpha-1234",
      ]),
    );

    // Surface explicit error alert + Archive fallback when server rejects deletion
    mockClient.deleteThread.mockRejectedValueOnce(new Error("cannot delete thread with child forks"));
    const betaBtn = screen.getByText("Beta Unread").closest("button")!;
    fireEvent.contextMenu(betaBtn, { clientX: 80, clientY: 120 });
    fireEvent.click(screen.getByRole("menuitem", { name: "删除..." }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByText(/cannot delete thread with child forks/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "归档" })).toBeTruthy();

    // Surface active-writer lock explanation + Archive fallback
    mockClient.deleteThread.mockRejectedValueOnce(
      new Error("thread thread-beta-5678 already has an active writer"),
    );
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() =>
      expect(screen.getByText(/正被另一个 Codex 终端\/桌面端或标签页占用写入/)).toBeTruthy(),
    );
    expect(screen.getByRole("button", { name: "归档" })).toBeTruthy();
  });

  it("keeps the bottom see-all sessions entry in expanded and collapsed modes with active state", () => {
    function LocationDisplay() {
      const { pathname } = useLocation();
      return <div data-testid="location-path">{pathname}</div>;
    }

    const { unmount } = render(
      <MemoryRouter initialEntries={["/chat"]}>
        <SidebarSessions collapsed={false} />
        <LocationDisplay />
      </MemoryRouter>,
    );

    const seeAllBtn = screen.getByRole("button", { name: "查看全部会话" });
    expect(seeAllBtn.getAttribute("aria-current")).toBeNull();
    fireEvent.click(seeAllBtn);
    expect(screen.getByTestId("location-path").textContent).toBe("/sessions");
    expect(seeAllBtn.getAttribute("aria-current")).toBe("page");
    unmount();

    render(
      <MemoryRouter initialEntries={["/sessions"]}>
        <SidebarSessions collapsed={true} />
      </MemoryRouter>,
    );

    const collapsedSeeAllBtn = screen.getByRole("button", { name: "查看全部会话" });
    expect(collapsedSeeAllBtn.getAttribute("aria-current")).toBe("page");
  });
});

describe("SidebarSessions bot tags (T8)", () => {
  beforeEach(() => {
    resetBotIndexStoreForTests();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve({
          ok: true,
          status: 200,
          text: () =>
            Promise.resolve(
              JSON.stringify(
                url === "/api/gateway/bots/index"
                  ? { rootExists: true, bots: [{ id: "demo-bot", name: "示例 bot", automations: [] }], errors: [], threadCounts: { "demo-bot": 1 } }
                  : url === "/api/gateway/bots/threads"
                    ? { threads: [{ threadId: "thread-beta-5678", botId: "demo-bot", createdAt: 1, blocked: false }] }
                    : {},
              ),
            ),
        }),
      ),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("tags bot sessions with the bot name and leaves other sessions alone", async () => {
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <SidebarSessions collapsed={false} />
      </MemoryRouter>,
    );
    const beta = screen.getByText("Beta Unread").closest("button")!;
    await waitFor(() => expect(withinEl(beta).getByText("示例 bot")).toBeTruthy());
    const alpha = screen.getByText("Alpha Session").closest("button")!;
    expect(withinEl(alpha).queryByText("示例 bot")).toBeNull();
  });
});

describe("SidebarSessions bot session titles", () => {
  it("hides the first-turn session rules from untitled bot sessions", () => {
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <SidebarSessions collapsed={false} />
      </MemoryRouter>,
    );
    expect(screen.getByText("帮我规划杭州两日游")).toBeTruthy();
    expect(screen.queryByText(/会话规则/)).toBeNull();
    expect(screen.queryByText(/虚构人设/)).toBeNull();
  });
});
