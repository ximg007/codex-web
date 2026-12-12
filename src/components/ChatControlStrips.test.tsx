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

    expect(screen.getByText(/严格守护审查/)).toBeTruthy();
    expect(screen.getByText(/钩子：1/)).toBeTruthy();
    expect(screen.getByText(/守护审查：1/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "详情" }));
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

    fireEvent.click(screen.getByRole("button", { name: "关闭建议" }));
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

    expect(screen.getByRole("alert", { name: "上下文窗口溢出" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /压缩并恢复/ }));
    expect(onCompact).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /创建分支/ }));
    expect(onFork).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "关闭上下文溢出提示" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
