import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import AutomationPage from "./AutomationPage";

describe("AutomationPage (/automation)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mockJsonResponse(data: unknown, status = 200) {
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(JSON.stringify(data)),
      json: () => Promise.resolve(data),
    });
  }

  it("loads blueprint, creates and fires a trigger, and tests a notification channel", async () => {
    let triggersState = [
      {
        triggerId: "trig-1",
        name: "每日仓库巡检",
        kind: "cron",
        spec: { cron: "0 9 * * *" },
        promptTemplate: "检查状态",
        cwd: "/Users/adisonlau/codex-web",
        sandboxProfile: "read-only",
        enabled: true,
        lastFiredAt: null,
      },
    ];
    const channelsState = [
      {
        channelId: "ch-1",
        name: "本机通知",
        kind: "macos",
        config: {},
        enabled: true,
      },
    ];

    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method || "GET";
      if (url === "/api/gateway/triggers" && method === "GET") {
        return mockJsonResponse({ triggers: triggersState });
      }
      if (url === "/api/gateway/triggers" && method === "POST") {
        const created = {
          triggerId: "trig-2",
          name: "每日仓库健康巡检",
          kind: "cron",
          spec: { cron: "0 9 * * *" },
          promptTemplate: "检查当前仓库 git status",
          cwd: "/Users/adisonlau/codex-web",
          sandboxProfile: "read-only",
          enabled: true,
          lastFiredAt: null,
        };
        triggersState = [created, ...triggersState];
        return mockJsonResponse({ trigger: created }, 201);
      }
      if (url === "/api/gateway/triggers/trig-1/fire" && method === "POST") {
        return mockJsonResponse({ fired: true, runId: "run-1" });
      }
      if (url.startsWith("/api/gateway/runs")) {
        return mockJsonResponse({
          runs: [{ runId: "run-1", threadId: "t-auto-1", turnId: "turn-1", triggerId: "trig-1", status: "completed", startedAt: Date.now(), endedAt: Date.now(), exitReason: null }],
        });
      }
      if (url === "/api/gateway/channels" && method === "GET") {
        return mockJsonResponse({ channels: channelsState });
      }
      if (url === "/api/gateway/approvals" && method === "GET") {
        return mockJsonResponse({ items: [] });
      }
      if (url === "/api/gateway/channels/ch-1/test" && method === "POST") {
        return mockJsonResponse({ channel: channelsState[0], result: { delivered: true, kind: "macos" } });
      }
      if (url.startsWith("/api/gateway/queue")) {
        return mockJsonResponse({ items: [] });
      }
      return mockJsonResponse({});
    });

    render(
      <MemoryRouter initialEntries={["/automation/triggers"]}>
        <AutomationPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("每日仓库巡检")).toBeInTheDocument();
    });

    // Click blueprint -> advances cleanly to Step 2 -> Step 3 -> Create
    fireEvent.click(screen.getByText("每日仓库健康巡检"));
    await waitFor(() => {
      expect(screen.getByText(/已载入蓝图/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "下一步：核对创建" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "下一步：核对创建" }));
    fireEvent.click(screen.getByRole("button", { name: "确认并开启任务" }));
    await waitFor(() => {
      expect(screen.getByText("自动化任务已创建并开始运行。")).toBeInTheDocument();
    });

    // Fire existing trigger
    fireEvent.click(screen.getAllByRole("button", { name: "立即执行" })[1]);
    await waitFor(() => {
      expect(screen.getByText(/已手动触发「每日仓库巡检」/)).toBeInTheDocument();
    });

    // View run history
    fireEvent.click(screen.getAllByRole("button", { name: "历史" })[1]);
    await waitFor(() => {
      expect(screen.getByText(/completed · thread t-auto-1/)).toBeInTheDocument();
    });

    // Switch to Channels tab and run connectivity test
    fireEvent.click(screen.getByRole("link", { name: "渠道与远程审批" }));
    await waitFor(() => {
      expect(screen.getByText("本机通知")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "连通测试" }));
    await waitFor(() => {
      expect(screen.getByText(/连通性探针已成功送达/)).toBeInTheDocument();
    });
  });
});
