import { memo, useCallback, useMemo, type MouseEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  canEditUserMessage,
  extractEditableUserMessage,
} from "@/lib/message-edit";
import type { StreamingReasoningState } from "@/lib/thread-reducer";
import type { TurnTiming } from "@/lib/thread-reducer";
import type { ThreadItem, UserInput } from "@/lib/types";
import type { CheckpointPreview, TurnCheckpoint } from "@/lib/checkpoints";
import type { TurnFileChangeSummary } from "@/lib/structured-output";
import type { TokenUsageBreakdown } from "@/lib/protocol/generated/v2/TokenUsageBreakdown";
import { computeTurnCacheMetrics } from "@/lib/cache-telemetry";
import {
  resolveItemDurationMs,
  resolveItemTimestampMs,
  resolveTurnDurationMs,
} from "@/lib/timing";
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
import { CommentaryMilestone } from "@/components/ProcessTraceGroup";

export interface MessageContextMenuOptions {
  itemKey: string;
  role: "user" | "assistant";
  text: string;
  streaming?: boolean;
  itemTurnId?: string;
  pinned?: boolean;
}

interface ThreadTimelineItemProps {
  item: ThreadItem;
  itemKey: string;
  itemTurnId?: string;
  turnTiming?: TurnTiming;
  turnTokenUsage?: TokenUsageBreakdown | null;
  isLastAssistantInTurn?: boolean;
  turnCheckpoint?: TurnCheckpoint | null;
  turnFileChanges?: TurnFileChangeSummary | null;
  isSearchHit: boolean;
  isEditing?: boolean;
  isPinned?: boolean;
  compactCommentary?: boolean;
  defaultExpandReasoning?: boolean;
  connectionOpen?: boolean;
  turnActive: boolean;
  readOnlyMode: boolean;
  streamingText?: string;
  streamingReasoning?: StreamingReasoningState;
  streamingCommandOutput?: string;
  streamingPlan?: string;
  streamingMcpProgress?: string[];
  onStartEditMessage?: (itemKey: string) => void;
  onCancelEditMessage?: () => void;
  onSubmitEditMessage?: (
    turnId: string,
    parts: UserInput[],
    displayText: string,
    mode: "resend" | "fork",
    options?: { restoreCheckpointId?: string },
  ) => Promise<string | null | void>;
  onPreviewCheckpoint?: (checkpointId: string) => Promise<CheckpointPreview>;
  onJumpToFileChange?: (itemKey: string) => void;
  onTogglePinItem?: (itemId: string) => void;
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
  turnTiming,
  turnTokenUsage = null,
  isLastAssistantInTurn = false,
  turnCheckpoint = null,
  turnFileChanges = null,
  isSearchHit,
  isEditing = false,
  isPinned = false,
  compactCommentary = false,
  defaultExpandReasoning = false,
  connectionOpen = true,
  turnActive,
  readOnlyMode,
  streamingText,
  streamingReasoning,
  streamingCommandOutput,
  streamingPlan,
  streamingMcpProgress,
  onStartEditMessage,
  onCancelEditMessage,
  onSubmitEditMessage,
  onPreviewCheckpoint,
  onJumpToFileChange,
  onTogglePinItem,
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

  const handleStartEdit = useCallback(() => {
    onStartEditMessage?.(itemKey);
  }, [itemKey, onStartEditMessage]);

  const handleTogglePin = useCallback(() => {
    if (item.id && onTogglePinItem) onTogglePinItem(item.id);
  }, [item.id, onTogglePinItem]);

  const editableUserMessage = useMemo(
    () => (item.type === "userMessage" ? extractEditableUserMessage(item) : null),
    [item],
  );
  const handleSubmitEdit = useCallback(
    (
      parts: UserInput[],
      displayText: string,
      mode: "resend" | "fork",
      options?: { restoreCheckpointId?: string },
    ) => {
      if (!itemTurnId || !onSubmitEditMessage) return;
      return onSubmitEditMessage(itemTurnId, parts, displayText, mode, options);
    },
    [itemTurnId, onSubmitEditMessage],
  );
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
      const { text: joinedText, attachments } =
        editableUserMessage ?? extractEditableUserMessage(item);
      const editable = canEditUserMessage({ itemTurnId, readOnlyMode, connectionOpen });
      const timestampMs = resolveItemTimestampMs(item, turnTiming, false);
      return wrapItem(
        <MessageItem
          role="user"
          text={joinedText}
          timestampMs={timestampMs}
          attachments={attachments}
          editableAttachments={attachments}
          turnCheckpoint={turnCheckpoint}
          isEditing={isEditing}
          pinned={isPinned}
          onStartEdit={editable && onStartEditMessage ? handleStartEdit : undefined}
          onCancelEdit={onCancelEditMessage}
          onSubmitEdit={editable && onSubmitEditMessage ? handleSubmitEdit : undefined}
          onPreviewCheckpoint={onPreviewCheckpoint}
          onTogglePin={item.id && onTogglePinItem ? handleTogglePin : undefined}
          onRevertBefore={itemTurnId && !turnActive && !readOnlyMode ? handleRevert : undefined}
          onContextMenu={(e) =>
            onOpenMessageContextMenu(e, {
              itemKey,
              role: "user",
              text: joinedText,
              itemTurnId,
              pinned: isPinned,
            })
          }
        />,
      );
    }
    case "agentMessage": {
      const isStreaming = streamingText !== undefined;
      const displayText = isStreaming ? streamingText : item.text;
      if (!displayText && !isStreaming) return null;
      const timestampMs = resolveItemTimestampMs(item, turnTiming, !isStreaming);
      const startedAtMs = item.startedAtMs ?? turnTiming?.startedAtMs ?? null;
      const durationMs = !isStreaming
        ? (isLastAssistantInTurn
            ? (resolveTurnDurationMs(turnTiming) ?? resolveItemDurationMs(item))
            : resolveItemDurationMs(item))
        : null;
      const cacheMetrics =
        !isStreaming && isLastAssistantInTurn
          ? computeTurnCacheMetrics(turnTokenUsage)
          : null;
      if (compactCommentary) {
        return wrapItem(
          <CommentaryMilestone
            text={displayText}
            streaming={isStreaming}
            timestampMs={timestampMs}
            onContextMenu={(e) =>
              onOpenMessageContextMenu(e, {
                itemKey,
                role: "assistant",
                text: displayText,
                streaming: isStreaming,
                itemTurnId,
              })
            }
          />,
        );
      }
      return wrapItem(
        <MessageItem
          role="assistant"
          text={displayText}
          streaming={isStreaming}
          pinned={isPinned}
          timestampMs={timestampMs}
          startedAtMs={startedAtMs}
          durationMs={durationMs}
          cacheMetrics={cacheMetrics}
          turnFileChanges={isLastAssistantInTurn ? turnFileChanges : null}
          onJumpToFileChange={onJumpToFileChange}
          onTogglePin={item.id && onTogglePinItem ? handleTogglePin : undefined}
          onForkHere={itemTurnId && !turnActive ? handleFork : undefined}
          onContextMenu={(e) =>
            onOpenMessageContextMenu(e, {
              itemKey,
              role: "assistant",
              text: displayText,
              streaming: isStreaming,
              itemTurnId,
              pinned: isPinned,
            })
          }
        />,
      );
    }
    case "reasoning": {
      const startedAtMs = streamingReasoning?.startedAtMs ?? item.startedAtMs ?? null;
      const completedAtMs = item.completedAtMs ?? null;
      const durationMs =
        startedAtMs !== null && completedAtMs !== null
          ? Math.max(0, completedAtMs - startedAtMs)
          : null;
      return wrapItem(
        <ReasoningItem
          summary={streamingReasoning ? streamingReasoning.summary : item.summary}
          content={streamingReasoning ? streamingReasoning.content : item.content}
          streaming={Boolean(streamingReasoning)}
          defaultExpanded={defaultExpandReasoning}
          durationMs={durationMs}
          startedAtMs={startedAtMs}
          completedAtMs={completedAtMs}
        />,
      );
    }
    case "commandExecution":
      return wrapItem(<CommandItem item={item} liveOutput={streamingCommandOutput} />);
    case "fileChange":
      return wrapItem(
        <FileChangeItem
          changes={item.changes}
          status={item.status}
          startedAtMs={item.startedAtMs ?? null}
          completedAtMs={item.completedAtMs ?? null}
        />,
      );
    case "plan":
      return wrapItem(
        <PlanItem
          text={streamingPlan !== undefined ? streamingPlan : item.text}
          streaming={streamingPlan !== undefined}
          startedAtMs={item.startedAtMs ?? null}
          completedAtMs={item.completedAtMs ?? null}
        />,
      );
    case "mcpToolCall":
      return wrapItem(<McpToolCallItem item={item} progress={streamingMcpProgress} />);
    case "webSearch":
      return wrapItem(<WebSearchThreadItem item={item} />);
    case "collabAgentToolCall":
      return wrapItem(<CollabAgentItem item={item} />);
    case "contextCompaction":
      return wrapItem(
        <ContextCompactionItem timestampMs={resolveItemTimestampMs(item, turnTiming, false)} />,
      );
    default:
      return wrapItem(<GenericThreadItem item={item} />);
  }
});
