import { describe, it, expect } from "vitest";
import {
  countMarkdownMedia,
  exportStructuredReportHtml,
  isSafeImageUrl,
  isSafeLinkUrl,
  parseStructuredConclusion,
  splitMarkdownBlocks,
} from "./structured-output";

describe("splitMarkdownBlocks", () => {
  it("keeps fenced code blocks with blank lines intact", () => {
    const md = [
      "Intro paragraph.",
      "",
      "```ts",
      "const a = 1;",
      "",
      "const b = 2;",
      "```",
      "",
      "Closing paragraph.",
    ].join("\n");

    const blocks = splitMarkdownBlocks(md);
    expect(blocks).toHaveLength(3);
    expect(blocks[1]).toContain("const a = 1;\n\nconst b = 2;");
  });
});

describe("URL safety guards", () => {
  it("allows safe image URLs and blocks XSS vectors", () => {
    expect(isSafeImageUrl("https://example.com/a.png")).toBe(true);
    expect(isSafeImageUrl("/uploads/chart.png")).toBe(true);
    expect(isSafeImageUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(isSafeImageUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeImageUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBe(false);
    expect(isSafeImageUrl("//evil.com/x.png")).toBe(false);
  });

  it("allows safe link URLs and blocks javascript:", () => {
    expect(isSafeLinkUrl("https://github.com/vercel/streamdown")).toBe(true);
    expect(isSafeLinkUrl("#sec-1")).toBe(true);
    expect(isSafeLinkUrl("javascript:alert(1)")).toBe(false);
  });
});

describe("parseStructuredConclusion", () => {
  it("returns null for short or single-paragraph replies", () => {
    expect(parseStructuredConclusion("好的，已经完成修改。")).toBeNull();
    expect(
      parseStructuredConclusion("这是一段普通的回复，没有分模块小节，也不包含结构化结论指令，所以应该保持紧凑渲染。"),
    ).toBeNull();
  });

  it("parses natural H2 Markdown with preamble into conclusion-first + modular sections", () => {
    const md = `# 渲染架构升级方案

核心结论：采用 Unified AST 增量记忆化方案，流式耗时降低 60% 以上，并完整保留安全消毒与插件扩展性。

## 模块一：流式渲染引擎

引入块级切分缓存，避免长文 O(N²) 重解析。

| 策略 | 耗时 |
| --- | --- |
| 全量 | 106ms |
| 分块 | 38ms |

## 模块二：多媒体与代码联动

支持图片灯箱与同轮 Diff 跳转：

![架构示意图](https://example.com/arch.png)

\`\`\`ts
export const ok = true;
\`\`\`
`;

    const parsed = parseStructuredConclusion(md);
    expect(parsed).not.toBeNull();
    expect(parsed!.mode).toBe("auto");
    expect(parsed!.title).toBe("渲染架构升级方案");
    expect(parsed!.conclusion).toContain("流式耗时降低 60%");
    expect(parsed!.sections).toHaveLength(2);
    expect(parsed!.sections[0].title).toBe("模块一：流式渲染引擎");
    expect(parsed!.sections[0].badges.tables).toBe(1);
    expect(parsed!.sections[1].badges.images).toBe(1);
    expect(parsed!.sections[1].badges.codeBlocks).toBe(1);
    expect(parsed!.stats).toEqual({
      sectionCount: 2,
      tableCount: 1,
      imageCount: 1,
      codeBlockCount: 1,
      taskCount: 0,
    });
  });

  it("promotes an explicit Chinese conclusion heading and bold sections", () => {
    const md = `**核心结论**
本次改造已完成全部单测与回归验证，建议直接合入主干。

**一、语音与输入联动**
保持语音转录与草稿状态解耦，防止高频输入抖动。

**二、代码修改 Diff 联动**
在结论卡片顶部展示修改文件数与增删行统计，点击直达 Diff。`;

    const parsed = parseStructuredConclusion(md);
    expect(parsed).not.toBeNull();
    expect(parsed!.conclusionTitle).toBe("核心结论");
    expect(parsed!.conclusion).toContain("建议直接合入主干");
    expect(parsed!.sections.map((s) => s.title)).toEqual([
      "一、语音与输入联动",
      "二、代码修改 Diff 联动",
    ]);
  });

  it("parses explicit :::conclusion and :::section directives", () => {
    const md = `:::conclusion[最终结论]
方案 A 以 91.25 分胜出，具备最佳性能与安全平衡。
:::

:::section[性能表现]
- [x] 关闭 detect:true
- [x] 启用块级 memo
:::

:::section[安全消毒]
前置 \`rehype-sanitize\` 清洗所有不可信节点。
:::`;

    const parsed = parseStructuredConclusion(md);
    expect(parsed).not.toBeNull();
    expect(parsed!.mode).toBe("directive");
    expect(parsed!.conclusionTitle).toBe("最终结论");
    expect(parsed!.sections).toHaveLength(2);
    expect(parsed!.stats.taskCount).toBe(2);
  });
});

describe("exportStructuredReportHtml", () => {
  it("generates self-contained XSS-safe HTML with tables, images, and diff badges", () => {
    const md = `核心结论：验证 <script>alert(1)</script> 已被转义，且表格图片正常输出。

## 模块 A

| 列1 | 列2 |
| --- | --- |
| A | B |

## 模块 B

![图1](https://example.com/demo.png)
![坏图](javascript:alert(1))`;

    const parsed = parseStructuredConclusion(md)!;
    const html = exportStructuredReportHtml(parsed, {
      generatedAt: "2026-12-12 15:20",
      fileChanges: { fileCount: 3, added: 120, removed: 15, firstItemKey: "fc-1" },
    });

    expect(html).toContain("<!doctype html>");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("<table>");
    expect(html).toContain('src="https://example.com/demo.png"');
    expect(html).not.toContain('src="javascript:alert(1)"');
    expect(html).toContain("代码修改 3 文件 (+120 / -15)");
  });

  it("counts media accurately", () => {
    const badges = countMarkdownMedia("- [x] done\n![x](https://a.com/b.png)\n```js\n1\n```");
    expect(badges).toEqual({ tables: 0, images: 1, codeBlocks: 1, taskItems: 1 });
  });
});
