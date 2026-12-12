import { describe, it, expect } from "vitest";
import {
  extractEditableUserMessage,
  buildEditedUserInput,
  findPreviousTurnId,
  canEditUserMessage,
} from "./message-edit";
import type { ThreadItem } from "./types";

function makeUserMsg(
  id: string,
  content: Extract<ThreadItem, { type: "userMessage" }>["content"],
): Extract<ThreadItem, { type: "userMessage" }> {
  return { id, type: "userMessage", clientId: null, content };
}

function makeAgentMsg(id: string, text: string): Extract<ThreadItem, { type: "agentMessage" }> {
  return {
    id,
    type: "agentMessage",
    text,
    phase: null,
    moderation: null,
    memoryCitation: null,
    delivery: null,
    questions: null,
  };
}

describe("message-edit helpers", () => {
  it("extracts text and preserves non-text attachments from a userMessage item", () => {
    const item = makeUserMsg("u1", [
      { type: "mention", name: "App.tsx", path: "/repo/src/App.tsx" },
      { type: "skill", name: "pdf", path: "/skills/pdf/SKILL.md" },
      { type: "image", url: "data:image/png;base64,AAA" },
      { type: "localImage", path: "/tmp/shot.png" },
      { type: "text", text: "First line", text_elements: [] },
      { type: "text", text: "Second line", text_elements: [] },
    ]);

    const extracted = extractEditableUserMessage(item);
    expect(extracted.text).toBe("First line\nSecond line");
    expect(extracted.attachments).toHaveLength(4);
    expect(extracted.attachments.map((a) => a.kind)).toEqual([
      "mention",
      "skill",
      "image",
      "image",
    ]);
    expect(extracted.attachments[0].label).toBe("@App.tsx");
    expect(extracted.attachments[1].label).toBe("$pdf");
    expect(extracted.attachments[2].url).toBe("data:image/png;base64,AAA");
    expect(extracted.attachments[3].path).toBe("/tmp/shot.png");
  });

  it("marks staged upload mentions as file kind", () => {
    const item = makeUserMsg("u2", [
      { type: "mention", name: "report.csv", path: "/Users/me/.codex/uploads/t1/123-report.csv" },
      { type: "text", text: "Check CSV", text_elements: [] },
    ]);

    const extracted = extractEditableUserMessage(item);
    expect(extracted.attachments[0]).toMatchObject({
      kind: "file",
      label: "report.csv",
      path: "/Users/me/.codex/uploads/t1/123-report.csv",
    });
  });

  it("builds edited UserInput[] keeping remaining attachments before updated text", () => {
    const item = makeUserMsg("u1", [
      { type: "mention", name: "App.tsx", path: "/repo/src/App.tsx" },
      { type: "skill", name: "pdf", path: "/skills/pdf/SKILL.md" },
      { type: "text", text: "Old prompt", text_elements: [] },
    ]);
    const { attachments } = extractEditableUserMessage(item);
    const kept = [attachments[0]];

    const built = buildEditedUserInput("  New prompt with fix  ", kept);
    expect(built.displayText).toBe("New prompt with fix");
    expect(built.parts).toEqual([
      { type: "mention", name: "App.tsx", path: "/repo/src/App.tsx" },
      { type: "text", text: "New prompt with fix", text_elements: [] },
    ]);
  });

  it("allows attachment-only edited submission when text is blank", () => {
    const item = makeUserMsg("u1", [{ type: "image", url: "data:image/png;base64,AAA" }]);
    const { attachments } = extractEditableUserMessage(item);
    const built = buildEditedUserInput("   ", attachments);
    expect(built.parts).toEqual([{ type: "image", url: "data:image/png;base64,AAA" }]);
    expect(built.displayText).toBe("图片");
  });

  it("finds previous turn id across multi-item turns and returns null for first turn", () => {
    const items: ThreadItem[] = [
      makeUserMsg("i1", [{ type: "text", text: "t1", text_elements: [] }]),
      makeAgentMsg("i2", "a1"),
      makeUserMsg("i3", [{ type: "text", text: "t2", text_elements: [] }]),
      makeAgentMsg("i4", "a2"),
      makeUserMsg("i5", [{ type: "text", text: "t3", text_elements: [] }]),
    ];
    const itemTurnIds: Record<string, string> = {
      i1: "turn-1",
      i2: "turn-1",
      i3: "turn-2",
      i4: "turn-2",
      i5: "turn-3",
    };

    expect(findPreviousTurnId(items, itemTurnIds, "turn-1")).toBeNull();
    expect(findPreviousTurnId(items, itemTurnIds, "turn-2")).toBe("turn-1");
    expect(findPreviousTurnId(items, itemTurnIds, "turn-3")).toBe("turn-2");
    expect(findPreviousTurnId(items, itemTurnIds, "turn-missing")).toBeNull();
  });

  it("guards editability on turnId, readOnlyMode, and connection state", () => {
    expect(
      canEditUserMessage({ itemTurnId: "turn-1", readOnlyMode: false, connectionOpen: true }),
    ).toBe(true);
    expect(
      canEditUserMessage({ itemTurnId: undefined, readOnlyMode: false, connectionOpen: true }),
    ).toBe(false);
    expect(
      canEditUserMessage({ itemTurnId: "turn-1", readOnlyMode: true, connectionOpen: true }),
    ).toBe(false);
    expect(
      canEditUserMessage({ itemTurnId: "turn-1", readOnlyMode: false, connectionOpen: false }),
    ).toBe(false);
  });
});
