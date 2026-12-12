import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { ChatComposer } from "./ChatComposer";
import type { SkillMetadata } from "@/lib/types";
import type { UploadProgress } from "@/lib/attachments";

const MOCK_SKILLS: SkillMetadata[] = [
  {
    name: "pdf",
    description: "Read and generate PDF documents",
    path: "/skills/pdf/SKILL.md",
    scope: "user",
    enabled: true,
    pluginId: null,
  },
  {
    name: "disabled-skill",
    description: "Should not appear",
    path: "/skills/disabled/SKILL.md",
    scope: "user",
    enabled: false,
    pluginId: null,
  },
];

function renderComposer(overrides: Partial<React.ComponentProps<typeof ChatComposer>> = {}) {
  const props: React.ComponentProps<typeof ChatComposer> = {
    turnActive: false,
    activeTurnId: null,
    cwd: "/workspace/demo",
    onCwdChange: vi.fn(),
    skills: MOCK_SKILLS,
    onSearchFiles: vi.fn().mockResolvedValue([]),
    onSend: vi.fn(),
    onInterrupt: vi.fn(),
    onSlashCommand: vi.fn(),
    ...overrides,
  };
  return { ...render(<ChatComposer {...props} />), props };
}

describe("ChatComposer", () => {
  it("does not render approval policy or sandbox mode selectors in the toolbar", () => {
    renderComposer();
    expect(screen.queryByLabelText("审批策略")).toBeNull();
    expect(screen.queryByLabelText("沙箱模式")).toBeNull();
  });

  it("opens slash command menu and executes selected command on Enter", () => {
    const { props } = renderComposer();
    const textarea = screen.getByRole("textbox");

    fireEvent.change(textarea, { target: { value: "/comp" } });
    expect(screen.getByText("/compact")).toBeTruthy();

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(props.onSlashCommand).toHaveBeenCalledWith("compact");
  });

  it("attaches an enabled skill via $ trigger and includes it in onSend UserInput[]", () => {
    const { props } = renderComposer();
    const textarea = screen.getByRole("textbox");

    fireEvent.change(textarea, { target: { value: "$pd" } });
    expect(screen.getByText("$pdf")).toBeTruthy();
    expect(screen.queryByText("$disabled-skill")).toBeNull();

    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.change(textarea, { target: { value: "Summarize report" } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(props.onSend).toHaveBeenCalledWith(
      [
        { type: "skill", name: "pdf", path: "/skills/pdf/SKILL.md" },
        { type: "text", text: "Summarize report", text_elements: [] },
      ],
      "Summarize report",
    );
  });

  it("queries fuzzy file search via @ trigger and attaches file mention", async () => {
    const onSearchFiles = vi.fn().mockResolvedValue([
      {
        root: "/workspace/demo",
        path: "src/App.tsx",
        match_type: "file",
        file_name: "App.tsx",
        score: 100,
        indices: null,
      },
    ]);
    const { props } = renderComposer({ onSearchFiles });
    const textarea = screen.getByRole("textbox");

    fireEvent.change(textarea, { target: { value: "Inspect @App" } });
    await waitFor(() => expect(onSearchFiles).toHaveBeenCalledWith("App"));
    await waitFor(() => expect(screen.getByText("src/App.tsx")).toBeTruthy());

    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(props.onSend).toHaveBeenCalledWith(
      [
        { type: "mention", name: "App.tsx", path: "/workspace/demo/src/App.tsx" },
        { type: "text", text: "Inspect", text_elements: [] },
      ],
      "Inspect",
    );
  });

  it("stages uploaded non-image files via onUploadFile and sends them as mention inputs", async () => {
    const onUploadFile = vi.fn().mockResolvedValue({
      path: "/tmp/codex-web/uploads/t1/123-report.csv",
    });
    const { props, container } = renderComposer({ onUploadFile });
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const csvFile = new File(["col1,col2\n1,2"], "report.csv", { type: "text/csv" });

    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    await waitFor(() => expect(onUploadFile).toHaveBeenCalledWith(csvFile));
    await waitFor(() => expect(screen.getByText("report.csv")).toBeTruthy());

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "Analyze this CSV" } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(props.onSend).toHaveBeenCalledWith(
      [
        {
          type: "mention",
          name: "report.csv",
          path: "/tmp/codex-web/uploads/t1/123-report.csv",
        },
        { type: "text", text: "Analyze this CSV", text_elements: [] },
      ],
      "Analyze this CSV",
    );
  });

  it("cleans up staged file via onRemoveStagedFile when attachment chip is removed", async () => {
    const onUploadFile = vi.fn().mockResolvedValue({
      path: "/tmp/codex-web/uploads/t1/123-notes.md",
    });
    const onRemoveStagedFile = vi.fn();
    const { container } = renderComposer({ onUploadFile, onRemoveStagedFile });
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const mdFile = new File(["# Hello"], "notes.md", { type: "text/markdown" });

    fireEvent.change(fileInput, { target: { files: [mdFile] } });
    await waitFor(() =>
      expect(container.querySelector('[title="/tmp/codex-web/uploads/t1/123-notes.md"]')).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole("button", { name: "移除 notes.md" }));
    expect(onRemoveStagedFile).toHaveBeenCalledWith("/tmp/codex-web/uploads/t1/123-notes.md");
    expect(screen.queryByText("notes.md")).toBeNull();
  });

  it("supports drag-and-drop file attachment and rejects oversized files", async () => {
    const onUploadFile = vi.fn().mockResolvedValue({
      path: "/tmp/codex-web/uploads/t1/drop.json",
    });
    const { container } = renderComposer({ onUploadFile });
    const dropTarget = container.querySelector("textarea")!.closest("div.relative")!;
    const jsonFile = new File(['{"ok":true}'], "drop.json", { type: "application/json" });

    fireEvent.dragEnter(dropTarget, {
      dataTransfer: { types: ["Files"], files: [jsonFile] },
    });
    expect(screen.getByText("松开以添加文件或图片附件")).toBeTruthy();

    fireEvent.drop(dropTarget, {
      dataTransfer: { types: ["Files"], files: [jsonFile] },
    });
    await waitFor(() => expect(onUploadFile).toHaveBeenCalledWith(jsonFile));

    const hugeFile = new File(["x"], "huge.bin", { type: "application/octet-stream" });
    Object.defineProperty(hugeFile, "size", { value: 25 * 1024 * 1024 });
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [hugeFile] } });

    await waitFor(() => expect(screen.getByText(/超过 20.0 MB 大小限制/)).toBeTruthy());
  });

  it("shows phased upload progress for files >= 2 MB and removes it when staged", async () => {
    const hooks: {
      report?: (p: UploadProgress) => void;
      finish?: (v: { path: string }) => void;
    } = {};
    const onUploadFile = vi.fn(
      (_file: File, onProgress?: (p: UploadProgress) => void) =>
        new Promise<{ path: string }>((resolve) => {
          hooks.report = onProgress;
          hooks.finish = resolve;
        }),
    );
    const { container } = renderComposer({ onUploadFile });
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const bigFile = new File(["x"], "big.zip", { type: "application/zip" });
    Object.defineProperty(bigFile, "size", { value: 3 * 1024 * 1024 });

    fireEvent.change(fileInput, { target: { files: [bigFile] } });
    await waitFor(() => expect(onUploadFile).toHaveBeenCalledTimes(1));
    expect(hooks.report).toBeTypeOf("function");
    await waitFor(() =>
      expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0"),
    );

    act(() => hooks.report!({ phase: "reading", ratio: 0.45 }));
    expect(screen.getByText("读取 45%")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("45");

    act(() => hooks.report!({ phase: "sending", ratio: 0.8 }));
    expect(screen.getByText("上传 80%")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("80");

    act(() => hooks.report!({ phase: "writing", ratio: null }));
    expect(screen.getByText("写入中…")).toBeTruthy();
    expect(screen.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(false);

    await act(async () => {
      hooks.finish!({ path: "/tmp/codex-web/uploads/t1/123-big.zip" });
    });
    await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
    expect(screen.getByText("big.zip")).toBeTruthy();
    expect(container.querySelector('[title="/tmp/codex-web/uploads/t1/123-big.zip"]')).toBeTruthy();
  });

  it("keeps spinner-only chips without progress tracking for files under 2 MB", async () => {
    const onUploadFile = vi.fn().mockResolvedValue({ path: "/tmp/codex-web/uploads/t1/small.txt" });
    const { container } = renderComposer({ onUploadFile });
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const smallFile = new File(["hi"], "small.txt", { type: "text/plain" });
    Object.defineProperty(smallFile, "size", { value: 2 * 1024 * 1024 - 1 });

    fireEvent.change(fileInput, { target: { files: [smallFile] } });
    await waitFor(() => expect(onUploadFile).toHaveBeenCalledTimes(1));
    expect(onUploadFile.mock.calls[0]).toHaveLength(1);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("shows an explicit error instead of silently dropping files in read-only mode", async () => {
    const onUploadFile = vi.fn();
    const { container } = renderComposer({ onUploadFile, disabled: true });
    const dropTarget = container.querySelector("textarea")!.closest("div.relative")!;
    const file = new File(["a"], "a.txt", { type: "text/plain" });

    fireEvent.drop(dropTarget, { dataTransfer: { types: ["Files"], files: [file] } });

    await waitFor(() =>
      expect(screen.getByText("当前会话为只读快照，无法添加附件。请新建对话后再试。")).toBeTruthy(),
    );
    expect(onUploadFile).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "移除 a.txt" })).toBeNull();
  });

  it("injects quoted text into composer via draftInsert prop", async () => {
    const { rerender, props } = renderComposer();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    rerender(
      <ChatComposer
        {...props}
        draftInsert={{ nonce: 1, text: "> quoted line\n\n" }}
      />,
    );

    await waitFor(() => expect(textarea.value).toBe("> quoted line\n\n"));
  });

  it("scopes draftInsert strictly to the target threadId and never leaks into other threads on remount", async () => {
    sessionStorage.clear();
    const onConsumeDraftInsert = vi.fn();
    const staleInsert = { nonce: 42, text: "> only for thread A\n\n", threadId: "thread-a" };

    const first = renderComposer({
      threadId: "thread-a",
      draftInsert: staleInsert,
      onConsumeDraftInsert,
    });
    const textareaA = screen.getByRole("textbox") as HTMLTextAreaElement;
    await waitFor(() => expect(textareaA.value).toBe("> only for thread A\n\n"));
    expect(onConsumeDraftInsert).toHaveBeenCalledWith(42);
    first.unmount();

    // Remount composer for another thread even if parent still holds the previous draftInsert
    renderComposer({
      threadId: "thread-b",
      draftInsert: staleInsert,
    });
    const textareaB = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textareaB.value).toBe("");
    expect(sessionStorage.getItem("codex-web-draft:thread-b")).toBeNull();
    expect(sessionStorage.getItem("codex-web-draft:thread-a")).toBe("> only for thread A\n\n");
  });

  it("supports queuing follow-up prompts while a turn is active", () => {
    const onQueue = vi.fn();
    renderComposer({ turnActive: true, activeTurnId: "turn-1", onQueue });
    const textarea = screen.getByRole("textbox");

    fireEvent.change(textarea, { target: { value: "Run tests next" } });
    fireEvent.click(screen.getByRole("button", { name: /排队/ }));

    expect(onQueue).toHaveBeenCalledWith(
      [{ type: "text", text: "Run tests next", text_elements: [] }],
      "Run tests next",
    );
  });

  it("activates unsandboxed shell mode on leading ! and calls onRunShellCommand", () => {
    const onRunShellCommand = vi.fn();
    renderComposer({ turnActive: false, onRunShellCommand });
    const textarea = screen.getByRole("textbox");

    fireEvent.change(textarea, { target: { value: "!git status" } });
    expect(screen.getByText(/无沙箱 Shell/i)).toBeTruthy();

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onRunShellCommand).toHaveBeenCalledWith("git status");
  });

  it("restores message text and attachments when onSend returns false", async () => {
    const onSend = vi.fn().mockResolvedValue(false);
    renderComposer({ threadId: "thread-fail", onSend });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "Do not swallow this message" } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(textarea.value).toBe("Do not swallow this message"));
  });

  it("persists unsent draft per thread across remounts and clears it after successful send", async () => {
    sessionStorage.clear();
    const onSend = vi.fn().mockResolvedValue(true);
    const first = renderComposer({ threadId: "thread-draft-1", onSend });
    const firstTextarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    fireEvent.change(firstTextarea, { target: { value: "Draft surviving refresh" } });
    first.unmount();

    renderComposer({ threadId: "thread-draft-1", onSend });
    const restoredTextarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(restoredTextarea.value).toBe("Draft surviving refresh");

    fireEvent.keyDown(restoredTextarea, { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(restoredTextarea.value).toBe(""));
    expect(sessionStorage.getItem("codex-web-draft:thread-draft-1")).toBeNull();
  });

  it("dictates via voice button and Alt+V shortcut, inserting transcribed text into composer", async () => {
    class MockRecognition {
      static latest: MockRecognition | null = null;
      lang = "zh-CN";
      continuous = false;
      interimResults = false;
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start = vi.fn();
      stop = vi.fn(() => {
        this.onend?.();
      });
      abort = vi.fn();
      constructor() {
        MockRecognition.latest = this;
      }
    }

    const win = window as unknown as { webkitSpeechRecognition?: unknown };
    win.webkitSpeechRecognition = MockRecognition;
    try {
      renderComposer({ threadId: "thread-voice-1" });
      const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "请帮我" } });

      fireEvent.click(screen.getByRole("button", { name: "语音录入" }));
      expect(MockRecognition.latest?.start).toHaveBeenCalledTimes(1);

      MockRecognition.latest?.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: { isFinal: false, 0: { transcript: "检查测试" } },
        },
      });
      await waitFor(() => expect(screen.getByText("检查测试")).toBeTruthy());

      MockRecognition.latest?.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: { isFinal: true, 0: { transcript: "检查所有单元测试" } },
        },
      });
      await waitFor(() => expect(textarea.value).toBe("请帮我检查所有单元测试"));

      const firstInstance = MockRecognition.latest;
      fireEvent.keyDown(textarea, { key: "v", altKey: true });
      expect(MockRecognition.latest?.stop).toHaveBeenCalledTimes(1);

      // macOS Option+V emits key='√' with code='KeyV'
      fireEvent.keyDown(textarea, { key: "√", code: "KeyV", altKey: true });
      expect(MockRecognition.latest).not.toBe(firstInstance);
      expect(MockRecognition.latest?.start).toHaveBeenCalledTimes(1);
    } finally {
      delete win.webkitSpeechRecognition;
    }
  });

  it("accepts empty-input prediction via Tab without auto-sending and notifies onDismissPrediction", () => {
    const onDismissPrediction = vi.fn();
    const { props } = renderComposer({
      predictionText: "运行完整构建并重启服务验证",
      onDismissPrediction,
    });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    expect(screen.getByTestId("composer-ghost-suffix").textContent).toBe("运行完整构建并重启服务验证");

    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.value).toBe("运行完整构建并重启服务验证");
    expect(onDismissPrediction).toHaveBeenCalledTimes(1);
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it("supports mid-sentence Tab completion, Cmd+Z undo, Alt+ArrowRight partial accept, Alt+] cycling, and Escape dismiss", () => {
    renderComposer({
      recentUserPrompts: [
        "帮我检查单元测试，然后重跑验证。",
        "帮我检查未提交的 Git 变更并总结风险。",
      ],
    });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "帮我检查", selectionStart: 4 } });
    expect(screen.getByTestId("composer-ghost-suffix").textContent).toBe("单元测试，然后重跑验证。");

    // Cycle to second candidate with Alt+]
    fireEvent.keyDown(textarea, { key: "]", altKey: true });
    expect(screen.getByTestId("composer-ghost-suffix").textContent).toBe("未提交的 Git 变更并总结风险。");

    // Cycle back to first candidate with Alt+[
    fireEvent.keyDown(textarea, { key: "[", altKey: true });
    expect(screen.getByTestId("composer-ghost-suffix").textContent).toBe("单元测试，然后重跑验证。");

    // Partial accept via Alt+ArrowRight takes only the first Chinese clause
    fireEvent.keyDown(textarea, { key: "ArrowRight", altKey: true });
    expect(textarea.value).toBe("帮我检查单元测试，");
    expect(screen.getByTestId("composer-ghost-suffix").textContent).toBe("然后重跑验证。");

    // Full accept remaining suffix via Tab
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.value).toBe("帮我检查单元测试，然后重跑验证。");

    // Cmd+Z immediately reverts the last Tab acceptance
    fireEvent.keyDown(textarea, { key: "z", metaKey: true });
    expect(textarea.value).toBe("帮我检查单元测试，");

    // Escape dismisses ghost text for the current prefix
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(screen.queryByTestId("composer-ghost-suffix")).toBeNull();
  });

  it("never hijacks Tab or Enter during CJK IME composition and yields Tab to active slash popover", () => {
    const { props } = renderComposer({
      recentUserPrompts: ["帮我优化输入栏补全体验"],
    });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "帮我优", selectionStart: 3 } });
    expect(screen.getByTestId("composer-ghost-suffix").textContent).toBe("化输入栏补全体验");

    // IME composition hides ghost and blocks Tab & Enter
    fireEvent.compositionStart(textarea);
    expect(screen.queryByTestId("composer-ghost-suffix")).toBeNull();
    fireEvent.keyDown(textarea, { key: "Tab" });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("帮我优");
    expect(props.onSend).not.toHaveBeenCalled();

    fireEvent.compositionEnd(textarea);
    expect(screen.getByTestId("composer-ghost-suffix").textContent).toBe("化输入栏补全体验");

    // Slash popover retains Tab priority
    fireEvent.change(textarea, { target: { value: "/comp", selectionStart: 5 } });
    expect(screen.queryByTestId("composer-ghost-suffix")).toBeNull();
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(props.onSlashCommand).toHaveBeenCalledWith("compact");
  });

  it("allows mouse click on inline Tab badge and toggling Tab autocomplete off/on", () => {
    renderComposer({
      recentUserPrompts: ["请帮我生成变更摘要"],
    });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "请帮我生", selectionStart: 4 } });
    const badge = screen.getByRole("button", { name: /采纳补全/ });
    fireEvent.mouseDown(badge);
    expect(textarea.value).toBe("请帮我生成变更摘要");

    // Toggle off
    const toggleBtn = screen.getByRole("button", { name: /Tab 自动补全/ });
    fireEvent.click(toggleBtn);
    fireEvent.change(textarea, { target: { value: "请帮我生", selectionStart: 4 } });
    expect(screen.queryByTestId("composer-ghost-suffix")).toBeNull();
    // Restore toggle on so subsequent tests start clean
    fireEvent.click(toggleBtn);
  });

  it("provides instant ghost completion on common Chinese starters and idle empty input, accepting on Tab", () => {
    renderComposer();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    // Idle empty input immediately shows a grounded starter ghost prompt
    const emptyGhost = screen.getByTestId("composer-ghost-suffix").textContent;
    expect(emptyGhost && emptyGhost.length > 4).toBe(true);

    // Common natural Chinese prompt starter "请帮我" immediately yields ghost text
    fireEvent.change(textarea, { target: { value: "请帮我", selectionStart: 3 } });
    const ghostSuffix = screen.getByTestId("composer-ghost-suffix").textContent;
    expect(ghostSuffix && ghostSuffix.length > 2).toBe(true);

    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.value).toBe(`请帮我${ghostSuffix}`);
  });
});
