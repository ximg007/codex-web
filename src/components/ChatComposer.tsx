import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  Send,
  Square,
  CornerDownRight,
  Image as ImageIcon,
  FileCode,
  Sparkles,
  Slash,
  X,
  FolderOpen,
  Shield,
  Lock,
  Check,
  Loader2,
} from "lucide-react";
import { cn } from "@/lib/utils";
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
  | "tools";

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
  { id: "diff", label: "/diff", description: "Open diff tab in inspector" },
  { id: "inspector", label: "/inspector", description: "Toggle right inspector drawer" },
  { id: "export", label: "/export", description: "Export conversation as Markdown" },
  { id: "tools", label: "/tools", description: "Open Tools, Skills & MCP console" },
];

export interface ComposerAttachment {
  id: string;
  input: UserInput;
  label: string;
  previewUrl?: string;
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
  onSend: (parts: UserInput[], displayText: string) => Promise<void> | void;
  onInterrupt: () => void;
  onSlashCommand: (command: SlashCommandId) => void;
  sendError?: string | null;
}

export function ChatComposer({
  inputRef: externalInputRef,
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
  onSend,
  onInterrupt,
  onSlashCommand,
  sendError,
}: ChatComposerProps) {
  const internalRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = externalInputRef ?? internalRef;
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [text, setText] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [fileResults, setFileResults] = useState<FuzzyFileSearchResult[]>([]);
  const [searchingFiles, setSearchingFiles] = useState(false);
  const [editingCwd, setEditingCwd] = useState(false);
  const [cwdDraft, setCwdDraft] = useState(cwd);

  useEffect(() => {
    setCwdDraft(cwd);
  }, [cwd]);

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
      setText(next);
      setCursorPos(before.length);
    },
    [text],
  );

  const applySlashCommand = useCallback(
    (cmd: SlashCommandDef) => {
      setText("");
      setCursorPos(0);
      onSlashCommand(cmd.id);
    },
    [onSlashCommand],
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

  const addImageFile = useCallback((file: File) => {
    if (!file.type.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : null;
      if (!dataUrl) return;
      setAttachments((prev) => [
        ...prev,
        {
          id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          label: file.name || "image",
          previewUrl: dataUrl,
          input: { type: "image", url: dataUrl },
        },
      ]);
    };
    reader.readAsDataURL(file);
  }, []);

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(e.clipboardData?.items ?? []);
      const imageItems = items.filter((item) => item.type.startsWith("image/"));
      if (imageItems.length === 0) return;
      e.preventDefault();
      for (const item of imageItems) {
        const file = item.getAsFile();
        if (file) addImageFile(file);
      }
    },
    [addImageFile],
  );

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleSubmit = useCallback(() => {
    if (disabled) return;
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;

    if (trimmed.startsWith("/") && attachments.length === 0) {
      const exact = SLASH_COMMANDS.find((cmd) => cmd.label === trimmed.toLowerCase());
      if (exact) {
        applySlashCommand(exact);
        return;
      }
    }

    const parts: UserInput[] = [
      ...attachments.map((entry) => entry.input),
      ...(trimmed ? [{ type: "text" as const, text: trimmed, text_elements: [] }] : []),
    ];
    const displayText =
      trimmed ||
      attachments.map((entry) => entry.label).join(" ");

    setText("");
    setCursorPos(0);
    setAttachments([]);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    onSend(parts, displayText);
  }, [disabled, text, attachments, applySlashCommand, onSend, textareaRef]);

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

  const canSubmit = !disabled && (text.trim().length > 0 || attachments.length > 0);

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

        <div className="rounded-lg border border-border-default bg-bg-surface px-3 py-2 focus-within:border-accent/50">
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="flex items-center gap-1.5 rounded-md border border-border-subtle bg-bg-elevated px-2 py-1 text-xs text-text-secondary"
                >
                  {att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt={att.label}
                      className="h-5 w-5 rounded object-cover"
                    />
                  ) : att.input.type === "skill" ? (
                    <Sparkles className="h-3 w-3 text-accent" />
                  ) : (
                    <FileCode className="h-3 w-3 text-info" />
                  )}
                  <span className="max-w-[160px] truncate font-mono text-[11px]">{att.label}</span>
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
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                for (const file of files) addImageFile(file);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={disabled}
              className="mb-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-tertiary hover:bg-bg-elevated hover:text-text-primary disabled:opacity-40 transition-colors"
              title="Attach image (or paste into box)"
              aria-label="Attach image"
            >
              <ImageIcon className="h-4 w-4" />
            </button>

            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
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
                  : "Ask Codex... (/ commands, @ files, $ skills, paste images)"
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

        {sendError && (
          <div className="mt-1.5 flex items-center gap-1.5 px-1 text-xs text-danger">
            <span className="h-1 w-1 rounded-full bg-danger" />
            <span>{sendError}</span>
          </div>
        )}
        <p className="mt-1.5 px-1 text-xs text-text-tertiary">
          Enter to {turnActive ? "steer" : "send"}, Shift+Enter newline &middot; <code className="font-mono">/</code> commands &middot; <code className="font-mono">@</code> files &middot; <code className="font-mono">$</code> skills &middot; Ctrl+Shift+N new
        </p>
      </div>
    </div>
  );
}
