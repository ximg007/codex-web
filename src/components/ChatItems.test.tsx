import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  MessageItem,
  ReasoningItem,
  FileChangeItem,
  ApprovalCard,
  ServerRequestCard,
  McpToolCallItem,
  WebSearchThreadItem,
  ContextCompactionItem,
  type PendingApproval,
} from "./ChatItems";
import type { RequestId } from "@/lib/types";

// ── MessageItem ─────────────────────────────────────────────────────────

describe("MessageItem", () => {
  it("renders user message text", () => {
    render(<MessageItem role="user" text="Hello, Codex!" />);
    expect(screen.getByText("Hello, Codex!")).toBeDefined();
  });

  it("renders assistant message text", () => {
    render(<MessageItem role="assistant" text="Hello, user!" />);
    expect(screen.getByText("Hello, user!")).toBeDefined();
  });

  it("renders empty text for empty string", () => {
    const { container } = render(<MessageItem role="user" text="" />);
    const paragraph = container.querySelector("p");
    expect(paragraph).toBeTruthy();
    expect(paragraph?.textContent).toBe("");
  });

  it("renders multi-line text", () => {
    render(<MessageItem role="assistant" text="Line 1\nLine 2\nLine 3" />);
    expect(screen.getByText(/Line 1.*Line 2.*Line 3/s)).toBeDefined();
  });
});

// ── ReasoningItem ───────────────────────────────────────────────────────

describe("ReasoningItem", () => {
  it("renders nothing when summary is empty", () => {
    const { container } = render(<ReasoningItem summary={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it("renders 'Reasoning' button", () => {
    render(<ReasoningItem summary={["Step 1", "Step 2"]} />);
    expect(screen.getByText("推理过程")).toBeDefined();
  });

  it("shows summary items when expanded", () => {
    render(<ReasoningItem summary={["Step 1", "Step 2"]} />);
    const button = screen.getByText("推理过程");
    fireEvent.click(button);
    expect(screen.getByText("Step 1")).toBeDefined();
    expect(screen.getByText("Step 2")).toBeDefined();
  });

  it("auto-expands and shows Thinking state when streaming", () => {
    render(
      <ReasoningItem
        summary={["Inspecting protocol"]}
        content={["trace line"]}
        streaming={true}
      />,
    );
    expect(screen.getByText("思考中...")).toBeDefined();
    expect(screen.getByText("Inspecting protocol")).toBeDefined();
    expect(screen.getByText("trace line")).toBeDefined();
  });
});

// ── FileChangeItem ──────────────────────────────────────────────────────

describe("FileChangeItem", () => {
  it("renders nothing when changes array is empty", () => {
    const { container } = render(<FileChangeItem changes={[]} status="pending" />);
    expect(container.innerHTML).toBe("");
  });

  it("shows file count and status", () => {
    render(
      <FileChangeItem
        changes={[
          { path: "src/index.ts", changeKind: "edit" },
          { path: "src/utils.ts", changeKind: "add" },
        ]}
        status="applied"
      />,
    );
    expect(screen.getByText("2 个文件变更")).toBeDefined();
    expect(screen.getByText("(已应用)")).toBeDefined();
  });

  it("shows singular 'file' for one change", () => {
    render(
      <FileChangeItem
        changes={[{ path: "src/index.ts", changeKind: "edit" }]}
        status="applied"
      />,
    );
    expect(screen.getByText("1 个文件变更")).toBeDefined();
  });

  it("shows file paths when expanded", () => {
    render(
      <FileChangeItem
        changes={[
          {
            path: "src/index.ts",
            kind: { type: "update", move_path: null },
            diff: "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;",
          },
          { path: "src/utils.ts", kind: { type: "add" }, diff: "+export const ok = true;" },
        ]}
        status="applied"
      />,
    );
    const button = screen.getByText("2 个文件变更");
    fireEvent.click(button);
    expect(screen.getByText("src/index.ts")).toBeDefined();
    expect(screen.getByText("src/utils.ts")).toBeDefined();
    const diffButtons = screen.getAllByText("差异");
    fireEvent.click(diffButtons[0]);
    expect(screen.getByText("+const a = 2;")).toBeDefined();
  });
});

// ── ApprovalCard ────────────────────────────────────────────────────────

describe("ApprovalCard", () => {
  const mockApproval: PendingApproval = {
    requestId: 1 as RequestId,
    method: "execCommandApproval",
    params: { command: "echo hello" },
  };

  const mockOnResolve: (a: PendingApproval, approved: boolean) => void = () => {};

  it("renders approval title and detail", () => {
    render(<ApprovalCard approval={mockApproval} onResolve={mockOnResolve} />);
    expect(screen.getByText("命令执行审批")).toBeDefined();
    expect(screen.getByText("echo hello")).toBeDefined();
  });

  it("renders v2 Accept and Decline buttons", () => {
    render(<ApprovalCard approval={mockApproval} onResolve={mockOnResolve} />);
    expect(screen.getByText("允许")).toBeDefined();
    expect(screen.getByText("拒绝")).toBeDefined();
  });

  it("renders generic title for unknown methods", () => {
    render(
      <ApprovalCard
        approval={{ requestId: 2 as RequestId, method: "unknownMethod", params: {} }}
        onResolve={mockOnResolve}
      />,
    );
    expect(screen.getByText("需要审批")).toBeDefined();
  });
});

describe("ServerRequestCard v2 protocol payloads", () => {
  it("sends exact v2 decision enums for command approvals", () => {
    const onRespond = vi.fn();
    render(
      <ServerRequestCard
        request={{
          requestId: 101,
          method: "item/commandExecution/requestApproval",
          params: {
            command: "npm test",
            cwd: "/repo",
            proposedExecpolicyAmendment: ["npm", "test"],
          },
        }}
        onRespond={onRespond}
      />,
    );

    fireEvent.click(screen.getByText("允许"));
    expect(onRespond).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestId: 101 }),
      { decision: "accept" },
    );

    fireEvent.click(screen.getByText("本次会话允许"));
    expect(onRespond).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestId: 101 }),
      { decision: "acceptForSession" },
    );

    fireEvent.click(screen.getByText("始终允许此规则"));
    expect(onRespond).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestId: 101 }),
      { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["npm", "test"] } } },
    );

    fireEvent.click(screen.getByText("拒绝"));
    expect(onRespond).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestId: 101 }),
      { decision: "decline" },
    );
  });

  it("submits structured answers for item/tool/requestUserInput", () => {
    const onRespond = vi.fn();
    render(
      <ServerRequestCard
        request={{
          requestId: 202,
          method: "item/tool/requestUserInput",
          params: {
            threadId: "t-1",
            turnId: "turn-1",
            itemId: "item-1",
            isBlocking: true,
            autoResolutionMs: null,
            questions: [
              {
                id: "q1",
                header: "Strategy",
                question: "Pick a route",
                isOther: false,
                isSecret: false,
                options: [
                  { label: "Option C", description: "Deep core" },
                  { label: "Option A", description: "Cosmetic" },
                ],
              },
            ],
          },
        }}
        onRespond={onRespond}
      />,
    );

    fireEvent.click(screen.getByText("Option C"));
    fireEvent.click(screen.getByText("提交回复"));
    expect(onRespond).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 202 }),
      { answers: { q1: { answers: ["Option C"] } } },
    );
  });
});

describe("Zero silent drop items", () => {
  it("renders mcpToolCall, webSearch, and contextCompaction items", () => {
    render(
      <div>
        <McpToolCallItem
          item={{
            type: "mcpToolCall",
            id: "mcp-1",
            server: "github",
            environmentId: null,
            tool: "search_code",
            status: "completed",
            arguments: { q: "codex" },
            appContext: null,
            mcpAppUi: null,
            pluginId: null,
            readOnlyHint: true,
            result: null,
            error: null,
            durationMs: 120,
          }}
        />
        <WebSearchThreadItem item={{ type: "webSearch", id: "ws-1", query: "openclaw ui", action: null, results: null }} />
        <ContextCompactionItem />
      </div>,
    );
    expect(screen.getByText("github/search_code")).toBeDefined();
    expect(screen.getByText("openclaw ui")).toBeDefined();
    expect(screen.getByText("上下文已压缩")).toBeDefined();
  });
});

describe("MessageItem inline edit & resend", () => {
  it("renders edit trigger on user messages and invokes onStartEdit", () => {
    const onStartEdit = vi.fn();
    render(<MessageItem role="user" text="Original prompt" onStartEdit={onStartEdit} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(onStartEdit).toHaveBeenCalledTimes(1);
  });

  it("supports inline editing with attachment preservation, removal, resend, and fork modes", async () => {
    const onSubmitEdit = vi.fn().mockResolvedValue(null);
    const onCancelEdit = vi.fn();
    render(
      <MessageItem
        role="user"
        text="Original prompt"
        isEditing={true}
        editableAttachments={[
          {
            id: "att-1",
            kind: "mention",
            label: "@App.tsx",
            path: "/repo/src/App.tsx",
            input: { type: "mention", name: "App.tsx", path: "/repo/src/App.tsx" },
          },
          {
            id: "att-2",
            kind: "skill",
            label: "$pdf",
            path: "/skills/pdf/SKILL.md",
            input: { type: "skill", name: "pdf", path: "/skills/pdf/SKILL.md" },
          },
        ]}
        onCancelEdit={onCancelEdit}
        onSubmitEdit={onSubmitEdit}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "移除附件 $pdf" }));
    const textarea = screen.getByLabelText("编辑已发送消息") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Updated prompt" } });
    fireEvent.click(screen.getByRole("button", { name: /保存并重跑/ }));

    await waitFor(() =>
      expect(onSubmitEdit).toHaveBeenCalledWith(
        [
          { type: "mention", name: "App.tsx", path: "/repo/src/App.tsx" },
          { type: "text", text: "Updated prompt", text_elements: [] },
        ],
        "Updated prompt",
        "resend",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: /分支重跑/ }));
    await waitFor(() =>
      expect(onSubmitEdit).toHaveBeenCalledWith(
        [
          { type: "mention", name: "App.tsx", path: "/repo/src/App.tsx" },
          { type: "text", text: "Updated prompt", text_elements: [] },
        ],
        "Updated prompt",
        "fork",
      ),
    );

    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(onCancelEdit).toHaveBeenCalledTimes(1);
  });

  it("keeps edited draft intact and displays inline error when onSubmitEdit returns an error", async () => {
    const onSubmitEdit = vi.fn().mockResolvedValue("回退失败：当前轮次忙碌");
    render(
      <MessageItem
        role="user"
        text="Old text"
        isEditing={true}
        onCancelEdit={vi.fn()}
        onSubmitEdit={onSubmitEdit}
      />,
    );

    const textarea = screen.getByLabelText("编辑已发送消息") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Keep this edited draft" } });
    fireEvent.click(screen.getByRole("button", { name: /保存并重跑/ }));

    await waitFor(() => expect(screen.getByText("回退失败：当前轮次忙碌")).toBeDefined());
    expect(textarea.value).toBe("Keep this edited draft");
  });

  it("previews workspace checkpoint diff and forwards restoreCheckpointId when opted in", async () => {
    const onSubmitEdit = vi.fn().mockResolvedValue(null);
    const onPreviewCheckpoint = vi.fn().mockResolvedValue({
      checkpoint: {
        checkpointId: "ckpt-1",
        threadId: "t1",
        turnId: "turn-1",
        repoRoot: "/repo",
        cwd: "/repo",
        treeSha: "abc123",
        headSha: "oldhead",
        branch: "main",
        kind: "pre_turn",
        label: null,
        createdAt: 1700000000000,
      },
      hasChanges: true,
      headChanged: true,
      currentHeadSha: "newhead",
      files: [{ status: "M", path: "src/app.ts" }],
      diffStat: "1 file changed",
      diffPreview: "-broken\n+fixed",
      truncated: false,
    });

    render(
      <MessageItem
        role="user"
        text="Fix login"
        isEditing={true}
        turnCheckpoint={{
          checkpointId: "ckpt-1",
          threadId: "t1",
          turnId: "turn-1",
          repoRoot: "/repo",
          cwd: "/repo",
          treeSha: "abc123",
          headSha: "oldhead",
          branch: "main",
          kind: "pre_turn",
          label: null,
          createdAt: 1700000000000,
        }}
        onCancelEdit={vi.fn()}
        onSubmitEdit={onSubmitEdit}
        onPreviewCheckpoint={onPreviewCheckpoint}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /预览文件差异/ }));
    await waitFor(() => expect(onPreviewCheckpoint).toHaveBeenCalledWith("ckpt-1"));
    await waitFor(() => expect(screen.getByText("src/app.ts")).toBeDefined());
    expect(screen.getByText(/Git HEAD 已发生变动/)).toBeDefined();

    const checkbox = screen.getByRole("checkbox");
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole("button", { name: /保存并重跑/ }));

    await waitFor(() =>
      expect(onSubmitEdit).toHaveBeenCalledWith(
        [{ type: "text", text: "Fix login", text_elements: [] }],
        "Fix login",
        "resend",
        { restoreCheckpointId: "ckpt-1" },
      ),
    );
  });

  it("preserves unsaved inline edit draft when parent re-renders with new editableAttachments array ref", () => {
    const makeAttachments = () => [
      {
        id: "att-1",
        kind: "mention" as const,
        label: "@app.ts",
        path: "/repo/app.ts",
        input: { type: "mention" as const, name: "app.ts", path: "/repo/app.ts" },
      },
    ];
    const { rerender } = render(
      <MessageItem
        role="user"
        text="Original prompt"
        editableAttachments={makeAttachments()}
        isEditing
        onCancelEdit={vi.fn()}
        onSubmitEdit={vi.fn()}
      />,
    );

    const textarea = screen.getByLabelText("编辑已发送消息") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Modified prompt in progress" } });
    expect(textarea.value).toBe("Modified prompt in progress");

    rerender(
      <MessageItem
        role="user"
        text="Original prompt"
        editableAttachments={makeAttachments()}
        isEditing
        onCancelEdit={vi.fn()}
        onSubmitEdit={vi.fn()}
      />,
    );

    expect((screen.getByLabelText("编辑已发送消息") as HTMLTextAreaElement).value).toBe(
      "Modified prompt in progress",
    );
  });

  it("renders KV cache hit-rate micro-badge on completed assistant messages", () => {
    render(
      <MessageItem
        role="assistant"
        text="Done"
        streaming={false}
        cacheMetrics={{
          hitRate: 0.92,
          percentText: "92.0%",
          tier: "high",
          inputTokens: 10000,
          cachedInputTokens: 9200,
          outputTokens: 300,
          reasoningOutputTokens: 0,
          tooltip: "KV 缓存命中 92.0%（前缀缓存健康）",
        }}
      />,
    );

    const badge = screen.getByTestId("turn-cache-badge");
    expect(badge.textContent).toBe("KV 92.0%");
    expect(badge.getAttribute("data-cache-tier")).toBe("high");
    expect(badge.getAttribute("title")).toContain("92.0%");
  });
});
