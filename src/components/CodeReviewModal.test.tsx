import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { CodeReviewModal } from "./CodeReviewModal";

describe("CodeReviewModal", () => {
  it("submits uncommittedChanges inline and baseBranch in separate thread", () => {
    const onStart = vi.fn();
    const onClose = vi.fn();

    render(<CodeReviewModal open={true} busy={false} onClose={onClose} onStartReview={onStart} />);

    // Default target: uncommittedChanges, inline
    fireEvent.click(screen.getByRole("button", { name: "开始代码评审" }));
    expect(onStart).toHaveBeenCalledWith({ type: "uncommittedChanges" }, "inline");

    // Switch to baseBranch + separate thread
    fireEvent.click(screen.getByText("对比基准分支"));
    const branchInput = screen.getByPlaceholderText("例如：main");
    fireEvent.change(branchInput, { target: { value: "develop" } });
    fireEvent.click(screen.getByLabelText("在独立评审会话中运行（不打断当前对话）"));
    fireEvent.click(screen.getByRole("button", { name: "开始代码评审" }));

    expect(onStart).toHaveBeenLastCalledWith({ type: "baseBranch", branch: "develop" }, "detached");
  });
});
