import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import ToolsPage from "./ToolsPage";

const mockListHooks = vi.fn();
const mockListInstalledPlugins = vi.fn();
const mockListPlugins = vi.fn();

vi.mock("@/contexts/CodexContext", () => {
  const getValue = () => ({
    client: {
      listHooks: mockListHooks,
      listInstalledPlugins: mockListInstalledPlugins,
      listPlugins: mockListPlugins,
    },
    initialized: true,
    skills: [],
    mcpServers: [],
    rateLimits: null,
    refreshSkills: vi.fn().mockResolvedValue(undefined),
    refreshMcpServers: vi.fn().mockResolvedValue(undefined),
    refreshRateLimits: vi.fn().mockResolvedValue(undefined),
    toggleSkill: vi.fn().mockResolvedValue(undefined),
    reloadMcpServers: vi.fn().mockResolvedValue(undefined),
  });
  return {
    useCodex: getValue,
    useCodexActions: getValue,
    useCodexRuntime: getValue,
    useCodexRateLimits: getValue,
  };
});

describe("ToolsPage P17 hooks/list & plugin/list sections", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders lifecycle hooks and switches between installed and catalog plugins", async () => {
    mockListHooks.mockResolvedValue({
      data: [
        {
          cwd: "/Users/adisonlau/codex-web",
          hooks: [
            {
              key: "hook-1",
              eventName: "sessionStart",
              matcher: null,
              timeoutSec: 15n,
              statusMessage: null,
              additionalContextLimit: null,
              sourcePath: "/Users/adisonlau/.local/share/codex/hooks.json",
              source: "user",
              pluginId: null,
              environmentId: null,
              displayOrder: 0n,
              enabled: true,
              isManaged: false,
              currentHash: "abc123",
              trustStatus: "trusted",
              handlerType: "command",
              command: "ai-memory hook session-start",
              async: false,
            },
          ],
          warnings: [],
          errors: [],
        },
      ],
    });

    mockListInstalledPlugins.mockResolvedValue({
      marketplaces: [
        {
          name: "openai-bundled",
          path: null,
          interface: { displayName: "OpenAI 官方内置" },
          plugins: [
            {
              id: "latex@openai-bundled",
              remotePluginId: null,
              version: "0.2.6",
              localVersion: "0.2.6",
              name: "latex",
              shareContext: null,
              source: { type: "local", path: "/tmp/latex" },
              installed: true,
              installedAt: null,
              enabled: true,
              installPolicy: "AVAILABLE",
              installPolicySource: null,
              mustShowInstallationInterstitial: null,
              authPolicy: "NO_AUTH",
              availability: "AVAILABLE",
              disabledReason: null,
              eligiblePlanTypes: null,
              interface: {
                displayName: "LaTeX 工具集",
                shortDescription: "编译与诊断 LaTeX 文档",
                longDescription: null,
                developerName: "OpenAI",
                category: "文档",
                capabilities: [],
                websiteUrl: null,
                privacyPolicyUrl: null,
                termsOfServiceUrl: null,
                defaultPrompt: null,
                brandColor: null,
                composerIcon: null,
                composerIconUrl: null,
                logo: null,
                logoDark: null,
                logoUrl: null,
                logoUrlDark: null,
                screenshots: [],
                screenshotUrls: [],
              },
              keywords: ["latex"],
            },
          ],
        },
      ],
      marketplaceLoadErrors: [],
    });

    mockListPlugins.mockResolvedValue({
      marketplaces: [
        {
          name: "openai-curated-remote",
          path: null,
          interface: { displayName: "精选插件市场" },
          plugins: [
            {
              id: "figma@openai-curated-remote",
              remotePluginId: "figma",
              version: "26.0.0",
              localVersion: null,
              name: "figma",
              shareContext: null,
              source: { type: "local", path: "/tmp/figma" },
              installed: false,
              installedAt: null,
              enabled: false,
              installPolicy: "AVAILABLE",
              installPolicySource: null,
              mustShowInstallationInterstitial: null,
              authPolicy: "NO_AUTH",
              availability: "AVAILABLE",
              disabledReason: null,
              eligiblePlanTypes: null,
              interface: {
                displayName: "Figma 设计协同",
                shortDescription: "从设计稿生成前端代码",
                longDescription: null,
                developerName: "Figma",
                category: "设计",
                capabilities: [],
                websiteUrl: null,
                privacyPolicyUrl: null,
                termsOfServiceUrl: null,
                defaultPrompt: null,
                brandColor: null,
                composerIcon: null,
                composerIconUrl: null,
                logo: null,
                logoDark: null,
                logoUrl: null,
                logoUrlDark: null,
                screenshots: [],
                screenshotUrls: [],
              },
              keywords: ["design"],
            },
          ],
        },
      ],
      marketplaceLoadErrors: [],
      featuredPluginIds: [],
    });

    render(<ToolsPage />);

    await waitFor(() => {
      expect(screen.getByText("ai-memory hook session-start")).toBeTruthy();
    });
    expect(screen.getByText("会话启动")).toBeTruthy();
    expect(screen.getByText("LaTeX 工具集")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /全部目录/ }));
    expect(screen.getByText("Figma 设计协同")).toBeTruthy();
  });
});
