import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import ModelSelector from "./ModelSelector";
import { filterModels, getKnownModels, hasReasoningLevels, REASONING_FILTER_EXEMPT } from "@/lib/models";
import type { Model } from "@/lib/types";

const grok = {
  id: "cursor/grok-4.7@500k",
  model: "cursor/grok-4.7@500k",
  displayName: "Grok 4.7 @ 500k",
  description: "",
  supportedReasoningEfforts: [{ reasoningEffort: "high", description: "" }],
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
    fireEvent.click(screen.getByRole("tab", { name: /Cursor/ }));
    const fastModel = screen.getByRole("button", { name: /Grok 4\.7 @ 500k/ });
    expect(fastModel).toHaveTextContent("Fast");
  });

  it("also lists synced Magpie models the server catalog does not have yet", () => {
    const known = getKnownModels();
    const pickable = filterModels(known).flatMap((group) => group.models);
    const extra = pickable.find((model) => model.id !== grok.model);
    expect(extra).toBeDefined();
    render(
      <ModelSelector
        value={{ model: grok.model, modelProvider: "openai" }}
        onChange={vi.fn()}
        serverModels={[grok]}
      />,
    );
    fireEvent.click(screen.getAllByRole("button")[0]);
    fireEvent.change(screen.getByPlaceholderText(/搜索 \d+ 个模型/), { target: { value: extra!.id } });
    expect(screen.getAllByText(extra!.id).length).toBeGreaterThan(0);
  });
});

describe("ModelSelector synced Magpie catalog", () => {
  const known = getKnownModels();

  it("offers Magpie efforts and Fast without a server catalog", () => {
    const model = known.find((m) => m.fastTier && m.reasoningEfforts.includes("high"));
    expect(model).toBeDefined();
    const onEffortChange = vi.fn();
    render(
      <ModelSelector
        value={{ model: model!.id, modelProvider: "magpie" }}
        onChange={vi.fn()}
        effort={null}
        onEffortChange={onEffortChange}
        serviceTier={null}
        onServiceTierChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Fast 模式已关闭" })).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("推理强度"));
    fireEvent.click(screen.getByText("高"));
    expect(onEffortChange).toHaveBeenCalledWith("high");
  });

  it("keeps the configured provider when picking from the synced list", () => {
    const pickable = filterModels(known).flatMap((group) => group.models);
    const [current] = pickable;
    const next = pickable.find(
      (m) => m.id !== current.id && known.filter((other) => other.id.includes(m.id)).length === 1,
    );
    expect(next).toBeDefined();
    const onChange = vi.fn();
    render(<ModelSelector value={{ model: current.id, modelProvider: "magpie" }} onChange={onChange} />);

    fireEvent.click(screen.getAllByRole("button")[0]);
    fireEvent.change(screen.getByPlaceholderText(/搜索 \d+ 个模型/), { target: { value: next!.id } });
    const option = screen.getAllByRole("button").find((button) => {
      const text = button.textContent ?? "";
      return text.startsWith(next!.label) && !text.includes("使用中");
    });
    expect(option).toBeDefined();
    fireEvent.click(option!);
    expect(onChange).toHaveBeenCalledWith({ model: next!.id, modelProvider: "magpie" });
  });
});

describe("ModelSelector provider cascade", () => {
  const known = getKnownModels();
  const groups = filterModels(known);

  function openSelector(model: string) {
    render(<ModelSelector value={{ model, modelProvider: "magpie" }} onChange={vi.fn()} />);
    fireEvent.click(screen.getAllByRole("button")[0]);
  }

  it("lists one tab per provider that has pickable models", () => {
    openSelector(groups[0].models[0].id);
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(
      groups.map((group) => `${group.label}${group.models.length}`),
    );
  });

  it("hides models without reasoning levels", () => {
    const hidden = known.filter((model) => !hasReasoningLevels(model));
    expect(hidden.length).toBeGreaterThan(0);
    openSelector(groups[0].models[0].id);
    const search = screen.getByPlaceholderText(/搜索 \d+ 个模型/);
    for (const model of hidden) {
      fireEvent.change(search, { target: { value: model.id } });
      expect(screen.queryByText(model.id)).not.toBeInTheDocument();
    }
  });

  it("switches the model column by provider and keeps the exempt DeepSeek models", () => {
    openSelector(groups[0].models[0].id);
    fireEvent.click(screen.getByRole("tab", { name: /Google Vertex AI/ }));
    expect(screen.getByRole("tab", { name: /Google Vertex AI/ })).toHaveAttribute("aria-selected", "true");
    for (const id of REASONING_FILTER_EXEMPT) expect(screen.getByText(id)).toBeInTheDocument();
  });

  it("displays level-1 provider count, level-2 model count, Fast badges, and full reasoning efforts", () => {
    openSelector(groups[0].models[0].id);
    expect(screen.getByTestId("provider-level-header")).toHaveTextContent(`一级·供应商${groups.length}`);
    expect(screen.getByTestId("model-level-header")).toHaveTextContent(
      `二级·${groups[0].label}${groups[0].models.length} 个模型`,
    );

    const geminiWebGroup = groups.find((group) => group.id === "gemini-web");
    expect(geminiWebGroup).toBeDefined();
    fireEvent.click(screen.getByRole("tab", { name: /Gemini 网页版/ }));
    expect(screen.getByTestId("model-level-header")).toHaveTextContent(
      `二级·Gemini 网页版${geminiWebGroup!.models.length} 个模型`,
    );
    const hydrogenButton = screen.getByRole("button", { name: /gemini-web\/gemini-4-hydrogen/ });
    expect(hydrogenButton).toHaveTextContent("推理·低/中/高/极高");
  });
});
