import { memo, useCallback, type MouseEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { StreamingReasoningState } from "@/lib/thread-reducer";
import type { ThreadItem } from "@/lib/types";
import {
  MessageItem,
  CommandItem,
  FileChangeItem,
  ReasoningItem,
  PlanItem,
  McpToolCallItem,
  WebSearchThreadItem,
  CollabAgentItem,
  ContextCompactionItem,
  GenericThreadItem,
} from "@/components/ChatItems";

export interface MessageContextMenuOptions {
  role: "user" | "assistant";
  text: string;
  streaming?: boolean;
  itemTurnId?: string;
}

interface ThreadTimelineItemProps {
  item: ThreadItem;
  itemKey: string;
  itemTurnId?: string;
  isSearchHit: boolean;
  turnActive: boolean;
  readOnlyMode: boolean;
  streamingText?: string;
  streamingReasoning?: StreamingReasoningState;
  streamingCommandOutput?: string;
  streamingPlan?: string;
  streamingMcpProgress?: string[];
  onRevertBeforeTurn: (turnId: string) => void;
  onFork: (turnId: string) => void;
  onOpenMessageContextMenu: (
    e: MouseEvent<HTMLDivElement>,
    options: MessageContextMenuOptions,
  ) => void;
}

export const ThreadTimelineItem = memo(function ThreadTimelineItem({
  item,
  itemKey,
  itemTurnId,
  isSearchHit,
  turnActive,
  readOnlyMode,
  streamingText,
  streamingReasoning,
  streamingCommandOutput,
  streamingPlan,
  streamingMcpProgress,
  onRevertBeforeTurn,
  onFork,
  onOpenMessageContextMenu,
}: ThreadTimelineItemProps) {
  const handleRevert = useCallback(() => {
    if (itemTurnId) onRevertBeforeTurn(itemTurnId);
  }, [itemTurnId, onRevertBeforeTurn]);

  const handleFork = useCallback(() => {
    if (itemTurnId) onFork(itemTurnId);
  }, [itemTurnId, onFork]);

  const wrapItem = (node: ReactNode) => {
    if (!node) return null;
    return (
      <div
        data-thread-item-id={itemKey}
        className={cn(isSearchHit && "rounded-lg ring-2 ring-accent/60 bg-accent/5")}
      >
        {node}
      </div>
    );
  };

  switch (item.type) {
    case "userMessage": {
      const textParts: string[] = [];
      const attachments: Array<{
        kind: "mention" | "skill" | "image" | "file";
        label: string;
        url?: string;
        path?: string;
      }> = [];
      for (const part of item.content) {
        if (part.type === "text") {
          textParts.push(part.text);
        } else if (part.type === "mention") {
          const isStagedUpload = part.path.includes("/uploads/");
          attachments.push({
            kind: isStagedUpload ? "file" : "mention",
            label: isStagedUpload ? part.name : `@${part.name}`,
            path: part.path,
          });
        } else if (part.type === "skill") {
          attachments.push({ kind: "skill", label: `$${part.name}`, path: part.path });
        } else if (part.type === "image") {
          attachments.push({
            kind: "image",
            label: "image",
            url: "url" in part ? part.url : undefined,
          });
        } else if (part.type === "localImage") {
          attachments.push({ kind: "image", label: part.path, path: part.path });
        }
      }
      const joinedText = textParts.join("\n");
      return wrapItem(
        <MessageItem
          role="user"
          text={joinedText}
          attachments={attachments}
          onRevertBefore={itemTurnId && !turnActive && !readOnlyMode ? handleRevert : undefined}
          onContextMenu={(e) =>
            onOpenMessageContextMenu(e, {
              role: "user",
              text: joinedText,
              itemTurnId,
            })
          }
        />,
      );
    }
    case "agentMessage": {
      const isStreaming = streamingText !== undefined;
      const displayText = isStreaming ? streamingText : item.text;
      if (!displayText && !isStreaming) return null;
      return wrapItem(
        <MessageItem
          role="assistant"
          text={displayText}
          streaming={isStreaming}
          onForkHere={itemTurnId && !turnActive ? handleFork : undefined}
          onContextMenu={(e) =>
            onOpenMessageContextMenu(e, {
              role: "assistant",
              text: displayText,
              streaming: isStreaming,
              itemTurnId,
            })
          }
        />,
      );
    }
    case "reasoning": {
      const durationMs =
        item.startedAtMs && item.completedAtMs
          ? Math.max(0, item.completedAtMs - item.startedAtMs)
          : null;
      return wrapItem(
        <ReasoningItem
          summary={streamingReasoning ? streamingReasoning.summary : item.summary}
          content={streamingReasoning ? streamingReasoning.content : item.content}
          streaming={Boolean(streamingReasoning)}
          durationMs={durationMs}
        />,
      );
    }
    case "commandExecution":
      return wrapItem(<CommandItem item={item} liveOutput={streamingCommandOutput} />);
    case "fileChange":
      return wrapItem(<FileChangeItem changes={item.changes} status={item.status} />);
    case "plan":
      return wrapItem(
        <PlanItem
          text={streamingPlan !== undefined ? streamingPlan : item.text}
          streaming={streamingPlan !== undefined}
        />,
      );
    case "mcpToolCall":
      return wrapItem(<McpToolCallItem item={item} progress={streamingMcpProgress} />);
    case "webSearch":
      return wrapItem(<WebSearchThreadItem item={item} />);
    case "collabAgentToolCall":
      return wrapItem(<CollabAgentItem item={item} />);
    case "contextCompaction":
      return wrapItem(<ContextCompactionItem />);
    default:
      return wrapItem(<GenericThreadItem item={item} />);
  }
});
