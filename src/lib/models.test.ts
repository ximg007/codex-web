import { describe, expect, it } from "vitest";
import { MAGPIE_MODELS } from "./magpie-models.generated";
import {
  customModelInfo,
  getKnownModels,
  getKnownProviders,
  getModelEffortOptions,
  getModelFastTier,
  getModelInfo,
  getProviderLabel,
  supportsReasoning,
} from "./models";

// Efforts ModelSelector has labels for; a new level from Magpie should get one.
const LABELLED_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);

describe("models registry", () => {
  it("mirrors the synced Magpie catalog", () => {
    const ids = getKnownModels().map((model) => model.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toEqual(MAGPIE_MODELS.map((entry) => entry.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("no longer lists models Magpie does not serve", () => {
    for (const retired of [
      "o3-mini",
      "o1",
      "gpt-4o",
      "gpt-4.1",
      "claude-opus-4-1-20250801",
      "claude-sonnet-4-20250514",
      "gemini-2.5-pro",
      "gemini-2.5-flash",
      "minimax-m3",
      "ark-code-latest",
      "deepseek-v4-pro",
      "kimi-k2.6",
    ]) {
      expect(getModelInfo(retired)).toBeUndefined();
    }
  });

  it("keeps every reasoning effort and Fast tier from the catalog", () => {
    for (const entry of MAGPIE_MODELS) {
      const info = getModelInfo(entry.id);
      expect(info?.reasoningEfforts).toEqual(entry.efforts);
      expect(getModelEffortOptions(entry.id).map((option) => option.reasoningEffort)).toEqual(entry.efforts);
      expect(getModelFastTier(entry.id)?.id ?? null).toBe(entry.fastTier?.id ?? null);
      expect(supportsReasoning(entry.id)).toBe(entry.reasoning);
      for (const effort of entry.efforts) {
        expect(LABELLED_EFFORTS.has(effort), `${entry.id}: ${effort}`).toBe(true);
      }
      if (entry.fastTier) expect(["priority", "fast"]).toContain(entry.fastTier.id);
    }
    expect(MAGPIE_MODELS.some((entry) => entry.fastTier)).toBe(true);
  });

  it("treats unknown models conservatively", () => {
    expect(getModelInfo("totally-unknown-model")).toBeUndefined();
    expect(supportsReasoning("totally-unknown-model")).toBe(false);
    expect(getModelEffortOptions("totally-unknown-model")).toEqual([]);
    expect(getModelFastTier("totally-unknown-model")).toBeNull();
  });

  it("groups models by Magpie provider", () => {
    const providers = getKnownProviders();
    const ids = new Set(providers.map((provider) => provider.id));
    for (const model of getKnownModels()) expect(ids.has(model.provider)).toBe(true);
    expect(providers.at(-1)).toMatchObject({ id: "custom", label: "自定义", models: [] });
    expect(getProviderLabel("custom")).toBe("自定义");
    expect(getProviderLabel("unknown")).toBe("unknown");
  });

  it("creates custom model info", () => {
    const model = customModelInfo("my-model", "custom");
    expect(model).toMatchObject({
      id: "my-model",
      supportsReasoning: false,
      reasoningEfforts: [],
      fastTier: null,
    });
  });
});
