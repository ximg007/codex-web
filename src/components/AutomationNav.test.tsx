import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { AutomationNav } from "./AutomationNav";
import { resetBotIndexStoreForTests } from "./useBotIndex";

const ctx = vi.hoisted(() => ({ unread: new Set<string>(["t-b2"]) }));
vi.mock("@/contexts/CodexContext", () => ({
  useCodexThreads: () => ({ unreadThreadIds: ctx.unread }),
}));

// Fictional bots only.
const INDEX = {
  rootExists: true,
  bots: [
    {
      id: "b1",
      name: "示例甲",
      automations: [
        {
          key: "daily",
          name: "日报",
          triggerId: "bot:b1:daily",
          enabled: true,
          nextRunAt: null,
          lastRunAt: null,
          lastResult: { status: "fail", reason: "x", at: 1, runId: "r1", threadId: "t-b1", quiet: false },
        },
      ],
    },
    { id: "b2", name: "示例乙", automations: [] },
    {
      id: "b3",
      name: "示例丙",
      automations: [
        { key: "w", name: "周报", triggerId: "bot:b3:w", enabled: true, nextRunAt: null, lastRunAt: null, lastResult: null },
      ],
    },
  ],
  errors: [{ id: "broken", errors: ["缺少 persona"] }],
  threadCounts: { b1: 1, b2: 1 },
};
const THREADS = {
  threads: [
    { threadId: "t-b1", botId: "b1", createdAt: 1, blocked: false },
    { threadId: "t-b2", botId: "b2", createdAt: 2, blocked: false },
  ],
};

function Probe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}</div>;
}

describe("AutomationNav (T6)", () => {
  const fetchMock = vi.fn();
  let indexFails = false;
  const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));
  const reply = (data: unknown, status = 200) =>
    Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(JSON.stringify(data)),
      json: () => Promise.resolve(data),
    });

  beforeEach(() => {
    resetBotIndexStoreForTests();
    localStorage.clear();
    indexFails = false;
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string) => {
      if (url === "/api/gateway/bots/index") return indexFails ? reply({ error: "boom" }, 500) : reply(INDEX);
      if (url === "/api/gateway/bots/threads") return reply(THREADS);
      return reply({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const renderNav = (path: string, collapsed = false) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <AutomationNav collapsed={collapsed} />
        <Probe />
        <button type="button">outside</button>
      </MemoryRouter>,
    );

  it("is a closed disclosure outside /automation; the parent only toggles (no navigation) and remembers it", async () => {
    renderNav("/chat");
    const parent = screen.getByRole("button", { name: "自动化" });
    expect(parent).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "全部配置" })).toBeNull();
    fireEvent.click(parent);
    expect(parent).toHaveAttribute("aria-expanded", "true");
    const panel = document.getElementById(parent.getAttribute("aria-controls") ?? "");
    expect(panel).not.toBeNull();
    expect(within(panel!).getByRole("link", { name: "全部配置" })).toHaveAttribute("href", "/automation/triggers");
    expect(within(panel!).getByRole("link", { name: /^机器人/ })).toHaveAttribute("href", "/automation/bots");
    expect(screen.getByTestId("loc")).toHaveTextContent("/chat");
    expect(localStorage.getItem("codex-nav-automation")).toBe("true");
    await within(panel!).findByRole("link", { name: "示例甲" });
    fireEvent.click(parent);
    expect(parent).toHaveAttribute("aria-expanded", "false");
    expect(localStorage.getItem("codex-nav-automation")).toBe("false");
  });

  it("auto-expands on a bot route and lists bots with status dots, the invalid definition included", async () => {
    localStorage.setItem("codex-nav-automation", "false");
    localStorage.setItem("codex-nav-bots", "false");
    renderNav("/automation/bots/b2");
    expect(screen.getByRole("button", { name: "自动化" })).toHaveAttribute("aria-expanded", "true");
    const botsToggle = screen.getByRole("button", { name: "收起机器人列表" });
    expect(botsToggle).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(botsToggle.getAttribute("aria-controls") ?? "")).not.toBeNull();
    const b2 = await screen.findByRole("link", { name: "示例乙" });
    expect(b2).toHaveAttribute("href", "/automation/bots/b2");
    expect(b2).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "示例甲" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: /^机器人/ })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "全部配置" })).not.toHaveAttribute("aria-current");
    const status = (name: string) =>
      screen.getByRole("link", { name }).querySelector("[data-status]")?.getAttribute("data-status");
    expect(status("示例甲")).toBe("failed");
    expect(status("示例乙")).toBe("unread");
    expect(status("示例丙")).toBe("scheduled");
    expect(status("broken")).toBe("invalid");
    expect(screen.getByRole("link", { name: /^机器人/ })).toHaveTextContent("4");
    expect(urls()).not.toContain("/api/gateway/bots");
  });

  it("announces each bot's status to screen readers as a description, keeping the link name the bot name (T11 review)", async () => {
    renderNav("/automation/bots");
    const a = await screen.findByRole("link", { name: "示例甲" });
    expect(a).toHaveAccessibleDescription("最近一次运行未通过");
    expect(screen.getByRole("link", { name: "示例乙" })).toHaveAccessibleDescription("有未读会话");
    expect(screen.getByRole("link", { name: "示例丙" })).toHaveAccessibleDescription("定时运行已启用");
    expect(screen.getByRole("link", { name: "broken" })).toHaveAccessibleDescription("定义校验失败");
    expect(screen.getByRole("link", { name: "全部配置" })).not.toHaveAttribute("aria-describedby");
  });

  it("highlights 全部配置 on every config tab", async () => {
    renderNav("/automation/channels");
    expect(screen.getByRole("link", { name: "全部配置" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: /^机器人/ })).not.toHaveAttribute("aria-current");
    await screen.findByRole("link", { name: "示例甲" });
  });

  it("remembers a manually collapsed bot list across remounts", async () => {
    const { unmount } = renderNav("/automation/triggers");
    await screen.findByRole("link", { name: "示例甲" });
    fireEvent.click(screen.getByRole("button", { name: "收起机器人列表" }));
    expect(screen.queryByRole("link", { name: "示例甲" })).toBeNull();
    expect(screen.getByRole("button", { name: "展开机器人列表" })).toHaveAttribute("aria-expanded", "false");
    expect(localStorage.getItem("codex-nav-bots")).toBe("false");
    unmount();
    renderNav("/automation/triggers");
    expect(screen.getByRole("button", { name: "展开机器人列表" })).toBeInTheDocument();
    await waitFor(() => expect(urls().filter((u) => u === "/api/gateway/bots/index").length).toBe(2));
    expect(screen.queryByRole("link", { name: "示例甲" })).toBeNull();
  });

  it("shows 加载失败 · 重试 when the index fails, keeping the 机器人 link", async () => {
    indexFails = true;
    renderNav("/automation/bots");
    expect(await screen.findByText("加载失败")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^机器人/ })).toHaveAttribute("aria-current", "page");
    indexFails = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("link", { name: "示例甲" })).toBeInTheDocument();
    expect(screen.queryByText("加载失败")).toBeNull();
  });

  it("in the collapsed sidebar the icon opens a popover; Escape, outside clicks and navigation close it", async () => {
    renderNav("/chat", true);
    const trigger = screen.getByRole("button", { name: "自动化" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "全部配置" })).toBeNull();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const pop = () => document.getElementById(trigger.getAttribute("aria-controls") ?? "")!;
    expect(within(pop()).getByRole("link", { name: "全部配置" })).toBeInTheDocument();
    expect(await within(pop()).findByRole("link", { name: "示例甲" })).toBeInTheDocument();
    await waitFor(() => expect(within(pop()).getByRole("link", { name: "全部配置" })).toHaveFocus());
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.mouseDown(screen.getByRole("button", { name: "outside" }));
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    fireEvent.click(within(pop()).getByRole("link", { name: "示例乙" }));
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/automation/bots/b2"));
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
});
