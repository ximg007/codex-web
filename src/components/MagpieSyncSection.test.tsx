import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import MagpieSyncSection from "./MagpieSyncSection";
import type { MagpieSyncConfig, MagpieSyncState } from "@/lib/gateway-api";
import { applyRuntimeCatalog, getDefaultNewThreadModel, getKnownModels } from "@/lib/models";

const mockFetch = vi.fn();
const mockUpdate = vi.fn();
const mockRun = vi.fn();

vi.mock("@/lib/gateway-api", () => ({
  fetchMagpieSync: (...args: unknown[]) => mockFetch(...args),
  updateMagpieSync: (...args: unknown[]) => mockUpdate(...args),
  runMagpieSync: (...args: unknown[]) => mockRun(...args),
}));

const DEFAULTS: MagpieSyncConfig = {
  version: 1,
  enabled: true,
  gatewayUrl: "",
  intervalMinutes: 30,
  defaultModel: "gemini-web/gemini-4-hydrogen",
};

function model(id: string, label: string, group: string) {
  return { id, label, group, reasoning: true, efforts: ["high"], fastTier: null, contextWindow: 128000, inputModalities: ["text"] };
}

function makeState(config: Partial<MagpieSyncConfig> = {}): MagpieSyncState {
  const now = Date.now();
  return {
    config: { ...DEFAULTS, ...config },
    defaults: DEFAULTS,
    gatewayUrl: "http://127.0.0.1:3425",
    catalog: {
      models: [
        model("auto/gpt-6-luna", "GPT-6 Luna", "auto"),
        model("gemini-web/gemini-4-hydrogen", "Gemini 4 Hydrogen", "gemini-web"),
      ],
      groups: [
        { id: "auto", label: "Magpie 路由组" },
        { id: "gemini-web", label: "Gemini 网页版" },
      ],
      syncedAt: now,
      added: ["gemini-web/gemini-4-hydrogen"],
      removed: [],
    },
    status: { syncing: false, lastError: null, lastSyncAt: now, modelCount: 2, defaultModelMissing: false },
    log: [{ at: now, kind: "config", actor: "ui", changes: [{ field: "intervalMinutes", from: 30, to: 10 }] }],
  };
}

describe("MagpieSyncSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockResolvedValue(makeState());
  });

  afterEach(() => {
    applyRuntimeCatalog(null);
  });

  it("shows the sync status and applies the synced catalog", async () => {
    render(<MagpieSyncSection />);
    expect(await screen.findByText(/2 个模型 · \+1 −0/)).toBeInTheDocument();
    expect(getKnownModels().map((entry) => entry.id)).toEqual(["auto/gpt-6-luna", "gemini-web/gemini-4-hydrogen"]);
    expect(screen.getByText("界面修改 同步间隔：30 分钟 → 10 分钟")).toBeInTheDocument();
  });

  it("saves the edited default model and applies it at once", async () => {
    render(<MagpieSyncSection />);
    const select = await screen.findByLabelText("默认模型");
    expect(screen.getByRole("button", { name: /保存/ })).toBeDisabled();
    fireEvent.change(select, { target: { value: "auto/gpt-6-luna" } });
    mockUpdate.mockResolvedValue(makeState({ defaultModel: "auto/gpt-6-luna" }));
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith({
        enabled: true,
        gatewayUrl: "",
        intervalMinutes: 30,
        defaultModel: "auto/gpt-6-luna",
      }),
    );
    expect(await screen.findByText("已保存，立即生效")).toBeInTheDocument();
    expect(getDefaultNewThreadModel()).toBe("auto/gpt-6-luna");
  });

  it("shows the gateway's validation error", async () => {
    render(<MagpieSyncSection />);
    fireEvent.change(await screen.findByLabelText(/同步间隔/), { target: { value: "5000" } });
    mockUpdate.mockRejectedValue(new Error("同步间隔须为 0–1440 的整数分钟（0 = 仅手动同步）"));
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    expect(await screen.findByText(/同步间隔须为 0–1440/)).toBeInTheDocument();
  });

  it("restores the defaults into the form", async () => {
    mockFetch.mockResolvedValue(makeState({ intervalMinutes: 5, enabled: false }));
    render(<MagpieSyncSection />);
    expect(await screen.findByText(/已关闭 · 使用内置模型目录/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /恢复默认/ }));
    expect(screen.getByLabelText(/同步间隔/)).toHaveValue(30);
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("有未保存的修改")).toBeInTheDocument();
  });
});
