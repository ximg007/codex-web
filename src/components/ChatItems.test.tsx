import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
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
    expect(screen.getByText("Reasoning")).toBeDefined();
  });

  it("shows summary items when expanded", () => {
    render(<ReasoningItem summary={["Step 1", "Step 2"]} />);
    const button = screen.getByText("Reasoning");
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
    expect(screen.getByText("Thinking...")).toBeDefined();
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
    expect(screen.getByText("2 files changed")).toBeDefined();
    expect(screen.getByText("(applied)")).toBeDefined();
  });

  it("shows singular 'file' for one change", () => {
    render(
      <FileChangeItem
        changes={[{ path: "src/index.ts", changeKind: "edit" }]}
        status="applied"
      />,
    );
    expect(screen.getByText("1 file changed")).toBeDefined();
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
    const button = screen.getByText("2 files changed");
    fireEvent.click(button);
    expect(screen.getByText("src/index.ts")).toBeDefined();
    expect(screen.getByText("src/utils.ts")).toBeDefined();
    const diffButtons = screen.getAllByText("Diff");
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
    expect(screen.getByText("Command execution approval")).toBeDefined();
    expect(screen.getByText("echo hello")).toBeDefined();
  });

  it("renders v2 Accept and Decline buttons", () => {
    render(<ApprovalCard approval={mockApproval} onResolve={mockOnResolve} />);
    expect(screen.getByText("Accept")).toBeDefined();
    expect(screen.getByText("Decline")).toBeDefined();
  });

  it("renders generic title for unknown methods", () => {
    render(
      <ApprovalCard
        approval={{ requestId: 2 as RequestId, method: "unknownMethod", params: {} }}
        onResolve={mockOnResolve}
      />,
    );
    expect(screen.getByText("Approval needed")).toBeDefined();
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

    fireEvent.click(screen.getByText("Accept"));
    expect(onRespond).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestId: 101 }),
      { decision: "accept" },
    );

    fireEvent.click(screen.getByText("Accept for session"));
    expect(onRespond).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestId: 101 }),
      { decision: "acceptForSession" },
    );

    fireEvent.click(screen.getByText("Always allow rule"));
    expect(onRespond).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestId: 101 }),
      { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["npm", "test"] } } },
    );

    fireEvent.click(screen.getByText("Decline"));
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
    fireEvent.click(screen.getByText("Submit response"));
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
    expect(screen.getByText("Context compacted")).toBeDefined();
  });
});
