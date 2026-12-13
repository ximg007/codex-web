import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import ModelSelector from "./ModelSelector";
import type { Model } from "@/lib/types";

const grok = {
  id: "cursor/grok-4.7@500k",
  model: "cursor/grok-4.7@500k",
  displayName: "Grok 4.7 @ 500k",
  description: "",
  supportedReasoningEfforts: [],
  defaultReasoningEffort: "medium",
  serviceTiers: [{ id: "priority", name: "Fast", description: "1.5x speed, increased usage" }],
  additionalSpeedTiers: ["fast"],
} as unknown as Model;

describe("ModelSelector Fast mode", () => {
  it("shows Fast for a model that offers it and toggles the tier id", () => {
    const onServiceTierChange = vi.fn();
    const { rerender } = render(
      <ModelSelector
        value={{ model: grok.model, modelProvider: "openai" }}
        onChange={vi.fn()}
        serverModels={[grok]}
        serviceTier={null}
        onServiceTierChange={onServiceTierChange}
      />,
    );

    const button = screen.getByRole("button", { name: "Fast 模式已关闭" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);
    expect(onServiceTierChange).toHaveBeenCalledWith("fast");

    rerender(
      <ModelSelector
        value={{ model: grok.model, modelProvider: "openai" }}
        onChange={vi.fn()}
        serverModels={[grok]}
        serviceTier="fast"
        onServiceTierChange={onServiceTierChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fast 模式已开启" }));
    expect(onServiceTierChange).toHaveBeenLastCalledWith(null);
  });

  it("hides Fast when the selected model has no speed tier", () => {
    render(
      <ModelSelector
        value={{ model: "gpt-5", modelProvider: "openai" }}
        onChange={vi.fn()}
        serverModels={[
          {
            ...grok,
            id: "gpt-5",
            model: "gpt-5",
            displayName: "GPT-5",
            serviceTiers: [],
            additionalSpeedTiers: [],
          },
        ]}
        onServiceTierChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /Fast 模式/ })).not.toBeInTheDocument();
  });

  it("marks other models that offer Fast in the list", () => {
    render(
      <ModelSelector
        value={{ model: "gpt-5", modelProvider: "openai" }}
        onChange={vi.fn()}
        serverModels={[
          {
            ...grok,
            id: "gpt-5",
            model: "gpt-5",
            displayName: "GPT-5",
            serviceTiers: [],
            additionalSpeedTiers: [],
          },
          grok,
        ]}
        onServiceTierChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /GPT-5/ }));
    const fastModel = screen.getByRole("button", { name: /Grok 4.7/ });
    expect(fastModel).toHaveTextContent("Fast");
  });
});
