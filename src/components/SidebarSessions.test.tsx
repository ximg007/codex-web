import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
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
] as unknown as Thread[];

vi.mock("@/contexts/CodexContext", () => ({
  useCodex: () => ({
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
  }),
}));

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
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));

    const renameInput = screen.getByRole("textbox", { name: "Rename conversation" });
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
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete..." }));

    expect(screen.getByRole("dialog", { name: "Delete conversation" })).toBeTruthy();
    expect(mockClient.deleteThread).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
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

    fireEvent.click(screen.getByRole("button", { name: "New section" }));
    const secInput = screen.getByRole("textbox", { name: "New section name" });
    fireEvent.change(secInput, { target: { value: "Quant" } });
    fireEvent.keyDown(secInput, { key: "Enter" });
    await waitFor(() => expect(mockCreateThreadSection).toHaveBeenCalledWith("Quant"));

    const sessionBtn = screen.getByText("Alpha Session").closest("button")!;
    fireEvent.contextMenu(sessionBtn, { clientX: 80, clientY: 120 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin conversation" }));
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

    expect(screen.getByLabelText("Unread activity")).toBeTruthy();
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

    const toggleBtn = screen.getByRole("button", { name: "Expand 2 child forks" });
    fireEvent.click(toggleBtn);
    expect(screen.getByText("Alpha Fork 1")).toBeTruthy();
    expect(screen.getByText("Alpha Fork 1.1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Collapse 2 child forks" }));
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
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete..." }));

    expect(screen.getByText(/子 Fork 分支/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Archive" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete tree (3)" }));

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
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete..." }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByText(/cannot delete thread with child forks/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Archive" })).toBeTruthy();

    // Surface active-writer lock explanation + Archive fallback
    mockClient.deleteThread.mockRejectedValueOnce(
      new Error("thread thread-beta-5678 already has an active writer"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(screen.getByText(/正被另一个 Codex 终端\/桌面端或标签页占用写入/)).toBeTruthy(),
    );
    expect(screen.getByRole("button", { name: "Archive" })).toBeTruthy();
  });
});
