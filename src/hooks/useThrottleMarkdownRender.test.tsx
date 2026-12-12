import { describe, it, expect, vi, afterEach } from "vitest";
import { render, act } from "@testing-library/react";
import {
  closeUnbalancedFences,
  repairStreamingTailMarkdown,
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

  it("closes unclosed tilde fences as well", () => {
    expect(closeUnbalancedFences("~~~json\n{\"ok\":true}")).toBe("~~~json\n{\"ok\":true}\n~~~");
  });
});

describe("repairStreamingTailMarkdown", () => {
  it("repairs unclosed inline code and bold on the active streaming tail", () => {
    expect(repairStreamingTailMarkdown("正在生成 **核心结论")).toBe("正在生成 **核心结论**");
    expect(repairStreamingTailMarkdown("调用 `renderBlock")).toBe("调用 `renderBlock`");
    expect(repairStreamingTailMarkdown("完整 **加粗** 和 `code`")).toBe("完整 **加粗** 和 `code`");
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

  it("immediately resets without flashing stale text when content switches abruptly", () => {
    vi.useFakeTimers();
    const { getByTestId, rerender } = render(
      <Harness content="旧会话的一段较长流式文本输出" streaming={true} />,
    );
    expect(getByTestId("out").textContent).toBe("旧会话的一段较长流式文本输出");

    rerender(<Harness content="新会话" streaming={true} />);
    expect(getByTestId("out").textContent).toBe("新会话");
  });
});
