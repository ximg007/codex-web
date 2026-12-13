import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyFastTierToParams,
  createFastModeCatalog,
  indexFastModes,
  mapLogicalServiceTier,
} from "./fast-mode-map.mjs";

const catalog = {
  anthropic: {
    models: {
      "claude-opus-5-5": {
        id: "claude-opus-5-5",
        canonical_model_id: "anthropic/claude-opus-5-5",
        experimental: {
          modes: {
            fast: {
              provider: {
                body: { speed: "fast" },
                headers: { "anthropic-beta": "fast-mode-2026-02-01" },
              },
            },
          },
        },
      },
    },
  },
  oci: {
    models: {
      "xai.grok-4.7": {
        id: "xai.grok-4.7",
        experimental: {
          modes: {
            priority: { provider: { body: { service_tier: "priority" } } },
          },
        },
      },
    },
  },
  openai: {
    models: {
      "gpt-5.6-sol": {
        experimental: {
          modes: {
            fast: { provider: { body: { service_tier: "priority" } } },
            flex: { provider: { body: { service_tier: "flex" } } },
          },
        },
      },
    },
  },
};

describe("fast mode catalog", () => {
  const index = indexFastModes(catalog);

  it("maps the logical fast switch from experimental.modes", () => {
    expect(mapLogicalServiceTier("anthropic/claude-opus-5-5", "fast", index)).toBe("fast");
    expect(mapLogicalServiceTier("oci/xai.grok-4.7", "fast", index)).toBe("priority");
    expect(mapLogicalServiceTier("openai/gpt-5.6-sol", "fast", index)).toBe("priority");
    expect(mapLogicalServiceTier("cursor/grok-4.7@500k", "fast", index)).toBe("priority");
  });

  it("leaves an explicit vendor tier and the off switch untouched", () => {
    expect(mapLogicalServiceTier("anthropic/claude-opus-5-5", "priority", index)).toBe("priority");
    expect(mapLogicalServiceTier("anthropic/claude-opus-5-5", "default", index)).toBe("default");
    expect(applyFastTierToParams({ model: "oci/xai.grok-4.7", serviceTier: "default" }, index)).toEqual({
      model: "oci/xai.grok-4.7",
      serviceTier: "default",
    });
  });

  it("rewrites only the logical fast flag on a turn", () => {
    expect(
      applyFastTierToParams({ model: "cursor/grok-4.7@500k", serviceTier: "fast", effort: "high" }, index),
    ).toEqual({
      model: "cursor/grok-4.7@500k",
      serviceTier: "priority",
      effort: "high",
    });
  });

  it("reloads the catalog from disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "fast-mode-"));
    const file = join(dir, "models.json");
    writeFileSync(file, JSON.stringify(catalog));
    const loaded = createFastModeCatalog(file);
    expect(loaded.getIndex().get("openai/gpt-5.6-sol")?.serviceTier).toBe("priority");
  });
});
