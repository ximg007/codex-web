import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import AutomationPage from "./AutomationPage";
import { resetBotIndexStoreForTests } from "@/components/useBotIndex";

vi.mock("@/contexts/CodexContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/contexts/CodexContext")>()),
  useCodexActions: () => ({ client: { readThread: vi.fn() } }),
  useCodexThreads: () => ({ unreadThreadIds: new Set<string>() }),
}));

// Fictional bot only.
const BOTS = {
  rootExists: true,
  botsDir: "/tmp/bots",
  calendars: [],
  errors: [],
  warnings: [],
  bots: [
    {
      id: "demo-bot",
      name: "示例 bot",
      cwd: "/tmp/work",
      sandbox: "workspace-write",
      writableRoots: [],
      effort: "highest",
      personaDelivery: "developer+firstTurn",
      personaChars: 10,
      source: { personaSha256: "abc" },
      requires: { paths: [], skills: [], mcp: [] },
      budget: null,
      dependencies: { ok: true, missing: [] },
      automations: [],
    },
  ],
};

function Probe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}</div>;
}

describe("AutomationPage routes (T5)", () => {
  const fetchMock = vi.fn();
  const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));
  const json = (data: unknown) =>
    Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(data)), json: () => Promise.resolve(data) });

  beforeEach(() => {
    resetBotIndexStoreForTests();
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string) => {
      if (url === "/api/gateway/triggers") return json({ triggers: [] });
      if (url === "/api/gateway/channels") return json({ channels: [] });
      if (url === "/api/gateway/approvals") return json({ items: [] });
      if (url.startsWith("/api/gateway/queue")) return json({ items: [] });
      if (url === "/api/gateway/bots/index")
        return json({ rootExists: true, bots: [{ id: "demo-bot", name: "示例 bot", automations: [] }], errors: [], threadCounts: {} });
      if (url === "/api/gateway/bots/demo-bot/threads") return json({ botId: "demo-bot", threads: [] });
      if (url === "/api/gateway/bots") return json(BOTS);
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const renderAt = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <AutomationPage />
        <Probe />
      </MemoryRouter>,
    );

  it("redirects /automation and unknown sections to the triggers tab", async () => {
    renderAt("/automation");
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/automation/triggers"));
    expect(await screen.findByRole("link", { name: "触发器与蓝图" })).toHaveAttribute("aria-current", "page");
  });

  it("redirects an unknown section too", async () => {
    renderAt("/automation/nope");
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/automation/triggers"));
  });

  it("the URL picks the tab; only three config tabs, no Bots tab; clicking a tab changes the URL", async () => {
    renderAt("/automation/channels");
    expect(await screen.findByRole("heading", { level: 1, name: "全部配置" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "渠道与远程审批" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "触发器与蓝图" })).not.toHaveAttribute("aria-current");
    expect(screen.queryByRole("link", { name: "Bots" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Bots" })).toBeNull();
    await waitFor(() => expect(urls()).toContain("/api/gateway/channels"));
    expect(urls()).not.toContain("/api/gateway/triggers");
    fireEvent.click(screen.getByRole("link", { name: "后台任务队列" }));
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/automation/queue"));
    await waitFor(() => expect(urls().some((u) => u.startsWith("/api/gateway/queue"))).toBe(true));
    expect(screen.getByRole("link", { name: "后台任务队列" })).toHaveAttribute("aria-current", "page");
  });

  it("/automation/bots shows the bot overview with names linking to the detail page", async () => {
    renderAt("/automation/bots");
    expect(await screen.findByRole("heading", { level: 1, name: "机器人" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "示例 bot" })).toHaveAttribute("href", "/automation/bots/demo-bot");
    expect(screen.queryByRole("link", { name: "触发器与蓝图" })).toBeNull();
    expect(urls()).not.toContain("/api/gateway/triggers");
  });

  it("/automation/bots/:id renders the bot detail page", async () => {
    renderAt("/automation/bots/demo-bot");
    expect(await screen.findByRole("heading", { level: 1, name: "示例 bot" })).toBeInTheDocument();
    expect(await screen.findByText("还没有会话")).toBeInTheDocument();
    expect(screen.getByTestId("loc")).toHaveTextContent("/automation/bots/demo-bot");
  });
});
