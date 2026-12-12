import { useCallback, useState, type MouseEvent } from "react";
import {
  Copy,
  Clipboard,
  Quote,
  Pencil,
  RotateCcw,
  GitFork,
  PanelRight,
  Download,
  Plus,
  Paperclip,
  Minimize2,
  FileDiff,
} from "lucide-react";
import { formatQuoteMarkdown } from "@/lib/attachments";
import type { ContextMenuItem, ContextMenuState } from "@/components/ContextMenu";

export function useThreadContextMenu({
  readOnlyMode,
  turnActive,
  itemCount,
  hasTurnDiff,
  forking,
  compacting,
  inspectorOpen,
  showTurnDiff,
  insertIntoComposer,
  onToggleInspector,
  onToggleTurnDiff,
  onNewChat,
  onTriggerAttach,
  onCompact,
  onFork,
  onRevertBeforeTurn,
  onExportMarkdown,
}: {
  readOnlyMode: boolean;
  turnActive: boolean;
  itemCount: number;
  hasTurnDiff: boolean;
  forking: boolean;
  compacting: boolean;
  inspectorOpen: boolean;
  showTurnDiff: boolean;
  insertIntoComposer: (text: string, replace?: boolean) => void;
  onToggleInspector: () => void;
  onToggleTurnDiff: () => void;
  onNewChat: () => void;
  onTriggerAttach: () => void;
  onCompact: () => Promise<void>;
  onFork: (lastTurnId?: string | null) => Promise<void>;
  onRevertBeforeTurn: (turnId: string) => Promise<void>;
  onExportMarkdown: () => void;
}) {
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const openMessageContextMenu = useCallback(
    (
      e: MouseEvent<HTMLDivElement>,
      options: {
        role: "user" | "assistant";
        text: string;
        streaming?: boolean;
        itemTurnId?: string;
      },
    ) => {
      if (e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();

      const selectedText = window.getSelection()?.toString().trim() ?? "";
      const roleLabel = options.role === "user" ? "User" : "Assistant";
      const items: ContextMenuItem[] = [];

      if (selectedText) {
        items.push(
          {
            id: "copy-selection",
            label: "Copy selected text",
            icon: <Copy className="h-3.5 w-3.5" />,
            onSelect: () => {
              navigator.clipboard?.writeText(selectedText).catch(() => {});
            },
          },
          {
            id: "quote-selection",
            label: "Quote selection",
            icon: <Quote className="h-3.5 w-3.5" />,
            disabled: readOnlyMode,
            onSelect: () => insertIntoComposer(formatQuoteMarkdown(selectedText)),
          },
        );
      }

      items.push(
        {
          id: "copy-message",
          label: "Copy message",
          icon: <Copy className="h-3.5 w-3.5" />,
          dividerBefore: selectedText.length > 0,
          disabled: !options.text,
          onSelect: () => {
            navigator.clipboard?.writeText(options.text).catch(() => {});
          },
        },
        {
          id: "copy-markdown",
          label: "Copy as Markdown",
          icon: <Clipboard className="h-3.5 w-3.5" />,
          disabled: !options.text,
          onSelect: () => {
            navigator.clipboard?.writeText(`**${roleLabel}:**\n\n${options.text}`).catch(() => {});
          },
        },
        {
          id: "quote-message",
          label: "Quote into composer",
          icon: <Quote className="h-3.5 w-3.5" />,
          disabled: !options.text || readOnlyMode,
          onSelect: () => insertIntoComposer(formatQuoteMarkdown(options.text)),
        },
      );

      if (options.role === "user" && !options.streaming) {
        items.push({
          id: "edit-reuse",
          label: "Reuse in composer",
          icon: <Pencil className="h-3.5 w-3.5" />,
          dividerBefore: true,
          disabled: !options.text || readOnlyMode,
          onSelect: () => insertIntoComposer(options.text, true),
        });
        if (options.itemTurnId) {
          const turnId = options.itemTurnId;
          items.push({
            id: "revert-before",
            label: "Revert before this turn",
            icon: <RotateCcw className="h-3.5 w-3.5" />,
            danger: true,
            disabled: turnActive || readOnlyMode,
            onSelect: () => {
              void onRevertBeforeTurn(turnId);
            },
          });
        }
      }

      if (options.role === "assistant" && !options.streaming && options.itemTurnId) {
        const turnId = options.itemTurnId;
        items.push({
          id: "fork-here",
          label: "Branch from this turn",
          icon: <GitFork className="h-3.5 w-3.5" />,
          dividerBefore: true,
          disabled: turnActive || forking,
          onSelect: () => {
            void onFork(turnId);
          },
        });
      }

      items.push(
        {
          id: "toggle-inspector",
          label: inspectorOpen ? "Close Inspector" : "Open Inspector",
          icon: <PanelRight className="h-3.5 w-3.5" />,
          dividerBefore: true,
          onSelect: onToggleInspector,
        },
        {
          id: "export-md",
          label: "Export Markdown",
          icon: <Download className="h-3.5 w-3.5" />,
          disabled: itemCount === 0,
          onSelect: onExportMarkdown,
        },
      );

      setContextMenu({ x: e.clientX, y: e.clientY, items });
    },
    [
      readOnlyMode,
      turnActive,
      itemCount,
      forking,
      inspectorOpen,
      insertIntoComposer,
      onRevertBeforeTurn,
      onFork,
      onToggleInspector,
      onExportMarkdown,
    ],
  );

  const openCanvasContextMenu = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, a")) return;
      e.preventDefault();
      const items: ContextMenuItem[] = [
        {
          id: "canvas-new-chat",
          label: "New chat",
          icon: <Plus className="h-3.5 w-3.5" />,
          shortcut: "⇧⌘N",
          onSelect: onNewChat,
        },
        {
          id: "canvas-attach",
          label: "Attach file or image...",
          icon: <Paperclip className="h-3.5 w-3.5" />,
          disabled: readOnlyMode,
          onSelect: onTriggerAttach,
        },
        {
          id: "canvas-compact",
          label: "Compact context",
          icon: <Minimize2 className="h-3.5 w-3.5" />,
          dividerBefore: true,
          disabled: compacting || turnActive || itemCount === 0,
          onSelect: () => {
            void onCompact();
          },
        },
        {
          id: "canvas-inspector",
          label: inspectorOpen ? "Close Inspector" : "Open Inspector",
          icon: <PanelRight className="h-3.5 w-3.5" />,
          onSelect: onToggleInspector,
        },
      ];
      if (hasTurnDiff) {
        items.push({
          id: "canvas-diff",
          label: showTurnDiff ? "Hide Turn Diff" : "Show Turn Diff",
          icon: <FileDiff className="h-3.5 w-3.5" />,
          onSelect: onToggleTurnDiff,
        });
      }
      items.push({
        id: "canvas-export",
        label: "Export Markdown",
        icon: <Download className="h-3.5 w-3.5" />,
        dividerBefore: true,
        disabled: itemCount === 0,
        onSelect: onExportMarkdown,
      });
      setContextMenu({ x: e.clientX, y: e.clientY, items });
    },
    [
      readOnlyMode,
      compacting,
      turnActive,
      itemCount,
      hasTurnDiff,
      inspectorOpen,
      showTurnDiff,
      onNewChat,
      onTriggerAttach,
      onCompact,
      onToggleInspector,
      onToggleTurnDiff,
      onExportMarkdown,
    ],
  );

  return {
    contextMenu,
    closeContextMenu: () => setContextMenu(null),
    openMessageContextMenu,
    openCanvasContextMenu,
  };
}
