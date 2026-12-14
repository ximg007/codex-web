import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  Send,
  Square,
  CornerDownRight,
  Paperclip,
  FileText,
  FileCode,
  Sparkles,
  Slash,
  X,
  FolderOpen,
  Check,
  Loader2,
  Upload,
  ListPlus,
  Terminal,
  AlertTriangle,
  Mic,
  MicOff,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  formatFileSize,
  formatUploadProgress,
  isImageFile,
  PROGRESS_THRESHOLD_BYTES,
  readFileAsDataUrl,
  validateAttachmentFile,
  type StagedAttachment,
  type UploadProgress,
} from "@/lib/attachments";
import { normalizeVoiceTranscript, useVoiceInput } from "@/hooks/useVoiceInput";
import { extractSanitizedDataTransferText, toUtf8String } from "@/lib/text-encoding";
import { usePromptAutocomplete } from "@/hooks/usePromptAutocomplete";
import type { PromptTurnContext } from "@/lib/prompt-autocomplete";
import type {
  FuzzyFileSearchResult,
  SkillMetadata,
  UserInput,
} from "@/lib/types";
import { DRAFT_STORAGE_PREFIX } from "@/lib/draft-storage";

export type SlashCommandId =
  | "new"
  | "compact"
  | "fork"
  | "diff"
  | "review"
  | "inspector"
  | "export"
  | "tools"
  | "goal"
  | "find"
  | "process";

export interface SlashCommandDef {
  id: SlashCommandId;
  label: string;
  description: string;
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  { id: "new", label: "/new", description: "开启全新会话" },
  { id: "review", label: "/review", description: "审查未提交的 Git 变更" },
  { id: "compact", label: "/compact", description: "压缩当前上下文窗口" },
  { id: "fork", label: "/fork", description: "从当前会话创建新分支" },
  { id: "goal", label: "/goal", description: "固定或编辑会话目标与 Token 预算" },
  { id: "find", label: "/find", description: "搜索当前会话中的消息与命令" },
  { id: "process", label: "/process", description: "切换思考与程序操作展示模式（隐藏/折叠/完整）" },
  { id: "diff", label: "/diff", description: "在检查器中打开差异标签页" },
  { id: "inspector", label: "/inspector", description: "展开或收起右侧检查器" },
  { id: "export", label: "/export", description: "导出对话为 Markdown 文件" },
  { id: "tools", label: "/tools", description: "打开工具、技能与 MCP 控制台" },
];

export type ComposerAttachment = StagedAttachment;

export interface ComposerDraftInsert {
  nonce: number;
  text: string;
  replace?: boolean;
  threadId?: string | null;
}

export interface ComposerExternalFiles {
  nonce: number;
  files: File[];
  threadId?: string | null;
}

interface TriggerMatch {
  kind: "slash" | "file" | "skill";
  query: string;
  start: number;
  end: number;
}

export function detectTrigger(value: string, cursor: number): TriggerMatch | null {
  const prefix = value.slice(0, cursor);

  const slashMatch = prefix.match(/^\/([a-zA-Z0-9_-]*)$/);
  if (slashMatch) {
    return {
      kind: "slash",
      query: slashMatch[1].toLowerCase(),
      start: 0,
      end: cursor,
    };
  }

  const tokenMatch = prefix.match(/(?:^|\s)([@$])([^\s]*)$/);
  if (tokenMatch) {
    const symbol = tokenMatch[1];
    const query = tokenMatch[2];
    const tokenStart = cursor - query.length - 1;
    return {
      kind: symbol === "@" ? "file" : "skill",
      query,
      start: tokenStart,
      end: cursor,
    };
  }

  return null;
}

interface ChatComposerProps {
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  threadId?: string | null;
  disabled?: boolean;
  turnActive: boolean;
  activeTurnId: string | null;
  cwd: string;
  onCwdChange: (nextCwd: string) => void;
  skills: SkillMetadata[];
  onSearchFiles: (query: string) => Promise<FuzzyFileSearchResult[]>;
  onUploadFile?: (
    file: File,
    onProgress?: (progress: UploadProgress) => void,
  ) => Promise<{ path: string }>;
  onRemoveStagedFile?: (path: string) => Promise<void> | void;
  draftInsert?: ComposerDraftInsert | null;
  onConsumeDraftInsert?: (nonce: number) => void;
  externalFiles?: ComposerExternalFiles | null;
  onConsumeExternalFiles?: (nonce: number) => void;
  openFilePickerNonce?: number;
  onConsumeOpenFilePicker?: (nonce: number) => void;
  onSend: (parts: UserInput[], displayText: string) => Promise<boolean | void> | boolean | void;
  onQueue?: (parts: UserInput[], displayText: string) => void;
  onRunShellCommand?: (command: string) => Promise<void> | void;
  onInterrupt: () => void;
  onSlashCommand: (command: SlashCommandId) => void;
  sendError?: string | null;
  predictionText?: string | null;
  onDismissPrediction?: () => void;
  recentUserPrompts?: string[];
  turnContext?: PromptTurnContext | null;
}


function readStoredDraft(threadId: string | null | undefined): string {
  if (!threadId) return "";
  try {
    return toUtf8String(sessionStorage.getItem(`${DRAFT_STORAGE_PREFIX}${threadId}`) ?? "");
  } catch {
    return "";
  }
}

function writeStoredDraft(threadId: string | null | undefined, value: string): void {
  if (!threadId) return;
  try {
    const key = `${DRAFT_STORAGE_PREFIX}${threadId}`;
    const clean = toUtf8String(value);
    if (clean) {
      sessionStorage.setItem(key, clean);
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    // sessionStorage unavailable
  }
}

export function ChatComposer({
  inputRef: externalInputRef,
  threadId,
  disabled = false,
  turnActive,
  activeTurnId,
  cwd,
  onCwdChange,
  skills,
  onSearchFiles,
  onUploadFile,
  onRemoveStagedFile,
  draftInsert,
  onConsumeDraftInsert,
  externalFiles,
  onConsumeExternalFiles,
  openFilePickerNonce,
  onConsumeOpenFilePicker,
  onSend,
  onQueue,
  onRunShellCommand,
  onInterrupt,
  onSlashCommand,
  sendError,
  predictionText = null,
  onDismissPrediction,
  recentUserPrompts = [],
  turnContext = null,
}: ChatComposerProps) {
  const internalRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = externalInputRef ?? internalRef;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const ghostMirrorRef = useRef<HTMLDivElement>(null);
  const isComposingRef = useRef(false);
  const dragDepthRef = useRef(0);
  const lastDraftNonceRef = useRef(0);
  const lastExternalFilesNonceRef = useRef(0);
  const lastFilePickerNonceRef = useRef(0);
  const attachmentsRef = useRef<ComposerAttachment[]>([]);
  const removedIdsRef = useRef<Set<string>>(new Set());
  const lastThreadIdRef = useRef<string | null | undefined>(threadId);

  const [text, setText] = useState(() => readStoredDraft(threadId));
  const [cursorPos, setCursorPos] = useState(() => readStoredDraft(threadId).length);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  attachmentsRef.current = attachments;
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [fileResults, setFileResults] = useState<FuzzyFileSearchResult[]>([]);
  const [searchingFiles, setSearchingFiles] = useState(false);
  const [editingCwd, setEditingCwd] = useState(false);
  const [cwdDraft, setCwdDraft] = useState(cwd);
  const [isComposing, setIsComposing] = useState(false);
  const textRef = useRef(text);
  textRef.current = text;
  const cursorPosRef = useRef(cursorPos);
  cursorPosRef.current = cursorPos;

  const handleVoiceTranscript = useCallback(
    (chunk: string) => {
      const cleanChunk = toUtf8String(normalizeVoiceTranscript(chunk));
      if (!cleanChunk) return;
      const current = textRef.current;
      const pos = Math.max(0, Math.min(cursorPosRef.current, current.length));
      const rawBefore = current.slice(0, pos);
      const rawAfter = current.slice(pos);
      const startsWithCjk = /^[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/.test(
        cleanChunk,
      );
      const endsWithCjk = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]$/.test(
        cleanChunk,
      );
      const before = startsWithCjk
        ? rawBefore.replace(/([\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef])\s+$/, "$1")
        : rawBefore;
      const after = endsWithCjk
        ? rawAfter.replace(/^\s+([\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef])/, "$1")
        : rawAfter;
      const needsLeadingSpace =
        before.length > 0 && /[A-Za-z0-9]$/.test(before) && /^[A-Za-z0-9]/.test(cleanChunk);
      const needsTrailingSpace =
        after.length > 0 && /[A-Za-z0-9]$/.test(cleanChunk) && /^[A-Za-z0-9]/.test(after);
      const inserted = `${needsLeadingSpace ? " " : ""}${cleanChunk}${needsTrailingSpace ? " " : ""}`;
      const nextValue = `${before}${inserted}${after}`;
      const nextCursor = before.length + inserted.length;
      textRef.current = nextValue;
      cursorPosRef.current = nextCursor;
      setText(nextValue);
      writeStoredDraft(lastThreadIdRef.current, nextValue);
      setCursorPos(nextCursor);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
        el.style.height = "auto";
        el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
      });
    },
    [textareaRef],
  );

  const voice = useVoiceInput({
    onTranscript: handleVoiceTranscript,
    disabled,
  });

  useEffect(() => {
    setCwdDraft(cwd);
  }, [cwd]);

  useEffect(() => {
    if (threadId === lastThreadIdRef.current) return;
    lastThreadIdRef.current = threadId;
    const restored = readStoredDraft(threadId);
    setText(restored);
    setCursorPos(restored.length);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  }, [threadId, textareaRef]);

  const updateText = useCallback(
    (nextValue: string) => {
      setText(nextValue);
      writeStoredDraft(lastThreadIdRef.current, nextValue);
    },
    [],
  );

  const trigger = useMemo(() => detectTrigger(text, cursorPos), [text, cursorPos]);

  const filteredSlash = useMemo(() => {
    if (trigger?.kind !== "slash") return [];
    return SLASH_COMMANDS.filter(
      (cmd) =>
        cmd.id.includes(trigger.query) ||
        cmd.description.toLowerCase().includes(trigger.query),
    );
  }, [trigger]);

  const filteredSkills = useMemo(() => {
    if (trigger?.kind !== "skill") return [];
    const q = trigger.query.toLowerCase();
    return skills
      .filter((skill) => skill.enabled)
      .filter(
        (skill) =>
          !q ||
          skill.name.toLowerCase().includes(q) ||
          skill.description.toLowerCase().includes(q),
      )
      .slice(0, 8);
  }, [trigger, skills]);

  useEffect(() => {
    if (trigger?.kind !== "file") {
      setFileResults([]);
      setSearchingFiles(false);
      return;
    }
    let cancelled = false;
    setSearchingFiles(true);
    const timer = setTimeout(async () => {
      try {
        const results = await onSearchFiles(trigger.query);
        if (!cancelled) {
          setFileResults(results.slice(0, 8));
        }
      } catch {
        if (!cancelled) setFileResults([]);
      } finally {
        if (!cancelled) setSearchingFiles(false);
      }
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trigger?.kind, trigger?.query, onSearchFiles]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [trigger?.kind, trigger?.query]);

  const activePopoverItems = useMemo(() => {
    if (!trigger) return [];
    if (trigger.kind === "slash") return filteredSlash;
    if (trigger.kind === "skill") return filteredSkills;
    return fileResults;
  }, [trigger, filteredSlash, filteredSkills, fileResults]);

  const stripTriggerToken = useCallback(
    (match: TriggerMatch) => {
      const before = text.slice(0, match.start);
      const after = text.slice(match.end);
      const next = `${before}${after}`.replace(/^\s+/, "");
      updateText(next);
      setCursorPos(before.length);
    },
    [text, updateText],
  );

  const applySlashCommand = useCallback(
    (cmd: SlashCommandDef) => {
      updateText("");
      setCursorPos(0);
      onSlashCommand(cmd.id);
    },
    [onSlashCommand, updateText],
  );

  const attachSkill = useCallback(
    (skill: SkillMetadata) => {
      if (trigger) stripTriggerToken(trigger);
      setAttachments((prev) => {
        if (prev.some((a) => a.input.type === "skill" && a.input.path === skill.path)) {
          return prev;
        }
        return [
          ...prev,
          {
            id: `skill-${skill.path}`,
            kind: "skill",
            label: `$${skill.name}`,
            input: { type: "skill", name: skill.name, path: skill.path },
          },
        ];
      });
      textareaRef.current?.focus();
    },
    [trigger, stripTriggerToken, textareaRef],
  );

  const attachFile = useCallback(
    (file: FuzzyFileSearchResult) => {
      if (trigger) stripTriggerToken(trigger);
      const fullPath = file.path.startsWith("/")
        ? file.path
        : file.root
          ? `${file.root.replace(/\/$/, "")}/${file.path}`
          : file.path;
      setAttachments((prev) => {
        if (prev.some((a) => a.input.type === "mention" && a.input.path === fullPath)) {
          return prev;
        }
        return [
          ...prev,
          {
            id: `file-${fullPath}`,
            kind: "mention",
            label: `@${file.file_name || file.path}`,
            input: {
              type: "mention",
              name: file.file_name || file.path,
              path: fullPath,
            },
          },
        ];
      });
      textareaRef.current?.focus();
    },
    [trigger, stripTriggerToken, textareaRef],
  );

  const attachUploadedFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      if (disabled) {
        setUploadError("当前会话为只读快照，无法添加附件。请新建对话后再试。");
        return;
      }
      setUploadError(null);

      for (const file of files) {
        const validationError = validateAttachmentFile(file);
        if (validationError) {
          setUploadError(validationError);
          continue;
        }

        const tempId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const trackProgress = file.size >= PROGRESS_THRESHOLD_BYTES;
        let lastProgressKey = "";
        const reportProgress = (progress: UploadProgress) => {
          const key = `${progress.phase}:${progress.ratio === null ? "-" : Math.round(progress.ratio * 100)}`;
          if (key === lastProgressKey) return;
          lastProgressKey = key;
          setAttachments((prev) =>
            prev.map((entry) => (entry.id === tempId ? { ...entry, progress } : entry)),
          );
        };

        if (isImageFile(file)) {
          if (trackProgress) {
            setAttachments((prev) => [
              ...prev,
              {
                id: tempId,
                kind: "image",
                label: file.name || "图片",
                sizeBytes: file.size,
                uploading: true,
                progress: { phase: "reading", ratio: 0 },
                input: { type: "image", url: "" },
              },
            ]);
          }
          try {
            const dataUrl = await readFileAsDataUrl(
              file,
              trackProgress ? (ratio: number) => reportProgress({ phase: "reading", ratio }) : undefined,
            );
            if (removedIdsRef.current.delete(tempId)) continue;
            const ready: ComposerAttachment = {
              id: tempId,
              kind: "image",
              label: file.name || "图片",
              sizeBytes: file.size,
              previewUrl: dataUrl,
              input: { type: "image", url: dataUrl },
            };
            setAttachments((prev) =>
              trackProgress
                ? prev.map((entry) => (entry.id === tempId ? ready : entry))
                : [...prev, ready],
            );
          } catch (err) {
            removedIdsRef.current.delete(tempId);
            if (trackProgress) setAttachments((prev) => prev.filter((entry) => entry.id !== tempId));
            setUploadError(err instanceof Error ? err.message : String(err));
          }
          continue;
        }

        if (!onUploadFile) {
          setUploadError(`无法上传“${file.name}”：文件暂存服务不可用。`);
          continue;
        }

        setAttachments((prev) => [
          ...prev,
          {
            id: tempId,
            kind: "file",
            label: file.name,
            sizeBytes: file.size,
            uploading: true,
            progress: trackProgress ? { phase: "reading", ratio: 0 } : undefined,
            input: { type: "mention", name: file.name, path: file.name },
          },
        ]);

        try {
          const { path } = trackProgress
            ? await onUploadFile(file, reportProgress)
            : await onUploadFile(file);
          if (removedIdsRef.current.has(tempId)) {
            removedIdsRef.current.delete(tempId);
            if (onRemoveStagedFile) {
              Promise.resolve(onRemoveStagedFile(path)).catch(() => {});
            }
            continue;
          }
          setAttachments((prev) =>
            prev.map((entry) =>
              entry.id === tempId
                ? {
                    ...entry,
                    uploading: false,
                    progress: undefined,
                    stagedPath: path,
                    input: { type: "mention", name: file.name, path },
                  }
                : entry,
            ),
          );
        } catch (err) {
          removedIdsRef.current.delete(tempId);
          setAttachments((prev) => prev.filter((entry) => entry.id !== tempId));
          setUploadError(
            `添加附件“${file.name}”失败：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    },
    [disabled, onUploadFile, onRemoveStagedFile],
  );

  useEffect(() => {
    if (!draftInsert || draftInsert.nonce === lastDraftNonceRef.current) return;
    if (draftInsert.threadId && draftInsert.threadId !== threadId) return;
    lastDraftNonceRef.current = draftInsert.nonce;
    const targetThreadId = draftInsert.threadId ?? lastThreadIdRef.current;
    const normalizedInsert = toUtf8String(draftInsert.text);
    setText((prev) => {
      const next = draftInsert.replace
        ? normalizedInsert
        : prev
          ? `${prev}${prev.endsWith("\n") ? "" : "\n"}${normalizedInsert}`
          : normalizedInsert;
      setCursorPos(next.length);
      writeStoredDraft(targetThreadId, next);
      return next;
    });
    onConsumeDraftInsert?.(draftInsert.nonce);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, [draftInsert, threadId, onConsumeDraftInsert, textareaRef]);

  useEffect(() => {
    if (!externalFiles || externalFiles.nonce === lastExternalFilesNonceRef.current) return;
    if (externalFiles.threadId && externalFiles.threadId !== threadId) return;
    lastExternalFilesNonceRef.current = externalFiles.nonce;
    onConsumeExternalFiles?.(externalFiles.nonce);
    void attachUploadedFiles(externalFiles.files);
  }, [externalFiles, threadId, onConsumeExternalFiles, attachUploadedFiles]);

  useEffect(() => {
    if (!openFilePickerNonce || openFilePickerNonce === lastFilePickerNonceRef.current) return;
    lastFilePickerNonceRef.current = openFilePickerNonce;
    onConsumeOpenFilePicker?.(openFilePickerNonce);
    fileInputRef.current?.click();
  }, [openFilePickerNonce, onConsumeOpenFilePicker]);

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(e.clipboardData?.items ?? []);
      const files = items
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => Boolean(file));
      if (files.length > 0) {
        e.preventDefault();
        void attachUploadedFiles(files);
        return;
      }

      // Auto-detect & sanitize non-UTF-8/mojibake/ANSI clipboard text on paste
      const { clean, changed } = extractSanitizedDataTransferText(e.clipboardData);
      if (!changed || !clean) return;
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart ?? text.length;
      const end = target.selectionEnd ?? start;
      const nextValue = `${text.slice(0, start)}${clean}${text.slice(end)}`;
      setText(nextValue);
      const nextCursor = start + clean.length;
      setCursorPos(nextCursor);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = nextCursor;
          textareaRef.current.selectionEnd = nextCursor;
        }
      });
    },
    [attachUploadedFiles, text],
  );

  const handleDragEnter = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  }, []);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }, []);

  const handleDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) {
        void attachUploadedFiles(files);
      }
    },
    [attachUploadedFiles],
  );

  const removeAttachment = useCallback(
    (id: string) => {
      const target = attachmentsRef.current.find((item) => item.id === id);
      if (target?.uploading) {
        removedIdsRef.current.add(id);
      }
      setAttachments((prev) => prev.filter((item) => item.id !== id));
      if (target?.stagedPath && onRemoveStagedFile) {
        Promise.resolve(onRemoveStagedFile(target.stagedPath)).catch(() => {});
      }
    },
    [onRemoveStagedFile],
  );

  const hasPendingUploads = attachments.some((item) => item.uploading);
  const shellCommand = useMemo(() => {
    if (turnActive || attachments.length > 0 || !onRunShellCommand) return null;
    const trimmed = text.trim();
    if (!trimmed.startsWith("!")) return null;
    return trimmed.slice(1).trim();
  }, [turnActive, attachments.length, onRunShellCommand, text]);
  const isShellMode = !turnActive && attachments.length === 0 && Boolean(onRunShellCommand) && text.trimStart().startsWith("!");

  const hasActiveTriggerPopover = Boolean(trigger && (activePopoverItems.length > 0 || searchingFiles));
  const autocomplete = usePromptAutocomplete({
    text,
    cursorPos,
    cwd,
    turnActive,
    isComposing,
    hasActiveTrigger: hasActiveTriggerPopover || Boolean(trigger),
    isShellMode,
    predictionText,
    turnContext,
    recentUserPrompts,
  });

  const applyComposerText = useCallback(
    (nextValue: string, nextCursor: number) => {
      textRef.current = nextValue;
      cursorPosRef.current = nextCursor;
      updateText(nextValue);
      setCursorPos(nextCursor);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
        el.style.height = "auto";
        el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
        if (ghostMirrorRef.current) {
          ghostMirrorRef.current.scrollTop = el.scrollTop;
        }
      });
    },
    [textareaRef, updateText],
  );

  // Ensure textarea height accommodates wrapped ghost suffix so multi-line ghost text is never clipped
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      el.style.height = "auto";
      const ghostHeight = ghostMirrorRef.current?.scrollHeight ?? 0;
      const targetHeight = Math.min(Math.max(el.scrollHeight, ghostHeight, 24), 160);
      el.style.height = `${targetHeight}px`;
      if (ghostMirrorRef.current) {
        ghostMirrorRef.current.scrollTop = el.scrollTop;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [text, autocomplete.activeCandidate?.suffix, isComposing, textareaRef]);

  const applyAutocompleteFull = useCallback(() => {
    const accepted = autocomplete.acceptFull();
    if (!accepted) return false;
    applyComposerText(accepted.nextText, accepted.nextCursor);
    if (accepted.source === "prediction") {
      onDismissPrediction?.();
    }
    return true;
  }, [autocomplete, applyComposerText, onDismissPrediction]);

  const applyAutocompleteChunk = useCallback(() => {
    const accepted = autocomplete.acceptChunk();
    if (!accepted) return false;
    applyComposerText(accepted.nextText, accepted.nextCursor);
    if (accepted.completedAll && accepted.source === "prediction") {
      onDismissPrediction?.();
    }
    return true;
  }, [autocomplete, applyComposerText, onDismissPrediction]);

  const buildSubmission = useCallback(() => {
    const trimmed = text.trim();
    const parts: UserInput[] = [
      ...attachments.map((entry) => entry.input),
      ...(trimmed ? [{ type: "text" as const, text: trimmed, text_elements: [] }] : []),
    ];
    const displayText = trimmed || attachments.map((entry) => entry.label).join(" ");
    return { trimmed, parts, displayText };
  }, [text, attachments]);

  const clearComposer = useCallback(() => {
    updateText("");
    setCursorPos(0);
    setAttachments([]);
    setUploadError(null);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  }, [textareaRef, updateText]);

  const handleQueue = useCallback(() => {
    if (disabled || hasPendingUploads || !onQueue) return;
    const { trimmed, parts, displayText } = buildSubmission();
    if (!trimmed && attachments.length === 0) return;
    if (trimmed) autocomplete.notifySent(trimmed);
    clearComposer();
    onQueue(parts, displayText);
  }, [disabled, hasPendingUploads, onQueue, buildSubmission, attachments.length, autocomplete, clearComposer]);

  const handleSubmit = useCallback(async () => {
    if (disabled || hasPendingUploads) return;
    const { trimmed, parts, displayText } = buildSubmission();
    if (!trimmed && attachments.length === 0) return;

    if (trimmed.startsWith("/") && attachments.length === 0) {
      const exact = SLASH_COMMANDS.find((cmd) => cmd.label === trimmed.toLowerCase());
      if (exact) {
        applySlashCommand(exact);
        return;
      }
    }

    if (isShellMode && onRunShellCommand) {
      if (!shellCommand) return;
      clearComposer();
      onRunShellCommand(shellCommand);
      return;
    }

    const submittedText = text;
    const submittedAttachments = attachments;
    const submittedThreadId = lastThreadIdRef.current;
    if (trimmed) autocomplete.notifySent(trimmed);
    clearComposer();
    const restoreSubmitted = () => {
      if (lastThreadIdRef.current === submittedThreadId) {
        setText((current) => {
          const restored = current || submittedText;
          writeStoredDraft(submittedThreadId, restored);
          return restored;
        });
        setAttachments((current) => (current.length > 0 ? current : submittedAttachments));
      } else {
        writeStoredDraft(submittedThreadId, submittedText);
      }
    };
    try {
      const sent = await onSend(parts, displayText);
      if (sent === false) {
        restoreSubmitted();
      }
    } catch {
      restoreSubmitted();
    }
  }, [
    disabled,
    hasPendingUploads,
    buildSubmission,
    text,
    attachments,
    applySlashCommand,
    isShellMode,
    onRunShellCommand,
    shellCommand,
    clearComposer,
    onSend,
    autocomplete,
  ]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || isComposingRef.current || e.keyCode === 229) {
      return;
    }

    if (trigger && activePopoverItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((idx) => (idx + 1) % activePopoverItems.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((idx) => (idx - 1 + activePopoverItems.length) % activePopoverItems.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const chosen = activePopoverItems[selectedIdx];
        if (!chosen) return;
        if (trigger.kind === "slash") applySlashCommand(chosen as SlashCommandDef);
        else if (trigger.kind === "skill") attachSkill(chosen as SkillMetadata);
        else if (trigger.kind === "file") attachFile(chosen as FuzzyFileSearchResult);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setCursorPos(0);
        return;
      }
    }

    if (autocomplete.activeCandidate && !disabled) {
      if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        applyAutocompleteFull();
        return;
      }
      if (
        e.key === "ArrowRight" &&
        !e.shiftKey &&
        (e.altKey || e.metaKey || e.ctrlKey) &&
        cursorPos === text.length
      ) {
        e.preventDefault();
        applyAutocompleteChunk();
        return;
      }
      if (
        e.key === "ArrowRight" &&
        !e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        text.length === 0
      ) {
        e.preventDefault();
        applyAutocompleteFull();
        return;
      }
      if (e.altKey && (e.key === "]" || e.code === "BracketRight") && autocomplete.candidateCount > 1) {
        e.preventDefault();
        autocomplete.cycleNext();
        return;
      }
      if (e.altKey && (e.key === "[" || e.code === "BracketLeft") && autocomplete.candidateCount > 1) {
        e.preventDefault();
        autocomplete.cyclePrev();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        autocomplete.dismiss();
        return;
      }
    }

    // Between chained Tab accepts the next continuation is still loading:
    // keep focus in the composer instead of letting Tab move it away.
    if (
      e.key === "Tab" &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !disabled &&
      text.length > 0 &&
      autocomplete.isAiPending()
    ) {
      e.preventDefault();
      return;
    }

    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z") {
      const reverted = autocomplete.undoLastAccept(text);
      if (reverted) {
        e.preventDefault();
        applyComposerText(reverted.nextText, reverted.nextCursor);
        return;
      }
    }

    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && turnActive && onQueue) {
      e.preventDefault();
      handleQueue();
      return;
    }

    if (e.altKey && (e.code === "KeyV" || e.key.toLowerCase() === "v")) {
      e.preventDefault();
      voice.toggle();
      return;
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const commitCwd = () => {
    const trimmed = cwdDraft.trim();
    if (trimmed && trimmed !== cwd) {
      onCwdChange(trimmed);
    } else {
      setCwdDraft(cwd);
    }
    setEditingCwd(false);
  };

  const canSubmit =
    !disabled &&
    !hasPendingUploads &&
    (isShellMode ? Boolean(shellCommand) : text.trim().length > 0 || attachments.length > 0);
  const effectiveError = uploadError || voice.error || sendError;
  const formattedVoiceTimer = `${String(Math.floor(voice.elapsedSec / 60)).padStart(2, "0")}:${String(
    voice.elapsedSec % 60,
  ).padStart(2, "0")}`;

  return (
    <div className="shrink-0 border-t border-border-subtle px-4 py-3">
      <div className="relative mx-auto max-w-3xl">
        {trigger && (activePopoverItems.length > 0 || searchingFiles) && (
          <div
            role="listbox"
            aria-label={
              trigger.kind === "slash"
                ? "斜杠命令"
                : trigger.kind === "skill"
                  ? "技能"
                  : "工作区文件"
            }
            className="absolute bottom-full left-0 right-0 z-30 mb-2 max-h-60 overflow-y-auto rounded-lg border border-border-default bg-bg-surface p-1 shadow-xl slide-up"
          >
            <div className="flex items-center justify-between px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
              <span className="flex items-center gap-1">
                {trigger.kind === "slash" && <Slash className="h-3 w-3 text-accent" />}
                {trigger.kind === "skill" && <Sparkles className="h-3 w-3 text-accent" />}
                {trigger.kind === "file" && <FileCode className="h-3 w-3 text-info" />}
                {trigger.kind === "slash"
                  ? "命令"
                  : trigger.kind === "skill"
                    ? "技能"
                    : "文件"}
              </span>
              {searchingFiles && <Loader2 className="h-3 w-3 animate-spin text-accent" />}
            </div>

            {trigger.kind === "slash" &&
              filteredSlash.map((cmd, idx) => (
                <button
                  key={cmd.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applySlashCommand(cmd);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs transition-colors",
                    idx === selectedIdx
                      ? "bg-accent/15 text-accent"
                      : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
                  )}
                >
                  <span className="font-mono font-medium">{cmd.label}</span>
                  <span className="truncate pl-3 text-[11px] text-text-tertiary">
                    {cmd.description}
                  </span>
                </button>
              ))}

            {trigger.kind === "skill" &&
              filteredSkills.map((skill, idx) => (
                <button
                  key={skill.path}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    attachSkill(skill);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors",
                    idx === selectedIdx
                      ? "bg-accent/15 text-accent"
                      : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
                  )}
                >
                  <span className="shrink-0 font-mono font-medium">${skill.name}</span>
                  <span className="truncate text-[11px] text-text-tertiary">
                    {skill.shortDescription || skill.description}
                  </span>
                </button>
              ))}

            {trigger.kind === "file" &&
              fileResults.map((file, idx) => (
                <button
                  key={`${file.root}:${file.path}`}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    attachFile(file);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors",
                    idx === selectedIdx
                      ? "bg-accent/15 text-accent"
                      : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
                  )}
                >
                  <span className="shrink-0 font-mono font-medium">{file.file_name}</span>
                  <span className="truncate font-mono text-[10px] text-text-tertiary">
                    {file.path}
                  </span>
                </button>
              ))}
          </div>
        )}

        <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
          <div className="flex min-w-0 items-center gap-1 rounded border border-border-subtle bg-bg-surface px-2 py-0.5 text-text-secondary">
            <FolderOpen className="h-3 w-3 shrink-0 text-text-tertiary" />
            {editingCwd ? (
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={cwdDraft}
                  onChange={(e) => setCwdDraft(e.target.value)}
                  onBlur={commitCwd}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitCwd();
                    } else if (e.key === "Escape") {
                      setCwdDraft(cwd);
                      setEditingCwd(false);
                    }
                  }}
                  autoFocus
                  aria-label="工作目录"
                  className="w-48 bg-bg-base px-1 font-mono text-[11px] text-text-primary focus:outline-none"
                />
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commitCwd();
                  }}
                  className="text-accent"
                  aria-label="应用工作目录"
                >
                  <Check className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => !turnActive && setEditingCwd(true)}
                disabled={turnActive}
                className="max-w-[200px] truncate font-mono text-[11px] hover:text-text-primary disabled:opacity-60"
                title={cwd || "设置工作目录"}
              >
                {cwd || "默认工作目录"}
              </button>
            )}
          </div>

          {voice.supported && (
            <div className="flex items-center gap-1 rounded border border-border-subtle bg-bg-surface px-1.5 py-0.5 text-text-secondary">
              <Mic className="h-3 w-3 shrink-0 text-text-tertiary" />
              <button
                type="button"
                onClick={voice.toggleLanguage}
                disabled={voice.recording || voice.transcribing}
                className="rounded px-1 text-[11px] hover:bg-bg-elevated hover:text-text-primary disabled:opacity-50"
                title="切换语音识别语言（中文 / English）"
              >
                {voice.language === "zh-CN" ? "中文" : "EN"}
              </button>
              {voice.browserSupported && voice.localAvailable && (
                <>
                  <span className="text-border-default">|</span>
                  <button
                    type="button"
                    onClick={voice.toggleMode}
                    disabled={voice.recording || voice.transcribing}
                    className="rounded px-1 text-[11px] hover:bg-bg-elevated hover:text-text-primary disabled:opacity-50"
                    title="切换高精度录音转写或浏览器实时识别"
                  >
                    {voice.mode === "local"
                      ? voice.localBackend === "magpie" || voice.localBackend === "api"
                        ? "高精度STT"
                        : "本地STT"
                      : "实时"}
                  </button>
                </>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={autocomplete.toggleEnabled}
            aria-pressed={autocomplete.enabled}
            aria-label="Tab 自动补全"
            title="Tab 整句补全 · Alt+→ 逐词采纳 · Alt+] 切换候选 · Esc 忽略"
            className={cn(
              "flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] transition-colors",
              autocomplete.enabled
                ? "border-accent/35 bg-accent/10 text-accent hover:bg-accent/15"
                : "border-border-subtle bg-bg-surface text-text-tertiary hover:text-text-secondary",
            )}
          >
            <Sparkles className="h-3 w-3 shrink-0" />
            <span>Tab 补全</span>
          </button>
        </div>

        <div
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            "relative rounded-lg border bg-bg-surface px-3 py-2 transition-colors focus-within:border-accent/50",
            isDragging
              ? "border-dashed border-accent bg-accent/5"
              : isShellMode
                ? "border-warning/60 bg-warning/5"
                : "border-border-default",
          )}
        >
          {isShellMode && (
            <div className="mb-2 flex items-center gap-1.5 rounded border border-warning/40 bg-warning/10 px-2 py-1 text-[11px] text-warning">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="font-mono font-semibold uppercase tracking-wide">
                无沙箱 Shell
              </span>
              <span className="truncate text-warning/80">
                通过 thread/shellCommand 直接在宿主机执行（绕过沙箱）
              </span>
            </div>
          )}
          {isDragging && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center gap-2 rounded-lg bg-bg-surface/90 text-xs font-medium text-accent">
              <Upload className="h-4 w-4" />
              <span>松开以添加文件或图片附件</span>
            </div>
          )}
          {(voice.recording || voice.transcribing || voice.interimText) && (
            <div
              role="status"
              aria-live="polite"
              className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/30 bg-danger/5 px-2.5 py-1.5 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2">
                {voice.transcribing ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
                ) : (
                  <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-danger" />
                )}
                <span className="shrink-0 font-medium text-text-primary">
                  {voice.transcribing
                    ? voice.localBackend === "magpie" || voice.localBackend === "api"
                      ? "正在高精度转写..."
                      : "正在本地转写..."
                    : voice.mode === "local"
                      ? `录音中 ${formattedVoiceTimer}`
                      : `语音录入中 ${formattedVoiceTimer}`}
                </span>
                {voice.interimText && (
                  <span className="truncate italic text-text-secondary">
                    {voice.interimText}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={voice.toggleLanguage}
                  disabled={voice.recording || voice.transcribing}
                  className="rounded border border-border-subtle bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-secondary hover:text-text-primary disabled:opacity-50"
                  title="切换语音识别语言"
                >
                  {voice.language === "zh-CN" ? "中文" : "EN"}
                </button>
                {voice.browserSupported && voice.localAvailable && (
                  <button
                    type="button"
                    onClick={voice.toggleMode}
                    disabled={voice.recording || voice.transcribing}
                    className="rounded border border-border-subtle bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-secondary hover:text-text-primary disabled:opacity-50"
                    title="切换语音识别引擎"
                  >
                    {voice.mode === "local"
                      ? voice.localBackend === "magpie" || voice.localBackend === "api"
                        ? "高精度 STT"
                        : `本地 ${voice.localBackend || "STT"}`
                      : "浏览器实时"}
                  </button>
                )}
                {voice.recording && (
                  <button
                    type="button"
                    onClick={voice.stop}
                    className="rounded bg-danger/20 px-2 py-0.5 text-[10px] font-medium text-danger hover:bg-danger/30"
                  >
                    完成录音
                  </button>
                )}
              </div>
            </div>
          )}
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  title={att.stagedPath || att.label}
                  className="relative flex items-center gap-1.5 overflow-hidden rounded-md border border-border-subtle bg-bg-elevated px-2 py-1 text-xs text-text-secondary"
                >
                  {att.uploading ? (
                    <Loader2 className="h-3 w-3 animate-spin text-accent" />
                  ) : att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt={att.label}
                      className="h-5 w-5 rounded object-cover"
                    />
                  ) : att.input.type === "skill" ? (
                    <Sparkles className="h-3 w-3 text-accent" />
                  ) : att.kind === "file" ? (
                    <FileText className="h-3 w-3 text-accent" />
                  ) : (
                    <FileCode className="h-3 w-3 text-info" />
                  )}
                  <span className="max-w-[160px] truncate font-mono text-[11px]">{att.label}</span>
                  {typeof att.sizeBytes === "number" && (
                    <span className="font-mono text-[10px] text-text-tertiary">
                      {formatFileSize(att.sizeBytes)}
                    </span>
                  )}
                  {att.progress && (
                    <>
                      <span className="font-mono text-[10px] text-accent">
                        {formatUploadProgress(att.progress)}
                      </span>
                      <div
                        role="progressbar"
                        aria-label={`${att.label} 上传进度`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={
                          att.progress.ratio === null ? undefined : Math.round(att.progress.ratio * 100)
                        }
                        className="absolute inset-x-0 bottom-0 h-0.5 bg-border-subtle"
                      >
                        <div
                          className={cn(
                            "h-full bg-accent transition-[width] duration-150",
                            att.progress.ratio === null && "w-full animate-pulse",
                          )}
                          style={
                            att.progress.ratio === null
                              ? undefined
                              : { width: `${Math.round(att.progress.ratio * 100)}%` }
                          }
                        />
                      </div>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => removeAttachment(att.id)}
                    className="rounded p-0.5 text-text-tertiary hover:text-text-primary"
                    aria-label={`移除 ${att.label}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-end gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                if (files.length > 0) void attachUploadedFiles(files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={disabled}
              className="mb-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-tertiary hover:bg-bg-elevated hover:text-text-primary disabled:opacity-40 transition-colors"
              title="添加文件或图片（支持拖拽或粘贴）"
              aria-label="添加文件或图片"
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={voice.toggle}
              disabled={disabled || voice.transcribing}
              aria-pressed={voice.recording}
              aria-label={voice.recording ? "停止语音录入" : "语音录入"}
              title={
                !voice.supported
                  ? "当前浏览器不支持语音录入且未检测到本地 Whisper"
                  : voice.recording
                    ? "点击停止语音录入（Alt+V）"
                    : `语音录入（${
                        voice.mode === "local"
                          ? voice.localBackend === "magpie" || voice.localBackend === "api"
                            ? "高精度转写"
                            : "本地 Whisper"
                          : "浏览器实时"
                      } · ${
                        voice.language === "zh-CN" ? "中文" : "EN"
                      } · Alt+V）`
              }
              className={cn(
                "mb-0.5 flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-xs transition-colors disabled:opacity-40",
                voice.recording
                  ? "border-danger/50 bg-danger/20 text-danger hover:bg-danger/30"
                  : voice.transcribing
                    ? "border-accent/40 bg-accent/15 text-accent"
                    : "border-border-subtle bg-bg-elevated/80 text-text-secondary hover:border-accent/40 hover:text-text-primary",
              )}
            >
              {voice.transcribing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : voice.recording ? (
                <MicOff className="h-3.5 w-3.5" />
              ) : (
                <Mic className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">
                {voice.transcribing ? "转写中" : voice.recording ? "停止" : "语音"}
              </span>
            </button>

            <div className="relative min-w-0 flex-1">
              {autocomplete.activeCandidate && !disabled && !isComposing && (
                <div
                  ref={ghostMirrorRef}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-0 overflow-hidden whitespace-pre-wrap break-words text-sm leading-5"
                >
                  <span className="invisible">{text}</span>
                  <span
                    data-testid="composer-ghost-suffix"
                    className="text-text-secondary/65"
                  >
                    {autocomplete.activeCandidate.suffix}
                  </span>
                  <span className="ml-1.5 inline-flex items-center rounded border border-border-default/80 bg-bg-elevated/90 px-1 py-0 align-baseline font-mono text-[10px] leading-4 text-text-secondary">
                    Tab
                  </span>
                </div>
              )}
              <textarea
                ref={textareaRef}
                value={text}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  const nextPos = e.target.selectionStart ?? nextVal.length;
                  updateText(nextVal);
                  setCursorPos(nextPos);
                }}
                onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? text.length)}
                onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart ?? text.length)}
                onSelect={(e) => setCursorPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
                onScroll={(e) => {
                  if (ghostMirrorRef.current) {
                    ghostMirrorRef.current.scrollTop = e.currentTarget.scrollTop;
                  }
                }}
                onCompositionStart={() => {
                  isComposingRef.current = true;
                  setIsComposing(true);
                }}
                onCompositionEnd={(e) => {
                  isComposingRef.current = false;
                  setIsComposing(false);
                  const target = e.currentTarget;
                  const nextVal = target.value;
                  const nextPos = target.selectionStart ?? nextVal.length;
                  if (nextVal !== textRef.current) {
                    updateText(nextVal);
                  }
                  setCursorPos(nextPos);
                  requestAnimationFrame(() => {
                    if (!textareaRef.current) return;
                    setCursorPos(
                      textareaRef.current.selectionStart ?? textareaRef.current.value.length,
                    );
                  });
                }}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                disabled={disabled}
                placeholder={
                  autocomplete.activeCandidate && text.length === 0 && !isComposing
                    ? ""
                    : turnActive
                      ? "在执行中途引导 Codex（按 Enter 注入指令）..."
                      : "向 Codex 提问...（/ 命令、@ 文件、$ 技能，支持拖拽或粘贴文件）"
                }
                rows={1}
                className="relative z-10 block min-h-[24px] max-h-40 w-full resize-none bg-transparent text-sm leading-5 text-text-primary placeholder:text-text-tertiary focus:outline-none disabled:opacity-50"
                style={{ height: "auto" }}
                onInput={(e) => {
                  const target = e.currentTarget;
                  target.style.height = "auto";
                  const ghostHeight = ghostMirrorRef.current?.scrollHeight ?? 0;
                  target.style.height = `${Math.min(Math.max(target.scrollHeight, ghostHeight, 24), 160)}px`;
                  if (ghostMirrorRef.current) {
                    ghostMirrorRef.current.scrollTop = target.scrollTop;
                  }
                }}
              />
            </div>

            {turnActive ? (
              <div className="flex shrink-0 items-center gap-1.5">
                {canSubmit && onQueue && (
                  <button
                    type="button"
                    onClick={handleQueue}
                    className="flex items-center gap-1 rounded-md border border-border-default bg-bg-elevated px-2.5 py-1.5 text-xs text-text-secondary hover:text-text-primary"
                    title="加入队列，当前轮次完成后自动执行（Ctrl/Cmd+Enter）"
                  >
                    <ListPlus className="h-3 w-3" /> 排队
                  </button>
                )}
                {canSubmit && activeTurnId && (
                  <button
                    type="button"
                    onClick={handleSubmit}
                    className="flex items-center gap-1 rounded-md bg-accent/20 px-2.5 py-1.5 text-xs text-accent hover:bg-accent/30"
                    title="引导当前执行中的轮次"
                  >
                    <CornerDownRight className="h-3 w-3" /> 引导
                  </button>
                )}
                <button
                  type="button"
                  onClick={onInterrupt}
                  disabled={!activeTurnId}
                  className="flex items-center gap-1.5 rounded-md bg-danger/20 px-3 py-1.5 text-xs text-danger hover:bg-danger/30 disabled:opacity-40"
                >
                  <Square className="h-3 w-3" /> 停止
                </button>
              </div>
            ) : isShellMode ? (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!canSubmit}
                className="flex shrink-0 items-center gap-1.5 rounded-md bg-warning/20 px-3 py-1.5 text-xs font-medium text-warning hover:bg-warning/30 disabled:opacity-40"
                title="执行无沙箱 Shell 命令"
              >
                <Terminal className="h-3 w-3" /> 执行 !
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!canSubmit}
                className="flex shrink-0 items-center gap-1.5 rounded-md bg-accent/20 px-3 py-1.5 text-xs text-accent hover:bg-accent/30 disabled:opacity-40"
              >
                <Send className="h-3 w-3" /> 发送
              </button>
            )}
          </div>
          {((autocomplete.activeCandidate && !disabled && !isComposing) ||
            (autocomplete.aiLoading && !disabled && !isComposing)) && (
            <div
              role="status"
              aria-live="polite"
              className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle/60 pt-1 text-[11px] text-text-tertiary"
            >
              {autocomplete.activeCandidate ? (
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0 rounded border border-accent/25 bg-accent/10 px-1.5 py-0 text-[10px] font-medium text-accent">
                    {autocomplete.activeCandidate.sourceLabel}
                  </span>
                  <button
                    type="button"
                    aria-label="采纳补全"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyAutocompleteFull();
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-border-default bg-bg-elevated px-1.5 py-0 font-mono text-[10px] text-text-secondary hover:border-accent/40 hover:text-text-primary transition-colors"
                  >
                    <span>Tab</span>
                    <span className="font-sans">采纳</span>
                  </button>
                  <button
                    type="button"
                    aria-label="逐词采纳"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyAutocompleteChunk();
                    }}
                    className="hidden sm:inline-flex shrink-0 items-center gap-1 rounded border border-border-subtle bg-bg-elevated/60 px-1.5 py-0 font-mono text-[10px] text-text-tertiary hover:text-text-primary transition-colors"
                  >
                    <span>Alt+→</span>
                    <span className="font-sans">逐词</span>
                  </button>
                  {autocomplete.candidateCount > 1 && (
                    <button
                      type="button"
                      aria-label="切换下一条补全候选"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        autocomplete.cycleNext();
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-border-subtle bg-bg-elevated/60 px-1.5 py-0 font-mono text-[10px] text-text-secondary hover:text-text-primary transition-colors"
                      title="Alt+] / Alt+[ 切换候选"
                    >
                      {autocomplete.activeIndex + 1}/{autocomplete.candidateCount}
                    </button>
                  )}
                  {autocomplete.aiLoading && (
                    <span className="inline-flex items-center gap-1 text-[10px] text-text-tertiary">
                      <Loader2 className="h-2.5 w-2.5 animate-spin text-accent" />
                      <span>AI 续写中</span>
                    </span>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-1.5 text-[10px] text-text-tertiary">
                  <Loader2 className="h-2.5 w-2.5 animate-spin text-accent" />
                  <span>AI 续写中...</span>
                </div>
              )}
              {autocomplete.activeCandidate && (
                <button
                  type="button"
                  aria-label="忽略当前补全"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    autocomplete.dismiss();
                  }}
                  className="shrink-0 font-mono text-[10px] text-text-tertiary hover:text-text-primary"
                >
                  Esc 忽略
                </button>
              )}
            </div>
          )}
        </div>

        {effectiveError && (
          <div className="mt-1.5 flex items-center gap-1.5 px-1 text-xs text-danger">
            <span className="h-1 w-1 rounded-full bg-danger" />
            <span>{effectiveError}</span>
          </div>
        )}
        <p className="mt-1.5 px-1 text-xs text-text-tertiary">
          {turnActive ? (
            <>Enter 引导执行，⌘/Ctrl+Enter 加入队列</>
          ) : (
            <>
              Enter 发送，Shift+Enter 换行 &middot; <code className="font-mono">Tab</code> 补全 &middot; <code className="font-mono">/</code> 命令 &middot; <code className="font-mono">@</code> 文件 &middot; <code className="font-mono">$</code> 技能 &middot; <code className="font-mono">!cmd</code> Shell
            </>
          )}{" "}
          &middot; 右键更多操作 &middot; 支持拖拽/粘贴文件
          &middot; Alt+V 语音录入
        </p>
      </div>
    </div>
  );
}
