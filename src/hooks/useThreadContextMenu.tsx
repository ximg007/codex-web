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
  Pin,
} from "lucide-react";
import { formatQuoteMarkdown } from "@/lib/attachments";
import { copySanitizedText, toUtf8String } from "@/lib/text-encoding";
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
  onStartEditMessage,
  onTogglePinItem,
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
  onStartEditMessage?: (itemKey: string) => void;
  onTogglePinItem?: (itemId: string) => void;
  onExportMarkdown: () => void;
}) {
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const openMessageContextMenu = useCallback(
    (
      e: MouseEvent<HTMLDivElement>,
      options: {
        itemKey?: string;
        role: "user" | "assistant";
        text: string;
        streaming?: boolean;
        itemTurnId?: string;
        pinned?: boolean;
      },
    ) => {
      if (e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();

      const selectedText = toUtf8String(window.getSelection()?.toString() ?? "").trim();
      const cleanText = toUtf8String(options.text);
      const roleLabel = options.role === "user" ? "用户" : "助手";
      const items: ContextMenuItem[] = [];

      if (selectedText) {
        items.push(
          {
            id: "copy-selection",
            label: "复制选中文本",
            icon: <Copy className="h-3.5 w-3.5" />,
            onSelect: () => {
              void copySanitizedText(selectedText, { includeHtml: true });
            },
          },
          {
            id: "quote-selection",
            label: "引用选中内容",
            icon: <Quote className="h-3.5 w-3.5" />,
            disabled: readOnlyMode,
            onSelect: () => insertIntoComposer(formatQuoteMarkdown(selectedText)),
          },
        );
      }

      items.push(
        {
          id: "copy-message",
          label: "复制消息",
          icon: <Copy className="h-3.5 w-3.5" />,
          dividerBefore: selectedText.length > 0,
          disabled: !cleanText,
          onSelect: () => {
            void copySanitizedText(cleanText, { includeHtml: true });
          },
        },
        {
          id: "copy-markdown",
          label: "复制为 Markdown",
          icon: <Clipboard className="h-3.5 w-3.5" />,
          disabled: !cleanText,
          onSelect: () => {
            void copySanitizedText(`**${roleLabel}:**\n\n${cleanText}`, { includeHtml: true });
          },
        },
        {
          id: "quote-message",
          label: "引用到输入框",
          icon: <Quote className="h-3.5 w-3.5" />,
          disabled: !cleanText || readOnlyMode,
          onSelect: () => insertIntoComposer(formatQuoteMarkdown(cleanText)),
        },
      );

      if (options.role === "user" && !options.streaming) {
        if (options.itemTurnId && options.itemKey && onStartEditMessage) {
          const keyToEdit = options.itemKey;
          items.push({
            id: "edit-resend",
            label: "编辑并重发",
            icon: <Pencil className="h-3.5 w-3.5" />,
            dividerBefore: true,
            disabled: readOnlyMode,
            onSelect: () => onStartEditMessage(keyToEdit),
          });
        }
        items.push({
          id: "edit-reuse",
          label: "填充到输入框",
          icon: <Clipboard className="h-3.5 w-3.5" />,
          dividerBefore: !(options.itemTurnId && options.itemKey && onStartEditMessage),
          disabled: !cleanText || readOnlyMode,
          onSelect: () => insertIntoComposer(cleanText, true),
        });
        if (options.itemTurnId) {
          const turnId = options.itemTurnId;
          items.push({
            id: "revert-before",
            label: "回退到此轮次之前",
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
          label: "从此轮次创建分支",
          icon: <GitFork className="h-3.5 w-3.5" />,
          dividerBefore: true,
          disabled: turnActive || forking,
          onSelect: () => {
            void onFork(turnId);
          },
        });
      }

      if (!options.streaming && options.itemKey && onTogglePinItem) {
        const targetId = options.itemKey;
        items.push({
          id: "toggle-pin",
          label: options.pinned ? "取消钉选关键上下文" : "钉选为关键上下文",
          icon: <Pin className="h-3.5 w-3.5" />,
          dividerBefore: options.role === "user",
          onSelect: () => onTogglePinItem(targetId),
        });
      }

      items.push(
        {
          id: "toggle-inspector",
          label: inspectorOpen ? "关闭检查器" : "打开检查器",
          icon: <PanelRight className="h-3.5 w-3.5" />,
          dividerBefore: true,
          onSelect: onToggleInspector,
        },
        {
          id: "export-md",
          label: "导出 Markdown",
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
      onStartEditMessage,
      onTogglePinItem,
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
          label: "新建对话",
          icon: <Plus className="h-3.5 w-3.5" />,
          shortcut: "⇧⌘N",
          onSelect: onNewChat,
        },
        {
          id: "canvas-attach",
          label: "添加文件或图片...",
          icon: <Paperclip className="h-3.5 w-3.5" />,
          disabled: readOnlyMode,
          onSelect: onTriggerAttach,
        },
        {
          id: "canvas-compact",
          label: "压缩上下文",
          icon: <Minimize2 className="h-3.5 w-3.5" />,
          dividerBefore: true,
          disabled: compacting || turnActive || itemCount === 0,
          onSelect: () => {
            void onCompact();
          },
        },
        {
          id: "canvas-inspector",
          label: inspectorOpen ? "关闭检查器" : "打开检查器",
          icon: <PanelRight className="h-3.5 w-3.5" />,
          onSelect: onToggleInspector,
        },
      ];
      if (hasTurnDiff) {
        items.push({
          id: "canvas-diff",
          label: showTurnDiff ? "隐藏本轮差异" : "显示本轮差异",
          icon: <FileDiff className="h-3.5 w-3.5" />,
          onSelect: onToggleTurnDiff,
        });
      }
      items.push({
        id: "canvas-export",
        label: "导出 Markdown",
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
