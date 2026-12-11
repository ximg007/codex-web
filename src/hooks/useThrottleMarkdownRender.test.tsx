import { describe, it, expect, vi, afterEach } from "vitest";
import { render, act } from "@testing-library/react";
import {
  closeUnbalancedFences,
  useThrottleMarkdownRender,
} from "./useThrottleMarkdownRender";

function Harness({ content, streaming }: { content: string; streaming: boolean }) {
  const out = useThrottleMarkdownRender(content, streaming);
  return <pre data-testid="out">{out}</pre>;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("closeUnbalancedFences", () => {
  it("closes an unclosed code fence during streaming", () => {
    expect(closeUnbalancedFences("```ts\nconst x = 1;")).toBe("```ts\nconst x = 1;\n```");
  });

  it("leaves balanced code fences untouched", () => {
    const balanced = "```ts\nconst x = 1;\n```";
    expect(closeUnbalancedFences(balanced)).toBe(balanced);
  });
});

describe("useThrottleMarkdownRender", () => {
  it("immediately flushes final exact content when streaming stops", () => {
    const { getByTestId, rerender } = render(<Harness content={"```ts\nlet a"} streaming={true} />);
    expect(getByTestId("out").textContent).toBe("```ts\nlet a\n```");

    rerender(<Harness content={"```ts\nlet a = 1;\n```"} streaming={false} />);
    expect(getByTestId("out").textContent).toBe("```ts\nlet a = 1;\n```");
  });

  it("handles 1,000 rapid streaming updates and converges to exact final text", () => {
    vi.useFakeTimers();
    const { getByTestId, rerender } = render(<Harness content="" streaming={true} />);

    let acc = "";
    for (let idx = 0; idx < 1000; idx++) {
      acc += `w${idx} `;
      rerender(<Harness content={acc} streaming={true} />);
    }

    act(() => {
      vi.runAllTimers();
    });

    expect(getByTestId("out").textContent).toBe(acc);
  });
});
