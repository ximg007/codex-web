import { describe, it, expect } from "vitest";
import {
  getKnownModels,
  getModelInfo,
  supportsReasoning,
  customModelInfo,
  getProviderLabel,
} from "./models";

describe("models registry", () => {
  it("returns known models", () => {
    const models = getKnownModels();
    expect(models.length).toBeGreaterThan(0);
    expect(models.some((m) => m.id === "gpt-4o")).toBe(true);
  });

  it("looks up model info", () => {
    expect(getModelInfo("gpt-4o")?.supportsReasoning).toBe(false);
    expect(getModelInfo("o3-mini")?.supportsReasoning).toBe(true);
    expect(getModelInfo("unknown-model")).toBeUndefined();
  });

  it("heuristic reasoning support", () => {
    expect(supportsReasoning("o3-mini")).toBe(true);
    expect(supportsReasoning("gpt-4o")).toBe(false);
    // kimi-k2.7-code is a known custom model that supports reasoning
    expect(supportsReasoning("kimi-k2.7-code")).toBe(true);
    // experiential/gpt-6.3-astra:free is registered as a reasoning-capable free model
    expect(supportsReasoning("experiential/gpt-6.3-astra:free")).toBe(true);
    // Unknown models default to conservative false
    expect(supportsReasoning("totally-unknown-model")).toBe(false);
  });

  it("creates custom model info", () => {
    const m = customModelInfo("kimi-k2.7-code", "custom");
    expect(m.id).toBe("kimi-k2.7-code");
    expect(m.supportsReasoning).toBe(false);
  });

  it("returns provider label", () => {
    expect(getProviderLabel("openai")).toBe("OpenAI");
    expect(getProviderLabel("experiential")).toBe("Experiential (Free)");
    expect(getProviderLabel("custom")).toBe("自定义");
    expect(getProviderLabel("unknown")).toBe("unknown");
  });
});
