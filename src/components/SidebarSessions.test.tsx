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

const SAMPLE_SECTIONS = [
  { id: "sec-pinned", name: "Pinned", appearance: null },
  { id: "sec-research", name: "Research", appearance: null },
];

const SAMPLE_THREADS = [
  {
    id: "thread-alpha-1234",
    name: "Alpha Session",
    preview: "Hello world",
    section: null,
    updatedAt: Math.floor(Date.now() / 1000) - 60,
    status: { type: "idle" },
  },
] as unknown as Thread[];

vi.mock("@/contexts/CodexContext", () => ({
  useCodex: () => ({
    client: mockClient,
    recentThreads: SAMPLE_THREADS,
    threadSections: SAMPLE_SECTIONS,
    threadsLoading: false,
    activeThreadId: "thread-alpha-1234",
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

    const sessionBtn = screen.getByText("Alpha Session").closest("button")!;
    fireEvent.contextMenu(sessionBtn, { clientX: 80, clientY: 120, shiftKey: true });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.contextMenu(sessionBtn, { clientX: 80, clientY: 120 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete..." }));

    expect(screen.getByRole("dialog", { name: "Delete conversation" })).toBeTruthy();
    expect(mockClient.deleteThread).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(mockClient.deleteThread).toHaveBeenCalledWith("thread-alpha-1234"),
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
});
