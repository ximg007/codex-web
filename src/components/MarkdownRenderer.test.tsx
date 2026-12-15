import { describe, it, expect, vi, beforeEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { extractNodeText } from "@/lib/react-node-text";
import { StructuredConclusionView } from "./StructuredConclusionView";

const writeTextMock = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  writeTextMock.mockClear();
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: writeTextMock },
    configurable: true,
  });
});

describe("MarkdownRenderer", () => {
  it("sanitizes dangerous HTML/links while keeping hljs syntax highlighting and real code copy", () => {
    const md = [
      "安全链接：[GitHub](https://github.com)",
      "",
      "恶意链接：[点我](javascript:alert(1))",
      "",
      "<script>window.__xss = 1</script>",
      "",
      "```typescript",
      "const answer: number = 42;",
      "```",
    ].join("\n");

    const { container } = render(<MarkdownRenderer content={md} />);

    expect(container.querySelector("script")).toBeNull();
    const links = Array.from(container.querySelectorAll("a"));
    expect(links.some((a) => a.getAttribute("href") === "https://github.com")).toBe(true);
    expect(links.some((a) => (a.getAttribute("href") || "").startsWith("javascript:"))).toBe(false);

    // hljs spans preserved after rehype-sanitize -> rehype-highlight
    expect(container.querySelector(".hljs-keyword, .hljs-number")).not.toBeNull();

    // Copy button extracts actual code text, never "[object Object]"
    const copyBtn = screen.getByRole("button", { name: "复制" });
    fireEvent.click(copyBtn);
    expect(writeTextMock).toHaveBeenCalledWith("const answer: number = 42;");
  });

  it("renders zoomable safe images with lightbox and blocks unsafe image src", () => {
    const md = [
      "![架构图](https://example.com/diagram.png)",
      "",
      "![坏图](javascript:alert(1))",
    ].join("\n");

    render(<MarkdownRenderer content={md} />);

    const img = screen.getByAltText("架构图");
    expect(img).toBeInTheDocument();
    expect(screen.queryByAltText("坏图")).toBeNull();

    fireEvent.click(img.closest("button")!);
    expect(screen.getByRole("dialog", { name: "架构图" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "架构图" })).toBeNull();
  });

  it("copies GFM table as CSV and Markdown", () => {
    const md = "| 方案 | 得分 |\n| --- | --- |\n| 方案A | 91.25 |\n| 方案B | 85.25 |";
    render(<MarkdownRenderer content={md} />);

    fireEvent.click(screen.getByRole("button", { name: "复制 CSV" }));
    expect(writeTextMock).toHaveBeenCalledWith("方案,得分\n方案A,91.25\n方案B,85.25");

    fireEvent.click(screen.getByRole("button", { name: "复制 MD" }));
    expect(writeTextMock).toHaveBeenCalledWith(
      "| 方案 | 得分 |\n| --- | --- |\n| 方案A | 91.25 |\n| 方案B | 85.25 |",
    );
  });

  it("extractNodeText flattens nested React elements", () => {
    expect(
      extractNodeText([
        <span key="1">const</span>,
        " ",
        <span key="2">
          <em>x</em> = 1;
        </span>,
      ]),
    ).toBe("const x = 1;");
  });
});

describe("StructuredConclusionView", () => {
  const structuredSample = `# 升级总结

核心结论：已完成方案 A 落地，流式渲染提速 2.7x，安全消毒与多媒体完整生效。

## 模块一：流式与性能

| 指标 | 数值 |
| --- | --- |
| 提速 | 2.7x |

## 模块二：多媒体与安全

![效果图](https://example.com/preview.png)

\`\`\`ts
export const ready = true;
\`\`\`
`;

  it("renders conclusion-first layout, toggles sections, triggers diff jump, and switches raw view", () => {
    const onJump = vi.fn();
    render(
      <StructuredConclusionView
        content={structuredSample}
        fileChanges={{ fileCount: 4, added: 210, removed: 18, firstItemKey: "fc-9" }}
        onJumpToFileChange={onJump}
      />,
    );

    expect(screen.getByTestId("structured-conclusion-view")).toBeInTheDocument();
    expect(screen.getByTestId("structured-conclusion-summary")).toHaveTextContent("流式渲染提速 2.7x");
    expect(screen.getAllByTestId("structured-section-card")).toHaveLength(2);

    // Diff linkage jump
    fireEvent.click(screen.getByTestId("structured-diff-jump"));
    expect(onJump).toHaveBeenCalledWith("fc-9");

    // Collapse all & expand all
    fireEvent.click(screen.getByRole("button", { name: "全部收起" }));
    expect(screen.getByRole("button", { name: "全部展开" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "全部展开" }));
    expect(screen.getByRole("button", { name: "全部收起" })).toBeInTheDocument();

    // Switch to raw view and back
    fireEvent.click(screen.getByRole("button", { name: "原文" }));
    expect(screen.getByTestId("structured-raw-view")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "切换结构化网页视图" }));
    expect(screen.getByTestId("structured-conclusion-view")).toBeInTheDocument();
  });

  it("keeps short replies compact without structured frame", () => {
    render(<StructuredConclusionView content="收到，已更新配置。" />);
    expect(screen.queryByTestId("structured-conclusion-view")).toBeNull();
    expect(screen.getByText("收到，已更新配置。")).toBeInTheDocument();
  });
});
