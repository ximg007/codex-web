import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  ContextOverflowBanner,
  PredictionCapsule,
  TurnTelemetryStrip,
} from "./ChatControlStrips";

describe("TurnTelemetryStrip & PredictionCapsule", () => {
  it("renders hook runs, guardian reviews, strict review badge, and toggles details", () => {
    render(
      <TurnTelemetryStrip
        strictReviewRequired={true}
        hookRuns={[
          {
            id: "h1",
            eventName: "preToolUse",
            status: "completed",
            durationMs: 18,
            statusMessage: null,
            outputSummary: "policy ok",
          },
        ]}
        guardianReviews={[
          {
            reviewId: "r1",
            status: "approved",
            riskLevel: "low",
            rationale: "Read-only test command",
            actionLabel: "npm test",
            targetItemId: "cmd-1",
          },
        ]}
      />,
    );

    expect(screen.getByText(/Strict Guardian Review/i)).toBeTruthy();
    expect(screen.getByText(/Hooks: 1/i)).toBeTruthy();
    expect(screen.getByText(/Guardian: 1/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText("preToolUse")).toBeTruthy();
    expect(screen.getByText("18ms")).toBeTruthy();
    expect(screen.getByText("npm test")).toBeTruthy();
    expect(screen.getByText(/Read-only test command/)).toBeTruthy();
  });

  it("accepts or dismisses next-step prediction capsule", () => {
    const onAccept = vi.fn();
    const onDismiss = vi.fn();
    render(
      <PredictionCapsule
        prediction={{ text: "Run vitest and build", sourceTurnId: "t1" }}
        onAccept={onAccept}
        onDismiss={onDismiss}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Run vitest and build/i }));
    expect(onAccept).toHaveBeenCalledWith("Run vitest and build");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss prediction" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("renders ContextOverflowBanner and triggers Compact & Fork recovery actions", () => {
    const onCompact = vi.fn();
    const onFork = vi.fn();
    const onDismiss = vi.fn();
    render(
      <ContextOverflowBanner
        message="CONTEXT_WINDOW_EXCEEDED: 210k tokens"
        compacting={false}
        forking={false}
        turnActive={false}
        onCompact={onCompact}
        onFork={onFork}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByRole("alert", { name: "Context window overflow" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Compact & recover/i }));
    expect(onCompact).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Fork/i }));
    expect(onFork).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss context overflow notice" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
