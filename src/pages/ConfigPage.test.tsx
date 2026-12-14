import { describe, it, expect, vi, beforeEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import ConfigPage from "./ConfigPage";

const mockReadConfig = vi.fn();
const mockWriteConfigValue = vi.fn();
const mockReadAccountUsage = vi.fn();
const mockListExperimentalFeatures = vi.fn();
const mockSetExperimentalFeatureEnablement = vi.fn();
const mockFetchGatewayEngine = vi.fn();
const mockUpdateGatewayEngine = vi.fn();
const mockClient = {
  readConfig: mockReadConfig,
  writeConfigValue: mockWriteConfigValue,
  readAccountUsage: mockReadAccountUsage,
  listExperimentalFeatures: mockListExperimentalFeatures,
  setExperimentalFeatureEnablement: mockSetExperimentalFeatureEnablement,
};
const mockRefreshConfig = vi.fn().mockResolvedValue(undefined);
const mockRefreshModels = vi.fn().mockResolvedValue(undefined);

vi.mock("@/contexts/CodexContext", () => {
  const getValue = () => ({
    client: mockClient,
    initialized: true,
    serverInfo: {
      userAgent: "codex/0.177.3",
      platformOs: "macos",
      platformFamily: "unix",
      codexHome: "/Users/adisonlau/.local/share/codex",
    },
    models: [{ id: "gpt-5.4", displayName: "GPT-5.4" }],
    rateLimits: {
      rateLimits: {
        planType: "free",
        primary: { usedPercent: 12, windowDurationMins: 43200, resetsAt: null },
      },
    },
    refreshConfig: mockRefreshConfig,
    refreshModels: mockRefreshModels,
  });
  return {
    useCodex: getValue,
    useCodexActions: getValue,
    useCodexRuntime: getValue,
    useCodexRateLimits: getValue,
  };
});

vi.mock("@/lib/gateway-api", () => ({
  fetchGatewayEngine: (...args: unknown[]) => mockFetchGatewayEngine(...args),
  updateGatewayEngine: (...args: unknown[]) => mockUpdateGatewayEngine(...args),
  fetchMagpieSync: () => new Promise(() => {}),
  updateMagpieSync: () => new Promise(() => {}),
  runMagpieSync: () => new Promise(() => {}),
}));

describe("ConfigPage P18 account usage, experimental features & engine switch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadConfig.mockResolvedValue({ config: { model_reasoning_effort: "medium" } });
    mockReadAccountUsage.mockResolvedValue({
      summary: {
        lifetimeTokens: 125840,
        peakDailyTokens: 106362,
        longestRunningTurnSec: 6641,
        currentStreakDays: 2,
        longestStreakDays: 5,
      },
      dailyUsageBuckets: [
        { startDate: "2026-12-10", tokens: 7439 },
        { startDate: "2026-12-11", tokens: 106362 },
      ],
      threadUsage: null,
    });
    mockListExperimentalFeatures.mockResolvedValue({
      data: [
        {
          name: "analytics_plan_history",
          stage: "beta",
          displayName: "Analytics plan history",
          description: "Preview five-hour and weekly allowance history.",
          announcement: "",
          enabled: false,
          defaultEnabled: false,
        },
        {
          name: "daemon_auto_start",
          stage: "stable",
          displayName: null,
          description: null,
          announcement: null,
          enabled: true,
          defaultEnabled: true,
        },
      ],
      nextCursor: null,
    });
    mockSetExperimentalFeatureEnablement.mockResolvedValue({
      enablement: { analytics_plan_history: true },
    });
    mockFetchGatewayEngine.mockResolvedValue({
      active: {
        engineKind: "codex-v2",
        state: "ready",
        runtime: {
          mode: "managed-daemon",
          endpoint: "ws+unix:///mock.sock:/",
          binaryPath: "/usr/local/bin/codex",
          appServerVersion: "0.177.3",
        },
        lastError: null,
      },
      configured: {
        engineKind: "codex-v2",
        acpCommand: "",
        acpArgs: [],
        acpEngineName: "acp-stdio",
        source: "default",
      },
      restartRequired: false,
      hotSwitchSupported: true,
    });
    mockUpdateGatewayEngine.mockResolvedValue({
      active: {
        engineKind: "codex-v2",
        state: "ready",
        runtime: { mode: "managed-daemon", endpoint: "ws+unix:///mock.sock:/" },
        lastError: null,
      },
      configured: {
        engineKind: "acp-stdio",
        acpCommand: "/usr/local/bin/my-acp",
        acpArgs: ["--stdio"],
        acpEngineName: "my-acp",
        source: "store",
      },
      restartRequired: true,
      hotSwitchSupported: true,
      switched: false,
    });
  });

  it("renders account usage metrics and daily buckets from account/usage/read", async () => {
    render(<ConfigPage />);
    expect(await screen.findByText("账号用量统计")).toBeInTheDocument();
    expect(await screen.findByText("125.8K")).toBeInTheDocument();
    expect(screen.getByText("2026-12-11")).toBeInTheDocument();
    expect(mockReadAccountUsage).toHaveBeenCalledTimes(1);
  });

  it("gracefully degrades account usage card when account/usage/read is unavailable", async () => {
    mockReadAccountUsage.mockRejectedValueOnce(new Error("Method not found"));
    render(<ConfigPage />);
    expect(await screen.findByText(/当前引擎或本地网关未提供详细账号用量/)).toBeInTheDocument();
    expect(screen.getByText(/剩余 88%/)).toBeInTheDocument();
  });

  it("lists experimental features and toggles enablement via experimentalFeature/enablement/set", async () => {
    render(<ConfigPage />);
    expect(await screen.findByText("Analytics plan history")).toBeInTheDocument();

    const toggle = screen.getByRole("switch", { name: /Analytics plan history/i });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(mockSetExperimentalFeatureEnablement).toHaveBeenCalledWith({
        analytics_plan_history: true,
      });
    });
    await waitFor(() => {
      expect(toggle).toHaveAttribute("aria-checked", "true");
    });
  });

  it("switches to acp-stdio configuration and saves via PUT /api/gateway/engine", async () => {
    render(<ConfigPage />);
    expect(await screen.findByText("内核引擎切换")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /ACP Stdio/i }));
    fireEvent.change(screen.getByPlaceholderText(/acp-agent/), {
      target: { value: "/usr/local/bin/my-acp" },
    });
    fireEvent.change(screen.getByPlaceholderText(/--stdio/), {
      target: { value: "--stdio" },
    });
    fireEvent.click(screen.getByRole("button", { name: /保存配置/ }));

    await waitFor(() => {
      expect(mockUpdateGatewayEngine).toHaveBeenCalledWith({
        engineKind: "acp-stdio",
        acpCommand: "/usr/local/bin/my-acp",
        acpArgs: "--stdio",
        acpEngineName: "acp-stdio",
        applyNow: false,
      });
    });
    expect(await screen.findByText(/重启后生效/)).toBeInTheDocument();
  });

  it("supports immediate hot-switch via applyNow=true", async () => {
    mockUpdateGatewayEngine.mockResolvedValueOnce({
      active: {
        engineKind: "acp-stdio",
        state: "ready",
        runtime: { mode: "spawned-fallback", endpoint: "stdio:///usr/local/bin/my-acp" },
        lastError: null,
      },
      configured: {
        engineKind: "acp-stdio",
        acpCommand: "/usr/local/bin/my-acp",
        acpArgs: ["--stdio"],
        acpEngineName: "acp-stdio",
        source: "store",
      },
      restartRequired: false,
      hotSwitchSupported: true,
      switched: true,
    });

    render(<ConfigPage />);
    expect(await screen.findByText("内核引擎切换")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /ACP Stdio/i }));
    fireEvent.change(screen.getByPlaceholderText(/acp-agent/), {
      target: { value: "/usr/local/bin/my-acp" },
    });
    fireEvent.click(screen.getByRole("button", { name: /保存并立即热切换/ }));

    await waitFor(() => {
      expect(mockUpdateGatewayEngine).toHaveBeenCalledWith({
        engineKind: "acp-stdio",
        acpCommand: "/usr/local/bin/my-acp",
        acpArgs: "",
        acpEngineName: "acp-stdio",
        applyNow: true,
      });
    });
    expect(await screen.findByText(/已成功热切换内核引擎为「acp-stdio」/)).toBeInTheDocument();
  });
});
