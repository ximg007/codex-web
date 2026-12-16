import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { BotsPanel } from "./BotsPanel";
import AutomationPage from "@/pages/AutomationPage";
import { MemoryRouter } from "react-router-dom";

// Fictional bot only.
function botsPayload(enabled = false) {
  return {
    rootExists: true,
    botsDir: "/tmp/bots",
    calendars: [{ market: "cn-a", years: ["2026"] }],
    errors: [{ id: "broken-bot", dir: "/tmp/bots/broken-bot", errors: ["persona_sha256_mismatch"] }],
    bots: [
      {
        id: "demo-bot",
        name: "示例 bot",
        cwd: "/tmp/work",
        sandbox: "workspace-write",
        writableRoots: ["/tmp/work/reports"],
        effort: "highest",
        personaDelivery: "developer+firstTurn",
        personaChars: 120,
        source: { personaSha256: "abc" },
        requires: { paths: [], skills: ["grokbot-demo"], mcp: [] },
        budget: null,
        dependencies: { ok: false, missing: ["skill:grokbot-demo"] },
        automations: [
          {
            key: "daily",
            name: "示例日报",
            cron: "35 15 * * 1-5",
            timezone: "Asia/Shanghai",
            guards: null,
            deliverable: null,
            triggerId: "bot:demo-bot:daily",
            enabled,
            nextRunAt: null,
            lastRunAt: null,
          },
        ],
      },
    ],
  };
}

type Call = { url: string; method: string; body: unknown };

describe("BotsPanel", () => {
  const fetchMock = vi.fn();
  let calls: Call[] = [];
  let enabled = false;
  let routes: Record<string, (body: unknown) => unknown> = {};

  const json = (data: unknown, status = 200) =>
    Promise.resolve({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(data)) });

  beforeEach(() => {
    calls = [];
    enabled = false;
    routes = {};
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method || "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      const custom = routes[`${method} ${url}`];
      if (custom) return json(custom(body));
      if (url === "/api/gateway/bots" && method === "GET") return json(botsPayload(enabled));
      if (url === "/api/gateway/bots/reload" && method === "POST") return json({ rootExists: true, bots: ["demo-bot"], errors: [] });
      if (url === "/api/gateway/bots/demo-bot/threads" && method === "POST")
        return json({ threadId: "t-1", botId: "demo-bot", path: "/chat?thread=t-1" }, 201);
      if (url === "/api/gateway/triggers/bot%3Ademo-bot%3Adaily" && method === "PATCH") {
        enabled = Boolean((body as { enabled?: boolean }).enabled);
        return json({ trigger: { triggerId: "bot:demo-bot:daily", enabled } });
      }
      if (url === "/api/gateway/triggers" && method === "GET") return json({ triggers: [] });
      return json({ error: `unexpected ${method} ${url}` }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists bots with dependency status, automations and load errors", async () => {
    render(<BotsPanel onNotice={vi.fn()} />);
    expect(await screen.findByText("示例 bot")).toBeInTheDocument();
    expect(screen.getByText(/缺少依赖：skill:grokbot-demo/)).toBeInTheDocument();
    expect(screen.getByText("示例日报")).toBeInTheDocument();
    expect(screen.getByText(/35 15 \* \* 1-5/)).toBeInTheDocument();
    expect(screen.getByText(/broken-bot/)).toBeInTheDocument();
    expect(screen.getByText(/persona_sha256_mismatch/)).toBeInTheDocument();
    expect(screen.getByText(/cn-a：2026/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "已暂停" })).toBeInTheDocument();
  });

  it("shows the missing definitions directory", async () => {
    routes["GET /api/gateway/bots"] = () => ({ rootExists: false, botsDir: "/tmp/none", bots: [], errors: [], calendars: [] });
    render(<BotsPanel onNotice={vi.fn()} />);
    expect(await screen.findByText(/未找到 bot 定义目录/)).toBeInTheDocument();
    expect(screen.getByText(/\/tmp\/none/)).toBeInTheDocument();
  });

  it("starts a new bot session and links to it", async () => {
    const onNotice = vi.fn();
    render(<BotsPanel onNotice={onNotice} />);
    fireEvent.click(await screen.findByRole("button", { name: "新会话" }));
    const link = await screen.findByRole("link", { name: /打开会话/ });
    expect(link).toHaveAttribute("href", "/chat?thread=t-1");
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/gateway/bots/demo-bot/threads")).toBe(true);
  });

  it("dry-runs an automation and shows the plan without running it", async () => {
    routes["POST /api/gateway/bots/demo-bot/run"] = () => ({
      ok: true,
      triggerId: "bot:demo-bot:daily",
      wouldSkip: true,
      skipReason: "dependency_missing",
      skipDetail: { missing: ["skill:grokbot-demo"] },
      plan: { sandbox: "workspace-write", approvalPolicy: "on-request", effort: "max", personaChars: 120, inputPrefixChars: 150, prompt: "写日报" },
    });
    render(<BotsPanel onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "预演" }));
    expect(await screen.findByText(/会跳过/)).toBeInTheDocument();
    expect(screen.getByText(/dependency_missing/)).toBeInTheDocument();
    expect(screen.getByText(/推理 max/)).toBeInTheDocument();
    const run = calls.find((c) => c.url === "/api/gateway/bots/demo-bot/run");
    expect(run?.body).toEqual({ automationKey: "daily", dryRun: true });
  });

  it("runs an automation now and reports a skip", async () => {
    routes["POST /api/gateway/bots/demo-bot/run"] = () => ({ skipped: true, reason: "dependency_missing", triggerId: "bot:demo-bot:daily" });
    const onNotice = vi.fn();
    render(<BotsPanel onNotice={onNotice} />);
    fireEvent.click(await screen.findByRole("button", { name: "立即运行" }));
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false, message: expect.stringMatching(/已跳过「示例日报」.*dependency_missing/) }),
      ),
    );
    expect(calls.find((c) => c.url === "/api/gateway/bots/demo-bot/run")?.body).toEqual({ automationKey: "daily" });
  });

  it("reports a fired run", async () => {
    routes["POST /api/gateway/bots/demo-bot/run"] = () => ({ fired: true, runId: "run-1", threadId: "t-9" });
    const onNotice = vi.fn();
    render(<BotsPanel onNotice={onNotice} />);
    fireEvent.click(await screen.findByRole("button", { name: "立即运行" }));
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith(expect.objectContaining({ ok: true, message: expect.stringContaining("已触发「示例日报」") })),
    );
  });

  it("enables a paused automation through its trigger", async () => {
    render(<BotsPanel onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "已暂停" }));
    expect(await screen.findByRole("button", { name: "已启用" })).toBeInTheDocument();
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch).toMatchObject({ url: "/api/gateway/triggers/bot%3Ademo-bot%3Adaily", body: { enabled: true } });
  });

  it("reloads definitions and refreshes the list", async () => {
    const onNotice = vi.fn();
    render(<BotsPanel onNotice={onNotice} />);
    await screen.findByText("示例 bot");
    const before = calls.filter((c) => c.url === "/api/gateway/bots").length;
    fireEvent.click(screen.getByRole("button", { name: "重新加载定义" }));
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/gateway/bots").length).toBe(before + 1));
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/gateway/bots/reload")).toBe(true);
    expect(onNotice).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
  });

  it("is the robot overview at /automation/bots, with names linking to the detail page", async () => {
    render(
      <MemoryRouter initialEntries={["/automation/bots"]}>
        <AutomationPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("link", { name: "示例 bot" })).toHaveAttribute("href", "/automation/bots/demo-bot");
  });

  it("keeps bot names as plain text without linkNames (no router needed)", async () => {
    render(<BotsPanel onNotice={vi.fn()} />);
    await screen.findByText("示例 bot");
    expect(screen.queryByRole("link", { name: "示例 bot" })).toBeNull();
  });
});
