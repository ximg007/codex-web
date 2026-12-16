import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { makeThread } from "@/test/fixtures";
import { BOTS_CHANGED_EVENT, resetBotIndexStoreForTests } from "@/components/useBotIndex";
import BotDetailPage from "./BotDetailPage";

const ctx = vi.hoisted(() => ({ unread: new Set<string>(["t2"]), readThread: vi.fn() }));
vi.mock("@/contexts/CodexContext", () => ({
  useCodexActions: () => ({ client: { readThread: ctx.readThread } }),
  useCodexThreads: () => ({ unreadThreadIds: ctx.unread }),
  useCodex: () => ({ client: { readThread: ctx.readThread }, unreadThreadIds: ctx.unread }),
}));

// Fictional bots only.
let enabled = false;
const index = () => ({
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
          enabled,
          nextRunAt: null,
          lastRunAt: null,
          lastResult: { status: "fail", reason: "交付物缺少收盘价", at: 1, runId: "r1", threadId: "t1", quiet: false },
        },
      ],
    },
    { id: "b2", name: "示例乙", automations: [] },
  ],
  errors: [{ id: "broken", errors: ["缺少 persona"] }],
  threadCounts: { b1: 3 },
});
const BOTS = {
  rootExists: true,
  botsDir: "/tmp/bots",
  calendars: [],
  errors: [],
  bots: [
    {
      id: "b1",
      name: "示例甲",
      cwd: "/tmp/work",
      sandbox: "workspace-write",
      writableRoots: ["/tmp/out"],
      effort: "high",
      personaDelivery: "developer+firstTurn",
      personaChars: 10,
      source: { personaSha256: "abc" },
      requires: { paths: [], skills: [], mcp: ["demo-mcp"] },
      budget: null,
      dependencies: { ok: false, missing: ["mcp:demo-mcp"] },
      automations: [],
    },
  ],
};

function Probe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname + loc.search}</div>;
}

type Call = { url: string; method: string; body: unknown };

describe("BotDetailPage (T7)", () => {
  const fetchMock = vi.fn();
  let calls: Call[] = [];
  let botsPending = false;
  const reply = (data: unknown, status = 200) =>
    Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(JSON.stringify(data)),
      json: () => Promise.resolve(data),
    });

  beforeEach(() => {
    resetBotIndexStoreForTests();
    calls = [];
    enabled = false;
    botsPending = false;
    ctx.readThread.mockReset();
    ctx.readThread.mockImplementation((id: string) => {
      if (id === "t1") return Promise.resolve({ thread: makeThread({ id: "t1", name: "早盘复盘", preview: "p1", updatedAt: 100 }) });
      if (id === "t2") return Promise.resolve({ thread: makeThread({ id: "t2", name: null, preview: "【会话规则】以下是本会话的角色设定与工作规则，整个会话都要遵守。\n\n<persona>\n虚构人设\n</persona>\n看看今天的票", updatedAt: 200 }) });
      return Promise.reject(new Error("thread not found"));
    });
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (method === "GET" && url === "/api/gateway/bots/index") return reply(index());
      if (method === "GET" && url === "/api/gateway/bots") return botsPending ? new Promise(() => {}) : reply(BOTS);
      if (method === "GET" && url === "/api/gateway/bots/b1/threads")
        return reply({
          botId: "b1",
          threads: [
            { threadId: "t3", botId: "b1", createdAt: 5000, blocked: false },
            { threadId: "t1", botId: "b1", createdAt: 1000, blocked: true },
            { threadId: "t2", botId: "b1", createdAt: 2000, blocked: false },
          ],
        });
      if (method === "GET" && url === "/api/gateway/bots/b2/threads") return reply({ botId: "b2", threads: [] });
      if (method === "GET" && url.endsWith("/threads")) return reply({ error: "bot_not_found" }, 404);
      if (method === "POST" && url === "/api/gateway/bots/b1/threads")
        return reply({ threadId: "t-new", botId: "b1", path: "/chat?thread=t-new" });
      if (method === "POST" && url === "/api/gateway/bots/b1/run")
        return reply((body as { dryRun?: boolean })?.dryRun ? { ok: true, wouldSkip: false, plan: { sandbox: "workspace-write" } } : { skipped: false });
      if (method === "PATCH" && url.startsWith("/api/gateway/triggers/")) {
        enabled = Boolean((body as { enabled?: boolean })?.enabled);
        return reply({ trigger: {} });
      }
      return reply({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const renderAt = (botId: string) =>
    render(
      <MemoryRouter initialEntries={[`/automation/bots/${botId}`]}>
        <BotDetailPage botId={botId} />
        <Probe />
      </MemoryRouter>,
    );

  it("starts a new session and jumps to it, telling navigation to refresh", async () => {
    const changed = vi.fn();
    window.addEventListener(BOTS_CHANGED_EVENT, changed);
    renderAt("b1");
    expect(await screen.findByRole("heading", { level: 1, name: "示例甲" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "新会话" }));
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/chat?thread=t-new"));
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/gateway/bots/b1/threads")).toBe(true);
    expect(changed).toHaveBeenCalled();
    window.removeEventListener(BOTS_CHANGED_EVENT, changed);
  });

  it("lists sessions newest first with names from thread/read, blocked and unread marks, and unavailable ones last", async () => {
    renderAt("b1");
    const list = await screen.findByRole("list", { name: "会话" });
    await waitFor(() => expect(within(list).getByText("会话已不可用")).toBeInTheDocument());
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("看看今天的票");
    expect(rows[0]).not.toHaveTextContent("会话规则");
    expect(rows[0]).not.toHaveTextContent("虚构人设");
    expect(within(rows[0]).getByRole("link")).toHaveAttribute("href", "/chat?thread=t2");
    expect(rows[0].querySelector('[data-unread="true"]')).not.toBeNull();
    expect(rows[1]).toHaveTextContent("早盘复盘");
    expect(rows[1]).toHaveTextContent("已封锁");
    expect(rows[1].querySelector('[data-unread="true"]')).toBeNull();
    expect(rows[2]).toHaveTextContent("会话已不可用");
    expect(within(rows[2]).queryByRole("link")).toBeNull();
    expect(ctx.readThread).toHaveBeenCalledWith("t1", false);
  });

  it("shows 还没有会话 for a bot without sessions", async () => {
    renderAt("b2");
    expect(await screen.findByText("还没有会话")).toBeInTheDocument();
    expect(screen.getByText("没有定时自动化")).toBeInTheDocument();
  });

  it("shows each automation's last result and can run it now, dry-run it and toggle it", async () => {
    const changed = vi.fn();
    window.addEventListener(BOTS_CHANGED_EVENT, changed);
    renderAt("b1");
    expect(await screen.findByText("上次运行失败")).toBeInTheDocument();
    expect(screen.getByText(/交付物缺少收盘价/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "立即运行" }));
    expect(await screen.findByText(/已触发「日报」/)).toBeInTheDocument();
    expect(calls.find((c) => c.method === "POST" && c.url === "/api/gateway/bots/b1/run" && !(c.body as { dryRun?: boolean }).dryRun)?.body).toEqual({ automationKey: "daily" });
    fireEvent.click(screen.getByRole("button", { name: "预演" }));
    expect(await screen.findByText("预演结果：可以运行")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "已暂停" }));
    expect(await screen.findByRole("button", { name: "已启用" })).toBeInTheDocument();
    expect(calls.find((c) => c.method === "PATCH")).toMatchObject({ url: "/api/gateway/triggers/bot%3Ab1%3Adaily", body: { enabled: true } });
    expect(changed).toHaveBeenCalled();
    window.removeEventListener(BOTS_CHANGED_EVENT, changed);
  });

  it("loads the definition and dependencies separately without blocking sessions", async () => {
    botsPending = true;
    const first = renderAt("b1");
    expect(await screen.findByText("早盘复盘")).toBeInTheDocument();
    expect(screen.getByText("正在读取定义与依赖…")).toBeInTheDocument();
    first.unmount();
    botsPending = false;
    renderAt("b1");
    expect(await screen.findByText("/tmp/work")).toBeInTheDocument();
    expect(screen.getByText(/缺少依赖：mcp:demo-mcp/)).toBeInTheDocument();
    expect(screen.getByText("/tmp/out")).toBeInTheDocument();
  });

  it("shows validation errors for an invalid definition and offers no new session", async () => {
    renderAt("broken");
    expect(await screen.findByText("定义校验失败，不会运行")).toBeInTheDocument();
    expect(screen.getByText("缺少 persona")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新会话" })).toBeNull();
  });

  it("shows 未找到这个机器人 with a way back for an unknown bot", async () => {
    renderAt("nope");
    expect(await screen.findByText("未找到这个机器人")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "返回机器人总览" })).toHaveAttribute("href", "/automation/bots");
    expect(screen.queryByRole("button", { name: "新会话" })).toBeNull();
    expect(ctx.readThread).not.toHaveBeenCalled();
  });
});
