import type { ThreadItem, UserInput } from "@/lib/types";

export interface EditableMessageAttachment {
  id: string;
  kind: "mention" | "skill" | "image" | "file";
  label: string;
  url?: string;
  path?: string;
  input: UserInput;
}

export interface ExtractedUserMessage {
  text: string;
  attachments: EditableMessageAttachment[];
}

export function extractEditableUserMessage(
  item: Extract<ThreadItem, { type: "userMessage" }>,
): ExtractedUserMessage {
  const textParts: string[] = [];
  const attachments: EditableMessageAttachment[] = [];

  item.content.forEach((part, index) => {
    if (part.type === "text") {
      textParts.push(part.text);
    } else if (part.type === "mention") {
      const isStagedUpload = part.path.includes("/uploads/");
      attachments.push({
        id: `att-mention-${index}-${part.path}`,
        kind: isStagedUpload ? "file" : "mention",
        label: isStagedUpload ? part.name : `@${part.name}`,
        path: part.path,
        input: part,
      });
    } else if (part.type === "skill") {
      attachments.push({
        id: `att-skill-${index}-${part.path}`,
        kind: "skill",
        label: `$${part.name}`,
        path: part.path,
        input: part,
      });
    } else if (part.type === "image") {
      attachments.push({
        id: `att-img-${index}`,
        kind: "image",
        label: "图片",
        url: "url" in part ? part.url : undefined,
        input: part,
      });
    } else if (part.type === "localImage") {
      attachments.push({
        id: `att-localimg-${index}-${part.path}`,
        kind: "image",
        label: part.path,
        path: part.path,
        input: part,
      });
    }
  });

  return {
    text: textParts.join("\n"),
    attachments,
  };
}

export function buildEditedUserInput(
  editedText: string,
  keptAttachments: EditableMessageAttachment[],
): { parts: UserInput[]; displayText: string } {
  const trimmed = editedText.trim();
  const parts: UserInput[] = keptAttachments.map((att) => att.input);
  if (trimmed) {
    parts.push({ type: "text", text: trimmed, text_elements: [] });
  }
  const displayText =
    trimmed || keptAttachments.map((att) => att.label).join(" ");
  return { parts, displayText };
}

export function findPreviousTurnId(
  items: ThreadItem[],
  itemTurnIds: Record<string, string>,
  targetTurnId: string,
): string | null {
  let previousTurnId: string | null = null;
  let lastSeenTurnId: string | null = null;

  for (const item of items) {
    if (!item.id) continue;
    const currentTurnId = itemTurnIds[item.id];
    if (!currentTurnId) continue;
    if (currentTurnId === targetTurnId) {
      return previousTurnId;
    }
    if (currentTurnId !== lastSeenTurnId) {
      previousTurnId = currentTurnId;
      lastSeenTurnId = currentTurnId;
    }
  }

  return null;
}

export function canEditUserMessage({
  itemTurnId,
  readOnlyMode,
  connectionOpen,
}: {
  itemTurnId?: string;
  readOnlyMode: boolean;
  connectionOpen: boolean;
}): boolean {
  return Boolean(itemTurnId) && !readOnlyMode && connectionOpen;
}
