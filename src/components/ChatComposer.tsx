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
  Shield,
  Lock,
  Check,
  Loader2,
  Upload,
  ListPlus,
  Terminal,
  AlertTriangle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  formatFileSize,
  isImageFile,
  readFileAsDataUrl,
  validateAttachmentFile,
  type StagedAttachment,
} from "@/lib/attachments";
import {
  APPROVAL_OPTIONS,
  SANDBOX_OPTIONS,
  type SimpleApprovalPolicy,
} from "@/lib/policy";
import type {
  FuzzyFileSearchResult,
  SandboxMode,
  SkillMetadata,
  UserInput,
} from "@/lib/types";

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
  | "find";

export interface SlashCommandDef {
  id: SlashCommandId;
  label: string;
  description: string;
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  { id: "new", label: "/new", description: "Start a fresh session" },
  { id: "review", label: "/review", description: "Review uncommitted git changes" },
  { id: "compact", label: "/compact", description: "Compact thread context window" },
  { id: "fork", label: "/fork", description: "Fork current thread into a new branch" },
  { id: "goal", label: "/goal", description: "Pin or edit thread objective & token budget" },
  { id: "find", label: "/find", description: "Search messages & commands in this thread" },
  { id: "diff", label: "/diff", description: "Open diff tab in inspector" },
  { id: "inspector", label: "/inspector", description: "Toggle right inspector drawer" },
  { id: "export", label: "/export", description: "Export conversation as Markdown" },
  { id: "tools", label: "/tools", description: "Open Tools, Skills & MCP console" },
];

export type ComposerAttachment = StagedAttachment;

export interface ComposerDraftInsert {
  nonce: number;
  text: string;
  replace?: boolean;
}

export interface ComposerExternalFiles {
  nonce: number;
  files: File[];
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
  approvalPolicy: SimpleApprovalPolicy;
  onApprovalPolicyChange: (next: SimpleApprovalPolicy) => void;
  sandboxMode: SandboxMode;
  onSandboxModeChange: (next: SandboxMode) => void;
  skills: SkillMetadata[];
  onSearchFiles: (query: string) => Promise<FuzzyFileSearchResult[]>;
  onUploadFile?: (file: File) => Promise<{ path: string }>;
  onRemoveStagedFile?: (path: string) => Promise<void> | void;
  draftInsert?: ComposerDraftInsert | null;
  externalFiles?: ComposerExternalFiles | null;
  openFilePickerNonce?: number;
  onSend: (parts: UserInput[], displayText: string) => Promise<boolean | void> | boolean | void;
  onQueue?: (parts: UserInput[], displayText: string) => void;
  onRunShellCommand?: (command: string) => Promise<void> | void;
  onInterrupt: () => void;
  onSlashCommand: (command: SlashCommandId) => void;
  sendError?: string | null;
}

const DRAFT_STORAGE_PREFIX = "codex-web-draft:";

function readStoredDraft(threadId: string | null | undefined): string {
  if (!threadId) return "";
  try {
    return sessionStorage.getItem(`${DRAFT_STORAGE_PREFIX}${threadId}`) ?? "";
  } catch {
    return "";
  }
}

function writeStoredDraft(threadId: string | null | undefined, value: string): void {
  if (!threadId) return;
  try {
    const key = `${DRAFT_STORAGE_PREFIX}${threadId}`;
    if (value) {
      sessionStorage.setItem(key, value);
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
  approvalPolicy,
  onApprovalPolicyChange,
  sandboxMode,
  onSandboxModeChange,
  skills,
  onSearchFiles,
  onUploadFile,
  onRemoveStagedFile,
  draftInsert,
  externalFiles,
  openFilePickerNonce,
  onSend,
  onQueue,
  onRunShellCommand,
  onInterrupt,
  onSlashCommand,
  sendError,
}: ChatComposerProps) {
  const internalRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = externalInputRef ?? internalRef;
  const fileInputRef = useRef<HTMLInputElement>(null);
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
      if (disabled || files.length === 0) return;
      setUploadError(null);

      for (const file of files) {
        const validationError = validateAttachmentFile(file);
        if (validationError) {
          setUploadError(validationError);
          continue;
        }

        const tempId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

        if (isImageFile(file)) {
          try {
            const dataUrl = await readFileAsDataUrl(file);
            setAttachments((prev) => [
              ...prev,
              {
                id: tempId,
                kind: "image",
                label: file.name || "image",
                sizeBytes: file.size,
                previewUrl: dataUrl,
                input: { type: "image", url: dataUrl },
              },
            ]);
          } catch (err) {
            setUploadError(err instanceof Error ? err.message : String(err));
          }
          continue;
        }

        if (!onUploadFile) {
          setUploadError(`Cannot upload "${file.name}": file staging is unavailable.`);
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
            input: { type: "mention", name: file.name, path: file.name },
          },
        ]);

        try {
          const { path } = await onUploadFile(file);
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
            `Failed to attach "${file.name}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    },
    [disabled, onUploadFile, onRemoveStagedFile],
  );

  useEffect(() => {
    if (!draftInsert || draftInsert.nonce === lastDraftNonceRef.current) return;
    lastDraftNonceRef.current = draftInsert.nonce;
    setText((prev) => {
      const next = draftInsert.replace
        ? draftInsert.text
        : prev
          ? `${prev}${prev.endsWith("\n") ? "" : "\n"}${draftInsert.text}`
          : draftInsert.text;
      setCursorPos(next.length);
      writeStoredDraft(lastThreadIdRef.current, next);
      return next;
    });
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, [draftInsert, textareaRef]);

  useEffect(() => {
    if (!externalFiles || externalFiles.nonce === lastExternalFilesNonceRef.current) return;
    lastExternalFilesNonceRef.current = externalFiles.nonce;
    void attachUploadedFiles(externalFiles.files);
  }, [externalFiles, attachUploadedFiles]);

  useEffect(() => {
    if (!openFilePickerNonce || openFilePickerNonce === lastFilePickerNonceRef.current) return;
    lastFilePickerNonceRef.current = openFilePickerNonce;
    fileInputRef.current?.click();
  }, [openFilePickerNonce]);

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(e.clipboardData?.items ?? []);
      const files = items
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => Boolean(file));
      if (files.length === 0) return;
      e.preventDefault();
      void attachUploadedFiles(files);
    },
    [attachUploadedFiles],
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
    clearComposer();
    onQueue(parts, displayText);
  }, [disabled, hasPendingUploads, onQueue, buildSubmission, attachments.length, clearComposer]);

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
  ]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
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

    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && turnActive && onQueue) {
      e.preventDefault();
      handleQueue();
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
  const effectiveError = uploadError || sendError;

  return (
    <div className="shrink-0 border-t border-border-subtle px-4 py-3">
      <div className="relative mx-auto max-w-3xl">
        {trigger && (activePopoverItems.length > 0 || searchingFiles) && (
          <div
            role="listbox"
            aria-label={
              trigger.kind === "slash"
                ? "Slash commands"
                : trigger.kind === "skill"
                  ? "Skills"
                  : "Workspace files"
            }
            className="absolute bottom-full left-0 right-0 z-30 mb-2 max-h-60 overflow-y-auto rounded-lg border border-border-default bg-bg-surface p-1 shadow-xl slide-up"
          >
            <div className="flex items-center justify-between px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
              <span className="flex items-center gap-1">
                {trigger.kind === "slash" && <Slash className="h-3 w-3 text-accent" />}
                {trigger.kind === "skill" && <Sparkles className="h-3 w-3 text-accent" />}
                {trigger.kind === "file" && <FileCode className="h-3 w-3 text-info" />}
                {trigger.kind === "slash"
                  ? "Commands"
                  : trigger.kind === "skill"
                    ? "Skills"
                    : "Files"}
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
                  aria-label="Working directory"
                  className="w-48 bg-bg-base px-1 font-mono text-[11px] text-text-primary focus:outline-none"
                />
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commitCwd();
                  }}
                  className="text-accent"
                  aria-label="Apply working directory"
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
                title={cwd || "Set working directory"}
              >
                {cwd || "default cwd"}
              </button>
            )}
          </div>

          <label className="flex items-center gap-1 rounded border border-border-subtle bg-bg-surface px-2 py-0.5 text-text-secondary">
            <Shield className="h-3 w-3 shrink-0 text-accent" />
            <select
              aria-label="Approval policy"
              value={approvalPolicy}
              onChange={(e) => onApprovalPolicyChange(e.target.value as SimpleApprovalPolicy)}
              disabled={turnActive}
              className="bg-transparent text-[11px] text-text-secondary focus:outline-none disabled:opacity-60"
            >
              {APPROVAL_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} className="bg-bg-surface text-text-primary">
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1 rounded border border-border-subtle bg-bg-surface px-2 py-0.5 text-text-secondary">
            <Lock className="h-3 w-3 shrink-0 text-info" />
            <select
              aria-label="Sandbox mode"
              value={sandboxMode}
              onChange={(e) => onSandboxModeChange(e.target.value as SandboxMode)}
              disabled={turnActive}
              className="bg-transparent text-[11px] text-text-secondary focus:outline-none disabled:opacity-60"
            >
              {SANDBOX_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} className="bg-bg-surface text-text-primary">
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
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
                Unsandboxed Shell
              </span>
              <span className="truncate text-warning/80">
                Runs directly in host shell via thread/shellCommand (bypasses sandbox)
              </span>
            </div>
          )}
          {isDragging && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center gap-2 rounded-lg bg-bg-surface/90 text-xs font-medium text-accent">
              <Upload className="h-4 w-4" />
              <span>Drop files or images to attach</span>
            </div>
          )}
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  title={att.stagedPath || att.label}
                  className="flex items-center gap-1.5 rounded-md border border-border-subtle bg-bg-elevated px-2 py-1 text-xs text-text-secondary"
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
                  <button
                    type="button"
                    onClick={() => removeAttachment(att.id)}
                    className="rounded p-0.5 text-text-tertiary hover:text-text-primary"
                    aria-label={`Remove ${att.label}`}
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
              title="Attach files or images (drag & drop, or paste)"
              aria-label="Attach files or images"
            >
              <Paperclip className="h-4 w-4" />
            </button>

            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => {
                updateText(e.target.value);
                setCursorPos(e.target.selectionStart ?? e.target.value.length);
              }}
              onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? text.length)}
              onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart ?? text.length)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              disabled={disabled}
              placeholder={
                turnActive
                  ? "Steer Codex mid-turn (Enter to inject guidance)..."
                  : "Ask Codex... (/ commands, @ files, $ skills, drop or paste files)"
              }
              rows={1}
              className="min-h-[24px] max-h-40 flex-1 resize-none bg-transparent text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none disabled:opacity-50"
              style={{ height: "auto" }}
              onInput={(e) => {
                const target = e.currentTarget;
                target.style.height = "auto";
                target.style.height = Math.min(target.scrollHeight, 160) + "px";
              }}
            />

            {turnActive ? (
              <div className="flex shrink-0 items-center gap-1.5">
                {canSubmit && onQueue && (
                  <button
                    type="button"
                    onClick={handleQueue}
                    className="flex items-center gap-1 rounded-md border border-border-default bg-bg-elevated px-2.5 py-1.5 text-xs text-text-secondary hover:text-text-primary"
                    title="Queue to run after current turn completes (Ctrl/Cmd+Enter)"
                  >
                    <ListPlus className="h-3 w-3" /> Queue
                  </button>
                )}
                {canSubmit && activeTurnId && (
                  <button
                    type="button"
                    onClick={handleSubmit}
                    className="flex items-center gap-1 rounded-md bg-accent/20 px-2.5 py-1.5 text-xs text-accent hover:bg-accent/30"
                    title="Steer active turn"
                  >
                    <CornerDownRight className="h-3 w-3" /> Steer
                  </button>
                )}
                <button
                  type="button"
                  onClick={onInterrupt}
                  disabled={!activeTurnId}
                  className="flex items-center gap-1.5 rounded-md bg-danger/20 px-3 py-1.5 text-xs text-danger hover:bg-danger/30 disabled:opacity-40"
                >
                  <Square className="h-3 w-3" /> Stop
                </button>
              </div>
            ) : isShellMode ? (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!canSubmit}
                className="flex shrink-0 items-center gap-1.5 rounded-md bg-warning/20 px-3 py-1.5 text-xs font-medium text-warning hover:bg-warning/30 disabled:opacity-40"
                title="Run unsandboxed shell command"
              >
                <Terminal className="h-3 w-3" /> Run !
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!canSubmit}
                className="flex shrink-0 items-center gap-1.5 rounded-md bg-accent/20 px-3 py-1.5 text-xs text-accent hover:bg-accent/30 disabled:opacity-40"
              >
                <Send className="h-3 w-3" /> Send
              </button>
            )}
          </div>
        </div>

        {effectiveError && (
          <div className="mt-1.5 flex items-center gap-1.5 px-1 text-xs text-danger">
            <span className="h-1 w-1 rounded-full bg-danger" />
            <span>{effectiveError}</span>
          </div>
        )}
        <p className="mt-1.5 px-1 text-xs text-text-tertiary">
          {turnActive ? (
            <>Enter to steer, ⌘/Ctrl+Enter to queue</>
          ) : (
            <>
              Enter to send, Shift+Enter newline &middot; <code className="font-mono">/</code> commands &middot; <code className="font-mono">@</code> files &middot; <code className="font-mono">$</code> skills &middot; <code className="font-mono">!cmd</code> shell
            </>
          )}{" "}
          &middot; Right-click for actions &middot; Drop/paste files
        </p>
      </div>
    </div>
  );
}
