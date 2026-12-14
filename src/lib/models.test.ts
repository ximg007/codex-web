import { describe, expect, it } from "vitest";
import { MAGPIE_MODELS } from "./magpie-models.generated";
import {
  customModelInfo,
  DEFAULT_NEW_THREAD_MODEL,
  filterModels,
  getDefaultNewThreadModel,
  HIDDEN_PROVIDER_GROUPS,
  isHiddenModel,
  getKnownModels,
  getKnownProviders,
  getModelEffortOptions,
  getModelFastTier,
  getModelInfo,
  getProviderLabel,
  resolveNewThreadModel,
  resolveThreadDefaultModel,
  supportsReasoning,
  REASONING_FILTER_EXEMPT,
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

  it("includes the Magpie Gemini Web Hydrogen model and provider label", () => {
    expect(getProviderLabel("gemini-web")).toBe("Gemini 网页版");
    expect(getModelInfo("gemini-web/gemini-4-hydrogen")).toMatchObject({
      provider: "gemini-web",
      supportsReasoning: true,
      reasoningEfforts: ["low", "medium", "high", "xhigh"],
    });
    expect(getModelInfo("auto/gemini-4-hydrogen")).toMatchObject({
      provider: "auto",
      supportsReasoning: true,
      reasoningEfforts: ["low", "medium", "high", "xhigh"],
    });
  });

  it("defaults new threads to gemini-web/gemini-4-hydrogen and validates it against the catalog", () => {
    expect(DEFAULT_NEW_THREAD_MODEL).toBe("gemini-web/gemini-4-hydrogen");
    expect(getDefaultNewThreadModel()).toBe("gemini-web/gemini-4-hydrogen");
    expect(getDefaultNewThreadModel("  ")).toBe("gemini-web/gemini-4-hydrogen");
    expect(getDefaultNewThreadModel("experiential/gpt-6.3-astra:free")).toBe("gemini-web/gemini-4-hydrogen");
    expect(getDefaultNewThreadModel("auto/gpt-6-luna")).toBe("auto/gpt-6-luna");

    const entry = getModelInfo(DEFAULT_NEW_THREAD_MODEL);
    expect(entry).toBeDefined();
    expect(isHiddenModel(DEFAULT_NEW_THREAD_MODEL)).toBe(false);
    expect(entry?.reasoningEfforts.length).toBeGreaterThan(0);

    expect(
      resolveNewThreadModel({
        configuredModel: "auto/gemini-4-neon",
        configuredProvider: "magpie",
        serverModels: [{ model: "auto/gpt-6-luna", isDefault: true }],
      }),
    ).toEqual({
      model: "gemini-web/gemini-4-hydrogen",
      modelProvider: "magpie",
    });

    expect(
      resolveThreadDefaultModel({
        stateModel: "",
        configuredModel: "auto/gemini-4-neon",
        configuredProvider: "openai",
      }),
    ).toEqual({
      model: "gemini-web/gemini-4-hydrogen",
      modelProvider: "openai",
    });

    expect(
      resolveThreadDefaultModel({
        stateModel: "cursor/gpt-6-luna@272k",
        stateModelProvider: "magpie",
        configuredModel: "auto/gemini-4-neon",
        configuredProvider: "openai",
      }),
    ).toEqual({
      model: "cursor/gpt-6-luna@272k",
      modelProvider: "magpie",
    });

    expect(
      resolveThreadDefaultModel({
        stateModel: "experiential/gpt-6.3-astra:free",
        configuredModel: "auto/gemini-4-neon",
        configuredProvider: "openai",
      }),
    ).toEqual({
      model: "gemini-web/gemini-4-hydrogen",
      modelProvider: "openai",
    });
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

describe("filterModels", () => {
  it("drops models without reasoning levels except the DeepSeek allowlist", () => {
    const kept = filterModels(getKnownModels()).flatMap((group) => group.models.map((model) => model.id));
    for (const entry of MAGPIE_MODELS) {
      const expected = REASONING_FILTER_EXEMPT.has(entry.id) || (entry.reasoning && entry.efforts.length > 0);
      expect(kept.includes(entry.id), entry.id).toBe(expected);
    }
    expect(kept).toContain("vertex-ai/deepseek-v4.1-flash-1017-maas");
    expect(kept).toContain("vertex-ai/deepseek-v4.1-flash-maas");
    expect(getKnownModels().some((model) => model.provider === "experiential" || model.id.startsWith("experiential/"))).toBe(false);
  });

  it("hides the delisted experiential group even when a live catalog still returns it", () => {
    const stray = {
      ...customModelInfo("experiential/gpt-6.3-astra:free", "experiential"),
      supportsReasoning: true,
      reasoningEfforts: ["high"],
    };
    expect(HIDDEN_PROVIDER_GROUPS.has("experiential")).toBe(true);
    expect(filterModels([stray, ...getKnownModels()]).some((group) => group.id === "experiential")).toBe(false);
  });

  it("groups by provider in Magpie order without empty groups", () => {
    const groups = filterModels(getKnownModels());
    const order = getKnownProviders().map((provider) => provider.id);
    const ranks = groups.map((group) => order.indexOf(group.id));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    for (const group of groups) {
      expect(group.models.length).toBeGreaterThan(0);
      expect(group.models.every((model) => model.provider === group.id)).toBe(true);
      expect(group.label).toBe(getProviderLabel(group.id));
    }
  });

  it("applies the search query and puts unknown providers last", () => {
    const extra = { ...customModelInfo("zz/my-reasoner", "zz"), supportsReasoning: true, reasoningEfforts: ["high"] };
    expect(filterModels([...getKnownModels(), extra]).at(-1)?.id).toBe("zz");
    expect(filterModels([...getKnownModels(), extra], "MY-REASONER")).toEqual([
      { id: "zz", label: "zz", models: [extra] },
    ]);
    expect(filterModels(getKnownModels(), "no-such-model-xyz")).toEqual([]);
  });
});

describe("isHiddenModel", () => {
  it("flags the delisted Experiential Astra ids only", () => {
    expect(isHiddenModel("experiential/gpt-6.3-astra:free")).toBe(true);
    expect(isHiddenModel(" gpt-6.3-astra:free ")).toBe(true);
    expect(isHiddenModel("experiential/anything")).toBe(true);
    expect(isHiddenModel("cursor/gpt-6.3-astra@272k")).toBe(false);
    expect(isHiddenModel("")).toBe(false);
    expect(isHiddenModel(null)).toBe(false);
  });
});
