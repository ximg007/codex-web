import { describe, expect, it } from "vitest";
import { buildCatalog, renderCatalog } from "./sync-magpie-models.mjs";

const FAST = { id: "priority", name: "Fast", description: "1.5x speed, increased usage" };

const listing = {
  data: [
    {
      id: "auto/gpt-6-luna",
      display_name: "GPT-6 Luna",
      magpie_label: "GPT-6 Luna · routing group",
      owned_by: "codex",
      reasoning: true,
      reasoning_levels: ["low", "high"],
      supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "max" }],
      service_tiers: [FAST],
      context_window: 1000000,
      modalities: { input: ["text", "image"], output: ["text"] },
    },
    {
      id: "cursor/auto",
      display_name: "Auto",
      magpie_label: "Auto · Cursor",
      reasoning: false,
      reasoning_levels: [],
      supported_reasoning_levels: [],
      context_window: 200000,
      modalities: { input: ["text"], output: ["text"] },
    },
    { id: "vertex-ai/veo-3.1-generate-001", display_name: "Veo 3.1", modalities: { output: ["video"] } },
    {
      id: "vertex-ai/gemini-2.5-flash-image",
      display_name: "Gemini 2.5 Flash Image",
      modalities: { output: ["text", "image"] },
    },
    {
      id: "experiential/gpt-6.3-astra:free",
      display_name: "GPT-6.3 Astra",
      magpie_label: "GPT-6.3 Astra · Experiential",
      reasoning: true,
      reasoning_levels: ["low", "ultra"],
      service_tiers: [FAST],
      modalities: { input: ["text"] },
    },
    { id: "cursor/auto", display_name: "Duplicate", modalities: { output: ["text"] } },
  ],
};

describe("sync-magpie-models", () => {
  it("keeps chat models and drops image/video generators", () => {
    const { models, skipped } = buildCatalog(listing);
    expect(models.map((model) => model.id)).toEqual([
      "auto/gpt-6-luna",
      "cursor/auto",
      "experiential/gpt-6.3-astra:free",
    ]);
    expect(skipped).toEqual(["vertex-ai/veo-3.1-generate-001", "vertex-ai/gemini-2.5-flash-image"]);
  });

  it("copies reasoning efforts and the Fast tier", () => {
    const [luna, auto, astra] = buildCatalog(listing).models;
    expect(luna).toMatchObject({
      label: "GPT-6 Luna",
      group: "auto",
      reasoning: true,
      efforts: ["low", "medium", "max"],
      fastTier: FAST,
      contextWindow: 1000000,
    });
    expect(auto).toMatchObject({ reasoning: false, efforts: [], fastTier: null });
    expect(astra).toMatchObject({ efforts: ["low", "ultra"], fastTier: FAST, contextWindow: null });
  });

  it("labels provider groups", () => {
    expect(buildCatalog(listing).groups).toEqual([
      { id: "auto", label: "Magpie 路由组" },
      { id: "cursor", label: "Cursor" },
      { id: "experiential", label: "Experiential (Free)" },
    ]);
  });

  it("renders one entry per line", () => {
    const source = renderCatalog(buildCatalog(listing), "2026-12-14T00:00:00.000Z");
    expect(source).toContain('export const MAGPIE_MODELS_SYNCED_AT = "2026-12-14T00:00:00.000Z";');
    expect(source).toContain('  {"id":"cursor/auto","label":"Auto","group":"cursor"');
  });

  it("rejects a listing without data", () => {
    expect(() => buildCatalog({})).toThrow(/data/);
  });
});
