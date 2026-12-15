import { memo, useState, useCallback, useMemo, useEffect, useRef } from "react";
import {
  ChevronRight,
  Terminal,
  FileCode,
  Brain,
  ListChecks,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertCircle,
  User,
  Bot,
  Plus,
  Minus,
  Pencil,
  Copy,
  Check,
  Clipboard,
  Globe,
  Wrench,
  Users,
  Minimize2,
  Image as ImageIcon,
  ShieldCheck,
  HelpCircle,
  FileDiff,
  ArrowRight,
  Sparkles,
  GitFork,
  RotateCcw,
  FileText,
  Send,
  X,
  Pin,
} from "lucide-react";
import { cn, formatDuration } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { StructuredConclusionView } from "@/components/StructuredConclusionView";
import { McpElicitationCard } from "@/components/McpElicitationCard";
import { LiveElapsed, TimePointBadge } from "@/components/ChatTiming";
import type { TurnFileChangeSummary } from "@/lib/structured-output";
import { copySanitizedText } from "@/lib/text-encoding";
import {
  formatElapsedDuration,
  resolveItemDurationMs,
  resolveServerRequestStartedAtMs,
} from "@/lib/timing";
import type { TurnPlanStepTiming } from "@/lib/thread-reducer";
import {
  buildEditedUserInput,
  type EditableMessageAttachment,
} from "@/lib/message-edit";
import type { CheckpointPreview, TurnCheckpoint } from "@/lib/checkpoints";
import type {
  CommandExecutionApprovalDecision,
  CommandExecutionRequestApprovalParams,
  FileChangeApprovalDecision,
  FileChangeRequestApprovalParams,
  FileUpdateChange,
  PatchChangeKind,
  PendingServerRequest,
  PermissionsRequestApprovalParams,
  ThreadItem,
  ToolRequestUserInputParams,
  ToolRequestUserInputResponse,
  TurnPlanStep,
  UserInput,
} from "@/lib/types";
import type { TurnCacheMetrics } from "@/lib/cache-telemetry";

// ── Message bubble ───────────────────────────────────────────────────

export const MessageItem = memo(function MessageItem({
  role,
  text,
  streaming = false,
  timestampMs = null,
  startedAtMs = null,
  durationMs = null,
  cacheMetrics = null,
  attachments = [],
  editableAttachments,
  turnCheckpoint = null,
  turnFileChanges = null,
  isEditing = false,
  pinned = false,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit,
  onPreviewCheckpoint,
  onJumpToFileChange,
  onTogglePin,
  onForkHere,
  onRevertBefore,
  onContextMenu,
}: {
  role: "user" | "assistant";
  text: string;
  streaming?: boolean;
  timestampMs?: number | null;
  startedAtMs?: number | null;
  durationMs?: number | null;
  cacheMetrics?: TurnCacheMetrics | null;
  attachments?: Array<{
    kind: "mention" | "skill" | "image" | "file";
    label: string;
    url?: string;
    path?: string;
  }>;
  editableAttachments?: EditableMessageAttachment[];
  turnCheckpoint?: TurnCheckpoint | null;
  turnFileChanges?: TurnFileChangeSummary | null;
  isEditing?: boolean;
  pinned?: boolean;
  onStartEdit?: () => void;
  onCancelEdit?: () => void;
  onSubmitEdit?: (
    parts: UserInput[],
    displayText: string,
    mode: "resend" | "fork",
    options?: { restoreCheckpointId?: string },
  ) => Promise<string | null | void> | string | null | void;
  onPreviewCheckpoint?: (checkpointId: string) => Promise<CheckpointPreview>;
  onJumpToFileChange?: (itemKey: string) => void;
  onTogglePin?: () => void;
  onForkHere?: () => void;
  onRevertBefore?: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLDivElement>) => void;
}) {
  const isUser = role === "user";
  const [copied, setCopied] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyMdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [editDraft, setEditDraft] = useState(text);
  const [keptAttachments, setKeptAttachments] = useState<EditableMessageAttachment[]>(
    () => editableAttachments ?? [],
  );
  const [editError, setEditError] = useState<string | null>(null);
  const [submittingMode, setSubmittingMode] = useState<"resend" | "fork" | null>(null);
  const [restoreFilesChecked, setRestoreFilesChecked] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [checkpointPreview, setCheckpointPreview] = useState<CheckpointPreview | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);
  const wasEditingRef = useRef(false);

  useEffect(() => {
    if (!isEditing) {
      wasEditingRef.current = false;
      setEditError(null);
      setSubmittingMode(null);
      setRestoreFilesChecked(false);
      setCheckpointPreview(null);
      setPreviewLoading(false);
      return;
    }
    if (wasEditingRef.current) {
      return;
    }
    wasEditingRef.current = true;
    setEditDraft(text);
    setKeptAttachments(editableAttachments ?? []);
    setEditError(null);
    setSubmittingMode(null);
    setRestoreFilesChecked(false);
    setCheckpointPreview(null);
    requestAnimationFrame(() => {
      const el = editTextareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      el.style.height = "auto";
      el.style.height = `${Math.min(Math.max(el.scrollHeight, 60), 260)}px`;
    });
  }, [isEditing, text, editableAttachments]);

  const canSubmitEdit = editDraft.trim().length > 0 || keptAttachments.length > 0;

  const handleCommitEdit = useCallback(
    async (mode: "resend" | "fork") => {
      if (!onSubmitEdit || submittingMode !== null || !canSubmitEdit) return;
      const { parts, displayText } = buildEditedUserInput(editDraft, keptAttachments);
      if (parts.length === 0) return;
      setEditError(null);
      setSubmittingMode(mode);
      try {
        const restoreCheckpointId =
          mode === "resend" && restoreFilesChecked && turnCheckpoint
            ? turnCheckpoint.checkpointId
            : undefined;
        const err = restoreCheckpointId
          ? await onSubmitEdit(parts, displayText, mode, { restoreCheckpointId })
          : await onSubmitEdit(parts, displayText, mode);
        if (typeof err === "string" && err) {
          setEditError(err);
        }
      } catch (e) {
        setEditError(e instanceof Error ? e.message : String(e));
      } finally {
        setSubmittingMode(null);
      }
    },
    [
      onSubmitEdit,
      submittingMode,
      canSubmitEdit,
      editDraft,
      keptAttachments,
      restoreFilesChecked,
      turnCheckpoint,
    ],
  );

  const handleToggleCheckpointPreview = useCallback(async () => {
    if (!turnCheckpoint || !onPreviewCheckpoint) return;
    if (checkpointPreview) {
      setCheckpointPreview(null);
      return;
    }
    setPreviewLoading(true);
    setEditError(null);
    try {
      const preview = await onPreviewCheckpoint(turnCheckpoint.checkpointId);
      setCheckpointPreview(preview);
    } catch (e) {
      setEditError(e instanceof Error ? e.message : String(e));
    } finally {
      setPreviewLoading(false);
    }
  }, [turnCheckpoint, onPreviewCheckpoint, checkpointPreview]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      if (copyMdTimerRef.current !== null) clearTimeout(copyMdTimerRef.current);
    };
  }, []);

  const handleCopy = useCallback(() => {
    void copySanitizedText(text, { includeHtml: true }).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 2000);
    });
  }, [text]);

  const handleCopyMarkdown = useCallback(() => {
    const prefix = isUser ? "用户" : "助手";
    void copySanitizedText(`**${prefix}:**\n\n${text}`, { includeHtml: true }).then((ok) => {
      if (!ok) return;
      setCopiedMd(true);
      if (copyMdTimerRef.current !== null) clearTimeout(copyMdTimerRef.current);
      copyMdTimerRef.current = setTimeout(() => {
        copyMdTimerRef.current = null;
        setCopiedMd(false);
      }, 2000);
    });
  }, [isUser, text]);

  return (
    <div className="group fade-in py-2">
      <div className={cn("flex gap-3", isUser && "flex-row-reverse")}>
        <div
          className={cn(
            "flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-xs font-medium",
            isUser
              ? "bg-accent/15 text-accent"
              : "bg-bg-elevated text-accent",
          )}
        >
          {isUser ? <User className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
        </div>
        <div className={cn("min-w-0", isEditing ? "w-full max-w-[92%]" : "max-w-[85%]", isUser && "flex flex-col items-end")}>
          {/* Time point & copy actions */}
          {!isEditing && (
            <div className={cn("mb-0.5 flex items-center gap-1.5", isUser ? "flex-row-reverse" : "")}>
              {timestampMs !== null && <TimePointBadge timestampMs={timestampMs} />}
              {!isUser && streaming && startedAtMs !== null && (
                <LiveElapsed startedAtMs={startedAtMs} prefix="生成 " className="text-accent/90" />
              )}
              {!isUser && !streaming && durationMs !== null && durationMs > 0 && (
                <span
                  className="shrink-0 font-mono text-[10px] tabular-nums text-text-tertiary"
                  title="本轮总耗时"
                >
                  耗时 {formatElapsedDuration(durationMs)}
                </span>
              )}
              {!isUser && !streaming && cacheMetrics && (
                <span
                  data-testid="turn-cache-badge"
                  data-cache-tier={cacheMetrics.tier}
                  title={cacheMetrics.tooltip}
                  className={cn(
                    "shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] tabular-nums",
                    cacheMetrics.tier === "high"
                      ? "border-success/30 bg-success/10 text-success"
                      : cacheMetrics.tier === "warm"
                        ? "border-warning/30 bg-warning/10 text-warning"
                        : "border-danger/30 bg-danger/10 text-danger",
                  )}
                >
                  KV {cacheMetrics.percentText}
                </span>
              )}
              <div
                className={cn(
                  "flex items-center gap-0.5 transition-opacity",
                  pinned ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                  isUser ? "flex-row-reverse" : "",
                )}
              >
              {onTogglePin && !streaming && (
                <button
                  type="button"
                  onClick={onTogglePin}
                  className={cn(
                    "flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors",
                    pinned
                      ? "bg-accent/15 text-accent font-medium"
                      : "text-text-tertiary hover:text-accent hover:bg-bg-elevated",
                  )}
                  title={pinned ? "取消钉选关键上下文" : "钉选为关键上下文（精简新会话时保留）"}
                >
                  <Pin className="h-2.5 w-2.5" />
                  <span>{pinned ? "已钉选" : "钉选"}</span>
                </button>
              )}
              {isUser && onStartEdit && !streaming && (
                <button
                  type="button"
                  onClick={onStartEdit}
                  className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-accent hover:bg-bg-elevated transition-colors"
                  title="编辑并重新执行此消息"
                >
                  <Pencil className="h-2.5 w-2.5" />
                  <span>编辑</span>
                </button>
              )}
            <button
              onClick={handleCopy}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-text-primary hover:bg-bg-elevated transition-colors"
              title="复制消息"
            >
              {copied ? (
                <>
                  <Check className="h-2.5 w-2.5 text-success" />
                  <span className="text-success">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="h-2.5 w-2.5" />
                  <span>复制</span>
                </>
              )}
            </button>
            <button
              onClick={handleCopyMarkdown}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-text-primary hover:bg-bg-elevated transition-colors"
              title="复制为 Markdown（含角色）"
            >
              {copiedMd ? (
                <>
                  <Check className="h-2.5 w-2.5 text-success" />
                  <span className="text-success">已复制</span>
                </>
              ) : (
                <>
                  <Clipboard className="h-2.5 w-2.5" />
                  <span>Markdown</span>
                </>
              )}
            </button>
            {onForkHere && !streaming && (
              <button
                type="button"
                onClick={onForkHere}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-accent hover:bg-bg-elevated transition-colors"
                title="从此轮次创建新分支"
              >
                <GitFork className="h-2.5 w-2.5" />
                <span>分支</span>
              </button>
            )}
            {onRevertBefore && !streaming && (
              <button
                type="button"
                onClick={onRevertBefore}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-warning hover:bg-bg-elevated transition-colors"
                title="回退对话历史到此轮次之前"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                <span>回退</span>
              </button>
            )}
              </div>
          </div>
          )}
          <div
            onContextMenu={onContextMenu}
            className={cn(
              "min-w-0 rounded-lg px-3.5 py-2.5 text-sm leading-relaxed",
              isUser && isEditing
                ? "w-full border border-accent/60 bg-bg-surface text-text-primary shadow-sm"
                : isUser
                ? "bg-accent/10 text-text-primary"
                : "bg-bg-surface text-text-primary",
            )}
          >
            {isUser && isEditing ? (
              <div className="space-y-2.5">
                {keptAttachments.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {keptAttachments.map((att) => (
                      <span
                        key={att.id}
                        title={att.path || att.label}
                        className="inline-flex items-center gap-1 rounded border border-border-subtle bg-bg-elevated px-1.5 py-0.5 font-mono text-[11px] text-text-secondary"
                      >
                        {att.kind === "skill" ? (
                          <Sparkles className="h-2.5 w-2.5 text-accent" />
                        ) : att.kind === "image" ? (
                          <ImageIcon className="h-2.5 w-2.5 text-info" />
                        ) : att.kind === "file" ? (
                          <FileText className="h-2.5 w-2.5 text-accent" />
                        ) : (
                          <FileCode className="h-2.5 w-2.5 text-info" />
                        )}
                        <span className="max-w-[160px] truncate">{att.label}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setKeptAttachments((prev) => prev.filter((item) => item.id !== att.id))
                          }
                          disabled={submittingMode !== null}
                          aria-label={`移除附件 ${att.label}`}
                          className="rounded p-0.5 text-text-tertiary hover:text-text-primary disabled:opacity-40"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <textarea
                  ref={editTextareaRef}
                  aria-label="编辑已发送消息"
                  value={editDraft}
                  disabled={submittingMode !== null}
                  onChange={(e) => {
                    setEditDraft(e.target.value);
                    e.currentTarget.style.height = "auto";
                    e.currentTarget.style.height = `${Math.min(Math.max(e.currentTarget.scrollHeight, 60), 260)}px`;
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      if (submittingMode === null) onCancelEdit?.();
                      return;
                    }
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleCommitEdit("resend");
                    }
                  }}
                  rows={2}
                  className="w-full resize-none rounded border border-border-default bg-bg-base px-2.5 py-2 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent/60 focus:outline-none disabled:opacity-50"
                  placeholder="输入新的提示词..."
                />
                {editError && (
                  <div className="flex items-center gap-1.5 text-xs text-danger">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>{editError}</span>
                  </div>
                )}
                {turnCheckpoint && (
                  <div className="space-y-1.5 rounded border border-border-subtle bg-bg-elevated/60 px-2.5 py-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="flex cursor-pointer items-center gap-2 text-text-primary">
                        <input
                          type="checkbox"
                          checked={restoreFilesChecked}
                          disabled={submittingMode !== null}
                          onChange={(e) => setRestoreFilesChecked(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-border-default accent-accent"
                        />
                        <span>同时恢复工作区文件到此轮之前（自动创建撤销备份）</span>
                      </label>
                      {onPreviewCheckpoint && (
                        <button
                          type="button"
                          onClick={() => void handleToggleCheckpointPreview()}
                          disabled={previewLoading || submittingMode !== null}
                          className="flex items-center gap-1 rounded border border-border-subtle bg-bg-surface px-2 py-0.5 text-[11px] text-text-secondary hover:text-text-primary disabled:opacity-40"
                        >
                          {previewLoading ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <FileDiff className="h-3 w-3" />
                          )}
                          <span>{checkpointPreview ? "收起差异" : "预览文件差异"}</span>
                        </button>
                      )}
                    </div>
                    {checkpointPreview && (
                      <div className="space-y-1.5 border-t border-border-subtle pt-1.5 text-[11px]">
                        {checkpointPreview.headChanged && (
                          <div className="rounded bg-warning/10 px-2 py-1 text-warning">
                            注意：自该轮快照后 Git HEAD 已发生变动；恢复仅还原工作区文件内容，不修改提交历史。
                          </div>
                        )}
                        {!checkpointPreview.hasChanges ? (
                          <p className="text-text-tertiary">当前工作区与该轮前快照完全一致，无需恢复文件。</p>
                        ) : (
                          <>
                            <div className="flex flex-wrap gap-1.5">
                              {checkpointPreview.files.map((file) => (
                                <span
                                  key={`${file.status}:${file.path}`}
                                  className="inline-flex items-center gap-1 rounded border border-border-subtle bg-bg-surface px-1.5 py-0.5 font-mono text-[10px] text-text-secondary"
                                >
                                  <span
                                    className={cn(
                                      "font-semibold",
                                      file.status === "A"
                                        ? "text-success"
                                        : file.status === "D"
                                          ? "text-danger"
                                          : "text-warning",
                                    )}
                                  >
                                    {file.status}
                                  </span>
                                  <span>{file.path}</span>
                                </span>
                              ))}
                            </div>
                            {checkpointPreview.diffPreview && (
                              <pre className="max-h-40 overflow-auto rounded bg-bg-base p-2 font-mono text-[10px] leading-relaxed text-text-secondary">
                                {checkpointPreview.diffPreview}
                              </pre>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-text-tertiary">
                  <span>
                    {turnCheckpoint
                      ? "默认仅回退对话历史；勾选上方快照选项可同步恢复工作区文件"
                      : "原地重跑会回退此轮及之后的对话历史（不撤回本地文件改动）；保留原记录请选「分支重跑」"}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={onCancelEdit}
                      disabled={submittingMode !== null}
                      className="rounded border border-border-default px-2.5 py-1 text-xs text-text-secondary hover:bg-bg-elevated hover:text-text-primary disabled:opacity-40"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCommitEdit("fork")}
                      disabled={!canSubmitEdit || submittingMode !== null}
                      className="flex items-center gap-1 rounded border border-border-default bg-bg-elevated px-2.5 py-1 text-xs text-text-primary hover:border-accent/50 hover:text-accent disabled:opacity-40"
                      title="保留原会话，从上一轮创建新分支并用新提示词执行"
                    >
                      {submittingMode === "fork" ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <GitFork className="h-3 w-3" />
                      )}
                      <span>分支重跑</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCommitEdit("resend")}
                      disabled={!canSubmitEdit || submittingMode !== null}
                      className="flex items-center gap-1 rounded bg-accent/20 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/30 disabled:opacity-40"
                      title="回退到此轮前并按新提示词原地重跑（Enter）"
                    >
                      {submittingMode === "resend" ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Send className="h-3 w-3" />
                      )}
                      <span>保存并重跑</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <>
            {isUser && attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {attachments.map((att, idx) =>
                  att.kind === "image" && att.url ? (
                    <img
                      key={`img-${idx}`}
                      src={att.url}
                      alt={att.label}
                      className="max-h-36 max-w-[220px] rounded border border-border-subtle object-contain"
                    />
                  ) : (
                    <span
                      key={`chip-${idx}`}
                      title={att.path || att.label}
                      className="inline-flex items-center gap-1 rounded border border-border-subtle bg-bg-elevated/80 px-1.5 py-0.5 font-mono text-[11px] text-text-secondary"
                    >
                      {att.kind === "skill" ? (
                        <Sparkles className="h-2.5 w-2.5 text-accent" />
                      ) : att.kind === "image" ? (
                        <ImageIcon className="h-2.5 w-2.5 text-info" />
                      ) : att.kind === "file" ? (
                        <FileText className="h-2.5 w-2.5 text-accent" />
                      ) : (
                        <FileCode className="h-2.5 w-2.5 text-info" />
                      )}
                      <span>{att.label}</span>
                    </span>
                  ),
                )}
              </div>
            )}
            {isUser ? (
              text || attachments.length === 0 ? (
                <p className="whitespace-pre-wrap break-words">{text}</p>
              ) : null
            ) : (
              <StructuredConclusionView
                content={text}
                streaming={streaming}
                fileChanges={turnFileChanges}
                onJumpToFileChange={onJumpToFileChange}
                className={cn(streaming && !text.endsWith("\n") && "blink-cursor")}
              />
            )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

// ── Reasoning ─────────────────────────────────────────────────────────

export const ReasoningItem = memo(function ReasoningItem({
  summary,
  content = [],
  streaming = false,
  defaultExpanded = false,
  durationMs = null,
  startedAtMs = null,
  completedAtMs = null,
}: {
  summary: string[];
  content?: string[];
  streaming?: boolean;
  defaultExpanded?: boolean;
  durationMs?: number | null;
  startedAtMs?: number | null;
  completedAtMs?: number | null;
}) {
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const expanded = manualExpanded ?? (streaming || defaultExpanded);
  const hasSummary = summary.some((line) => line.trim().length > 0);
  const hasContent = content.some((line) => line.trim().length > 0);
  if (!hasSummary && !hasContent && !streaming) return null;
  const resolvedDurationMs =
    durationMs !== null
      ? durationMs
      : startedAtMs !== null && completedAtMs !== null
        ? Math.max(0, completedAtMs - startedAtMs)
        : null;
  const timePointMs = startedAtMs ?? completedAtMs;

  return (
    <div className="fade-in py-1">
      <button
        onClick={() => setManualExpanded(!expanded)}
        className="flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
      >
        <div
          className={cn(
            "flex h-5 w-5 items-center justify-center rounded transition-colors",
            expanded || streaming ? "bg-accent/15 text-accent" : "text-text-tertiary",
          )}
        >
          {streaming ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Brain className="h-3 w-3" />
          )}
        </div>
        <span>{streaming ? "思考中..." : "推理过程"}</span>
        {streaming && startedAtMs !== null && (
          <LiveElapsed startedAtMs={startedAtMs} className="text-accent" />
        )}
        {resolvedDurationMs !== null && resolvedDurationMs > 0 && !streaming && (
          <span className="font-mono text-[10px] tabular-nums text-text-tertiary">
            {formatDuration(resolvedDurationMs)}
          </span>
        )}
        {timePointMs !== null && <TimePointBadge timestampMs={timePointMs} withSeconds />}
        <ChevronRight
          className={cn("h-3 w-3 transition-transform duration-200", expanded && "rotate-90")}
        />
      </button>
      {expanded && (
        <div className="ml-6 mt-1.5 space-y-2 border-l border-border-subtle pl-3 text-xs text-text-secondary">
          {summary.map((entry, idx) =>
            entry.trim() ? (
              <div key={`summary-${idx}`} className="leading-relaxed">
                <MarkdownRenderer content={entry} streaming={streaming} className="text-xs text-text-secondary" />
              </div>
            ) : null,
          )}
          {content.map((entry, idx) =>
            entry.trim() ? (
              <pre
                key={`content-${idx}`}
                className="overflow-x-auto whitespace-pre-wrap rounded border border-border-subtle bg-bg-base/70 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-text-tertiary"
              >
                {entry}
              </pre>
            ) : null,
          )}
        </div>
      )}
    </div>
  );
});

// ── Plan ──────────────────────────────────────────────────────────────

export const PlanItem = memo(function PlanItem({
  text,
  streaming = false,
  startedAtMs = null,
  completedAtMs = null,
}: {
  text: string;
  streaming?: boolean;
  startedAtMs?: number | null;
  completedAtMs?: number | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const durationMs =
    !streaming && startedAtMs !== null && completedAtMs !== null
      ? Math.max(0, completedAtMs - startedAtMs)
      : null;
  const timePointMs = startedAtMs ?? completedAtMs;
  return (
    <div className="fade-in py-1">
      <button
        onClick={() => setExpanded((p) => !p)}
        className="flex items-center gap-1.5 text-xs text-info hover:text-text-secondary"
      >
        <ListChecks className="h-3 w-3" />
        <span>{streaming ? "规划中..." : "执行计划"}</span>
        {streaming && startedAtMs !== null && (
          <LiveElapsed startedAtMs={startedAtMs} className="text-info" />
        )}
        {durationMs !== null && durationMs > 0 && (
          <span className="font-mono text-[10px] tabular-nums text-text-tertiary">
            {formatDuration(durationMs)}
          </span>
        )}
        {timePointMs !== null && <TimePointBadge timestampMs={timePointMs} withSeconds />}
        <ChevronRight className={cn("h-3 w-3 transition-transform", expanded && "rotate-90")} />
      </button>
      {(expanded || streaming) && (
        <div className="ml-4 mt-1 border-l border-border-subtle pl-3 text-xs text-text-secondary">
          <MarkdownRenderer content={text} streaming={streaming} className="text-xs text-text-secondary" />
        </div>
      )}
    </div>
  );
});

// ── Live Turn Plan Strip ──────────────────────────────────────────────

export const TurnPlanStrip = memo(function TurnPlanStrip({
  explanation,
  plan,
  stepTimings,
}: {
  explanation: string | null;
  plan: TurnPlanStep[];
  stepTimings?: Record<string, TurnPlanStepTiming>;
}) {
  const [collapsed, setCollapsed] = useState(false);
  if (!plan.length) return null;
  const completedCount = plan.filter((entry) => entry.status === "completed").length;

  return (
    <div className="rounded-lg border border-border-subtle bg-bg-surface/90 px-3 py-2 text-xs">
      <button
        onClick={() => setCollapsed((prev) => !prev)}
        className="flex w-full items-center gap-2 text-left"
      >
        <ListChecks className="h-3.5 w-3.5 shrink-0 text-info" />
        <span className="font-medium text-text-primary">
          计划 ({completedCount}/{plan.length})
        </span>
        {explanation && (
          <span className="truncate text-[11px] text-text-tertiary">{explanation}</span>
        )}
        <ChevronRight
          className={cn(
            "ml-auto h-3 w-3 shrink-0 text-text-tertiary transition-transform",
            !collapsed && "rotate-90",
          )}
        />
      </button>
      {!collapsed && (
        <ul className="mt-2 space-y-1 border-t border-border-subtle pt-2">
          {plan.map((step, idx) => {
            const timing = stepTimings?.[step.step];
            const doneMs =
              step.status === "completed" &&
              timing &&
              timing.completedAtMs !== null
                ? Math.max(0, timing.completedAtMs - timing.startedAtMs)
                : null;
            return (
            <li key={idx} className="flex items-start gap-2 text-[11px]">
              {step.status === "completed" ? (
                <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-success" />
              ) : step.status === "inProgress" ? (
                <Loader2 className="mt-0.5 h-3 w-3 shrink-0 animate-spin text-accent" />
              ) : (
                <span className="mt-1 h-2 w-2 shrink-0 rounded-full border border-text-tertiary" />
              )}
              <span
                className={cn(
                  step.status === "completed"
                    ? "text-text-tertiary line-through"
                    : step.status === "inProgress"
                      ? "text-text-primary font-medium"
                      : "text-text-secondary",
                )}
              >
                {step.step}
              </span>
              {step.status === "inProgress" && timing && (
                <LiveElapsed
                  startedAtMs={timing.startedAtMs}
                  className="ml-auto text-accent"
                />
              )}
              {doneMs !== null && doneMs > 0 && (
                <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-text-tertiary">
                  {formatElapsedDuration(doneMs)}
                </span>
              )}
            </li>
            );
          })}
        </ul>
      )}
    </div>
  );
});

// ── Command execution ────────────────────────────────────────────────

const STATUS_BADGE: Record<string, { label: string; className: string }> = {
  completed: { label: "已完成", className: "bg-success/15 text-success" },
  applied: { label: "已应用", className: "bg-success/15 text-success" },
  failed: { label: "失败", className: "bg-danger/15 text-danger" },
  declined: { label: "已拒绝", className: "bg-danger/15 text-danger" },
  inProgress: { label: "运行中", className: "bg-warning/15 text-warning" },
  pending: { label: "等待中", className: "bg-text-tertiary/15 text-text-tertiary" },
  interrupted: { label: "已中断", className: "bg-warning/15 text-warning" },
};

function formatItemStatus(status: string): string {
  return STATUS_BADGE[status]?.label ?? status;
}

export const CommandItem = memo(function CommandItem({
  item,
  liveOutput,
}: {
  item: Extract<ThreadItem, { type: "commandExecution" }>;
  liveOutput?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const outputText = liveOutput ?? item.aggregatedOutput ?? "";
  const isRunning = item.status === "inProgress";
  const completedDurationMs = isRunning ? null : resolveItemDurationMs(item);
  const timePointMs = item.startedAtMs ?? item.completedAtMs ?? null;

  const actionSummary = useMemo(() => {
    if (!item.commandActions?.length) return null;
    const labels = item.commandActions
      .map((action) => {
        if (action.type === "read") return `读取 ${action.name}`;
        if (action.type === "search") return `搜索 ${action.query ?? ""}`.trim();
        if (action.type === "listFiles") return `列出 ${action.path ?? "."}`;
        return null;
      })
      .filter((label): label is string => Boolean(label));
    return labels.length ? labels.slice(0, 3).join(" · ") : null;
  }, [item.commandActions]);

  const statusIcon = (() => {
    switch (item.status) {
      case "completed":
        return item.exitCode === 0 || item.exitCode === null ? (
          <CheckCircle2 className="h-3.5 w-3.5 text-success" />
        ) : (
          <XCircle className="h-3.5 w-3.5 text-danger" />
        );
      case "failed":
      case "declined":
        return <XCircle className="h-3.5 w-3.5 text-danger" />;
      case "inProgress":
        return <Loader2 className="h-3.5 w-3.5 animate-spin text-warning" />;
      default:
        return <AlertCircle className="h-3.5 w-3.5 text-text-tertiary" />;
    }
  })();

  const badge = STATUS_BADGE[item.status] ?? STATUS_BADGE.pending;

  return (
    <div className="fade-in py-1.5">
      <button
        onClick={() => setExpanded((p) => !p)}
        className="w-full rounded-lg border border-border-subtle bg-bg-surface px-3 py-2.5 text-left hover:border-border-default hover:bg-bg-elevated/50 transition-all duration-150"
      >
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent/10">
            <Terminal className="h-3.5 w-3.5 text-accent" />
          </div>
          <code className="flex-1 truncate font-mono text-xs text-text-primary">
            {item.command}
          </code>
          {statusIcon}
          <ChevronRight className={cn("h-3 w-3 text-text-tertiary transition-transform duration-200", expanded && "rotate-90")} />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium", badge.className)}>
            {badge.label}
          </span>
          {item.exitCode !== null && (
            <span className="text-[10px] text-text-tertiary font-mono">
              退出码: {item.exitCode}
            </span>
          )}
          {isRunning && item.startedAtMs != null && (
            <LiveElapsed startedAtMs={item.startedAtMs} className="text-warning" />
          )}
          {completedDurationMs !== null && (
            <span className="font-mono text-[10px] tabular-nums text-text-tertiary">
              {formatDuration(completedDurationMs)}
            </span>
          )}
          {actionSummary && (
            <span className="truncate text-[10px] text-text-tertiary">{actionSummary}</span>
          )}
          {timePointMs !== null && (
            <TimePointBadge timestampMs={timePointMs} withSeconds className="ml-auto" />
          )}
        </div>
      </button>
      {(expanded || (isRunning && outputText.length > 0)) && outputText && (
        <div className="mt-1.5 ml-8">
          <pre className="max-h-64 overflow-auto rounded-md border border-border-subtle bg-bg-base p-3 font-mono text-xs text-text-secondary whitespace-pre-wrap break-words">
            {isRunning && !expanded && outputText.length > 1600
              ? `...\n${outputText.slice(-1600)}`
              : outputText}
          </pre>
        </div>
      )}
    </div>
  );
});

// ── Unified Diff viewer ───────────────────────────────────────────────

export function countDiffLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

export const UnifiedDiffView = memo(function UnifiedDiffView({ diff }: { diff: string }) {
  const lines = useMemo(() => diff.split("\n"), [diff]);
  return (
    <pre className="max-h-72 overflow-auto rounded-md border border-border-subtle bg-bg-base p-2 font-mono text-[11px] leading-relaxed">
      {lines.map((line, idx) => {
        const lineClass =
          line.startsWith("+") && !line.startsWith("+++")
            ? "bg-success/10 text-success"
            : line.startsWith("-") && !line.startsWith("---")
              ? "bg-danger/10 text-danger"
              : line.startsWith("@@")
                ? "text-info"
                : "text-text-secondary";
        return (
          <div key={idx} className={cn("px-1.5 whitespace-pre", lineClass)}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
});

// ── File changes ──────────────────────────────────────────────────────

const CHANGE_KIND_CONFIG: Record<string, { icon: typeof Plus; label: string; className: string }> = {
  add: { icon: Plus, label: "新增", className: "text-success" },
  create: { icon: Plus, label: "新建", className: "text-success" },
  delete: { icon: Minus, label: "删除", className: "text-danger" },
  remove: { icon: Minus, label: "移除", className: "text-danger" },
  update: { icon: Pencil, label: "更新", className: "text-info" },
  edit: { icon: Pencil, label: "编辑", className: "text-info" },
  modify: { icon: Pencil, label: "修改", className: "text-info" },
};

export type CompatibleFileChange =
  | FileUpdateChange
  | { path: string; kind?: PatchChangeKind; changeKind?: string; diff?: string };

function resolveChangeMeta(change: CompatibleFileChange): {
  kindType: string;
  movePath: string | null;
  diff: string;
} {
  if ("kind" in change && change.kind && typeof change.kind === "object") {
    return {
      kindType: change.kind.type,
      movePath: change.kind.type === "update" ? change.kind.move_path : null,
      diff: typeof change.diff === "string" ? change.diff : "",
    };
  }
  return {
    kindType: ("changeKind" in change && change.changeKind) || "update",
    movePath: null,
    diff: "diff" in change && typeof change.diff === "string" ? change.diff : "",
  };
}

export const FileChangeItem = memo(function FileChangeItem({
  changes,
  status,
  startedAtMs = null,
  completedAtMs = null,
}: {
  changes: CompatibleFileChange[];
  status: string;
  startedAtMs?: number | null;
  completedAtMs?: number | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const [openDiffs, setOpenDiffs] = useState<Record<number, boolean>>({});
  const isRunning = status === "inProgress";
  const durationMs =
    !isRunning && startedAtMs !== null && completedAtMs !== null
      ? Math.max(0, completedAtMs - startedAtMs)
      : null;
  const timePointMs = startedAtMs ?? completedAtMs;

  const totals = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const entry of changes) {
      const { diff } = resolveChangeMeta(entry);
      if (diff) {
        const stats = countDiffLines(diff);
        added += stats.added;
        removed += stats.removed;
      }
    }
    return { added, removed };
  }, [changes]);
  // early return 必须放在所有 Hook 之后，否则 changes 由空变非空时 Hook 数量不一致
  if (!changes.length) return null;

  return (
    <div className="fade-in py-1.5">
      <button
        onClick={() => setExpanded((p) => !p)}
        className="w-full rounded-lg border border-border-subtle bg-bg-surface px-3 py-2.5 text-left hover:border-border-default hover:bg-bg-elevated/50 transition-all duration-150"
      >
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-info/10">
            <FileCode className="h-3.5 w-3.5 text-info" />
          </div>
          <span className="text-xs text-text-primary font-medium">
            {changes.length} 个文件变更
          </span>
          <span className="text-[10px] text-text-tertiary">({formatItemStatus(status)})</span>
          {(totals.added > 0 || totals.removed > 0) && (
            <span className="flex items-center gap-1 font-mono text-[10px]">
              {totals.added > 0 && <span className="text-success">+{totals.added}</span>}
              {totals.removed > 0 && <span className="text-danger">-{totals.removed}</span>}
            </span>
          )}
          {isRunning && startedAtMs !== null && (
            <LiveElapsed startedAtMs={startedAtMs} className="text-warning" />
          )}
          {durationMs !== null && durationMs > 0 && (
            <span className="font-mono text-[10px] tabular-nums text-text-tertiary">
              {formatDuration(durationMs)}
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            {timePointMs !== null && <TimePointBadge timestampMs={timePointMs} withSeconds />}
            <ChevronRight className={cn("h-3 w-3 text-text-tertiary transition-transform duration-200", expanded && "rotate-90")} />
          </div>
        </div>
      </button>
      {expanded && (
        <div className="mt-1.5 ml-8 space-y-1.5">
          {changes.map((entry, idx) => {
            const { kindType, movePath, diff } = resolveChangeMeta(entry);
            const config = CHANGE_KIND_CONFIG[kindType];
            const Icon = config?.icon ?? Pencil;
            const stats = diff ? countDiffLines(diff) : null;
            const diffOpen = Boolean(openDiffs[idx]);
            return (
              <div key={idx} className="space-y-1">
                <div className="flex items-center gap-2 rounded-md border border-border-subtle bg-bg-surface px-3 py-1.5 font-mono text-xs">
                  {config ? (
                    <Icon className={cn("h-3.5 w-3.5 shrink-0", config.className)} />
                  ) : (
                    <span className="rounded bg-text-tertiary/15 px-1 py-0.5 text-[10px] font-medium uppercase text-text-tertiary">
                      {kindType}
                    </span>
                  )}
                  <span className="truncate text-text-secondary">
                    {entry.path}
                    {movePath ? (
                      <span className="inline-flex items-center gap-1 text-text-tertiary">
                        <ArrowRight className="mx-1 inline h-3 w-3" />
                        {movePath}
                      </span>
                    ) : null}
                  </span>
                  {stats && (stats.added > 0 || stats.removed > 0) && (
                    <span className="ml-auto flex shrink-0 items-center gap-1 text-[10px]">
                      {stats.added > 0 && <span className="text-success">+{stats.added}</span>}
                      {stats.removed > 0 && <span className="text-danger">-{stats.removed}</span>}
                    </span>
                  )}
                  {diff && (
                    <button
                      onClick={() => setOpenDiffs((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                      className="flex shrink-0 items-center gap-1 rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-tertiary hover:text-text-primary"
                    >
                      <FileDiff className="h-3 w-3" />
                      {diffOpen ? "隐藏差异" : "差异"}
                    </button>
                  )}
                </div>
                {diffOpen && diff && <UnifiedDiffView diff={diff} />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

// ── Additional v2 ThreadItems (zero silent drops) ─────────────────────

export const McpToolCallItem = memo(function McpToolCallItem({
  item,
  progress = [],
}: {
  item: Extract<ThreadItem, { type: "mcpToolCall" }>;
  progress?: string[];
}) {
  const [expanded, setExpanded] = useState(false);
  const isRunning = item.status === "inProgress";
  const completedDurationMs = isRunning ? null : resolveItemDurationMs(item);
  const timePointMs = item.startedAtMs ?? item.completedAtMs ?? null;
  return (
    <div className="fade-in py-1.5">
      <button
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full rounded-lg border border-border-subtle bg-bg-surface px-3 py-2 text-left hover:border-border-default transition-colors"
      >
        <div className="flex items-center gap-2">
          <Wrench className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span className="font-mono text-xs text-text-primary truncate">
            {item.server}/{item.tool}
          </span>
          <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-tertiary">
            {formatItemStatus(item.status)}
          </span>
          {isRunning && item.startedAtMs != null && (
            <LiveElapsed startedAtMs={item.startedAtMs} className="text-warning" />
          )}
          {completedDurationMs !== null && (
            <span className="font-mono text-[10px] tabular-nums text-text-tertiary">
              {formatDuration(completedDurationMs)}
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            {timePointMs !== null && <TimePointBadge timestampMs={timePointMs} withSeconds />}
            <ChevronRight className={cn("h-3 w-3 text-text-tertiary transition-transform", expanded && "rotate-90")} />
          </div>
        </div>
        {progress.length > 0 && item.status === "inProgress" && (
          <p className="mt-1 truncate text-[11px] text-text-tertiary">
            {progress[progress.length - 1]}
          </p>
        )}
      </button>
      {expanded && (
        <div className="mt-1.5 ml-8 space-y-2 text-xs">
          <pre className="max-h-40 overflow-auto rounded border border-border-subtle bg-bg-base p-2 font-mono text-[11px] text-text-secondary">
            {JSON.stringify(item.arguments, null, 2)}
          </pre>
          {item.error && (
            <div className="rounded border border-danger/30 bg-danger/10 p-2 text-danger">
              {item.error.message}
            </div>
          )}
          {item.result && (
            <pre className="max-h-48 overflow-auto rounded border border-border-subtle bg-bg-base p-2 font-mono text-[11px] text-text-secondary">
              {JSON.stringify(item.result, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
});

export const WebSearchThreadItem = memo(function WebSearchThreadItem({
  item,
}: {
  item: Extract<ThreadItem, { type: "webSearch" }>;
}) {
  const durationMs = resolveItemDurationMs(item);
  const timePointMs = item.startedAtMs ?? item.completedAtMs ?? null;
  return (
    <div className="fade-in flex items-center gap-2 rounded-lg border border-border-subtle bg-bg-surface px-3 py-2 text-xs">
      <Globe className="h-3.5 w-3.5 shrink-0 text-info" />
      <span className="text-text-tertiary">网页搜索：</span>
      <span className="truncate font-mono text-text-primary">{item.query}</span>
      {durationMs !== null && durationMs > 0 && (
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-text-tertiary">
          {formatDuration(durationMs)}
        </span>
      )}
      {timePointMs !== null && (
        <TimePointBadge timestampMs={timePointMs} withSeconds className="ml-auto" />
      )}
    </div>
  );
});

export const CollabAgentItem = memo(function CollabAgentItem({
  item,
}: {
  item: Extract<ThreadItem, { type: "collabAgentToolCall" }>;
}) {
  const [expanded, setExpanded] = useState(false);
  const isRunning = item.status === "inProgress";
  const completedDurationMs = isRunning ? null : resolveItemDurationMs(item);
  const timePointMs = item.startedAtMs ?? item.completedAtMs ?? null;
  return (
    <div className="fade-in py-1.5">
      <button
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full rounded-lg border border-border-subtle bg-bg-surface px-3 py-2 text-left hover:border-border-default"
      >
        <div className="flex items-center gap-2 text-xs">
          <Users className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span className="font-mono text-text-primary">{item.tool}</span>
          <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-tertiary">
            {formatItemStatus(item.status)}
          </span>
          {item.model && (
            <span className="font-mono text-[10px] text-text-tertiary">{item.model}</span>
          )}
          {isRunning && item.startedAtMs != null && (
            <LiveElapsed startedAtMs={item.startedAtMs} className="text-warning" />
          )}
          {completedDurationMs !== null && completedDurationMs > 0 && (
            <span className="font-mono text-[10px] tabular-nums text-text-tertiary">
              {formatDuration(completedDurationMs)}
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            {timePointMs !== null && <TimePointBadge timestampMs={timePointMs} withSeconds />}
            <ChevronRight className={cn("h-3 w-3 text-text-tertiary transition-transform", expanded && "rotate-90")} />
          </div>
        </div>
      </button>
      {expanded && item.prompt && (
        <div className="mt-1.5 ml-8 rounded border border-border-subtle bg-bg-base p-2.5 text-xs text-text-secondary whitespace-pre-wrap">
          {item.prompt}
        </div>
      )}
    </div>
  );
});

export const ContextCompactionItem = memo(function ContextCompactionItem({
  timestampMs = null,
}: {
  timestampMs?: number | null;
} = {}) {
  return (
    <div className="fade-in my-2 flex items-center gap-2 text-xs text-text-tertiary">
      <div className="h-px flex-1 bg-border-subtle" />
      <Minimize2 className="h-3 w-3 text-accent" />
      <span>上下文已压缩</span>
      {timestampMs !== null && <TimePointBadge timestampMs={timestampMs} withSeconds />}
      <div className="h-px flex-1 bg-border-subtle" />
    </div>
  );
});

export const GenericThreadItem = memo(function GenericThreadItem({
  item,
}: {
  item: ThreadItem;
}) {
  const [expanded, setExpanded] = useState(false);
  const timePointMs = item.startedAtMs ?? item.completedAtMs ?? null;

  if (item.type === "dynamicToolCall") {
    const isRunning = item.status === "inProgress";
    const completedDurationMs = isRunning ? null : resolveItemDurationMs(item);
    return (
      <div className="fade-in py-1.5">
        <button
          onClick={() => setExpanded((prev) => !prev)}
          className="w-full rounded-lg border border-border-subtle bg-bg-surface px-3 py-2 text-left hover:border-border-default transition-colors"
        >
          <div className="flex items-center gap-2 text-xs">
            <Wrench className="h-3.5 w-3.5 shrink-0 text-accent" />
            <span className="truncate font-mono text-text-primary">
              {item.namespace ? `${item.namespace}/${item.tool}` : item.tool}
            </span>
            <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] text-text-tertiary">
              {formatItemStatus(item.status)}
            </span>
            {isRunning && item.startedAtMs != null && (
              <LiveElapsed startedAtMs={item.startedAtMs} className="text-warning" />
            )}
            {completedDurationMs !== null && (
              <span className="font-mono text-[10px] tabular-nums text-text-tertiary">
                {formatDuration(completedDurationMs)}
              </span>
            )}
            <div className="ml-auto flex items-center gap-2">
              {timePointMs !== null && <TimePointBadge timestampMs={timePointMs} withSeconds />}
              <ChevronRight className={cn("h-3 w-3 text-text-tertiary transition-transform", expanded && "rotate-90")} />
            </div>
          </div>
        </button>
        {expanded && (
          <pre className="ml-8 mt-1.5 max-h-48 overflow-auto rounded border border-border-subtle bg-bg-base p-2 font-mono text-[11px] text-text-secondary">
            {JSON.stringify(item.arguments, null, 2)}
          </pre>
        )}
      </div>
    );
  }

  if (item.type === "subAgentActivity") {
    return (
      <div className="fade-in flex items-center gap-2 rounded-md border border-border-subtle bg-bg-surface/60 px-3 py-1.5 text-xs text-text-secondary">
        <Sparkles className="h-3.5 w-3.5 text-accent" />
        <span>子代理</span>
        <span className="font-mono text-text-primary">{item.agentPath}</span>
        {item.model && <span className="text-[10px] text-text-tertiary">({item.model})</span>}
        {timePointMs !== null && (
          <TimePointBadge timestampMs={timePointMs} withSeconds className="ml-auto" />
        )}
      </div>
    );
  }

  if (item.type === "imageView") {
    return (
      <div className="fade-in flex items-center gap-2 rounded-md border border-border-subtle bg-bg-surface px-3 py-1.5 text-xs text-text-secondary">
        <ImageIcon className="h-3.5 w-3.5 text-info" />
        <span className="truncate font-mono">{item.path}</span>
        {timePointMs !== null && (
          <TimePointBadge timestampMs={timePointMs} withSeconds className="ml-auto" />
        )}
      </div>
    );
  }

  if (item.type === "enteredReviewMode" || item.type === "exitedReviewMode") {
    return (
      <div className="fade-in flex items-center gap-2 rounded-md border border-border-subtle bg-bg-surface px-3 py-1.5 text-xs text-text-secondary">
        <ShieldCheck className="h-3.5 w-3.5 text-info" />
        <span>
          {item.type === "enteredReviewMode" ? "已进入审查模式" : "已退出审查模式"}：
          {item.review}
        </span>
        {timePointMs !== null && (
          <TimePointBadge timestampMs={timePointMs} withSeconds className="ml-auto" />
        )}
      </div>
    );
  }

  return (
    <div className="fade-in py-1">
      <button
        onClick={() => setExpanded((prev) => !prev)}
        className="flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary"
      >
        <AlertCircle className="h-3 w-3" />
        <span className="font-mono">{item.type}</span>
        {timePointMs !== null && <TimePointBadge timestampMs={timePointMs} withSeconds />}
        <ChevronRight className={cn("h-3 w-3 transition-transform", expanded && "rotate-90")} />
      </button>
      {expanded && (
        <pre className="ml-5 mt-1 max-h-48 overflow-auto rounded border border-border-subtle bg-bg-base p-2 font-mono text-[11px] text-text-secondary">
          {JSON.stringify(item, null, 2)}
        </pre>
      )}
    </div>
  );
});

// ── Server Request / Approval & User Input cards ──────────────────────

export type PendingApproval = PendingServerRequest;

export function ServerRequestCard({
  request,
  onRespond,
}: {
  request: PendingServerRequest;
  onRespond: (req: PendingServerRequest, result: unknown) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const requestStartedAtMs = resolveServerRequestStartedAtMs(request);

  if (request.method === "mcpServer/elicitation/request") {
    return <McpElicitationCard request={request} onRespond={onRespond} />;
  }

  if (request.method === "item/tool/requestUserInput") {
    const params = request.params as ToolRequestUserInputParams;
    const questions = params?.questions ?? [];

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      const response: ToolRequestUserInputResponse = {
        answers: Object.fromEntries(
          questions.map((question) => [
            question.id,
            { answers: answers[question.id] ? [answers[question.id]] : [] },
          ]),
        ),
      };
      onRespond(request, response);
    };

    return (
      <form
        onSubmit={handleSubmit}
        className="fade-in my-2 rounded-lg border border-info/30 bg-info/5 p-3.5 space-y-3"
      >
        <div className="flex items-center gap-2">
          <HelpCircle className="h-4 w-4 text-info" />
          <span className="text-sm font-medium text-text-primary">需要您的输入</span>
          {requestStartedAtMs !== null && (
            <div className="ml-auto flex items-center gap-2">
              <LiveElapsed startedAtMs={requestStartedAtMs} prefix="已等待 " className="text-info" />
              <TimePointBadge timestampMs={requestStartedAtMs} withSeconds />
            </div>
          )}
        </div>
        {questions.map((question) => (
          <div key={question.id} className="space-y-1.5">
            <div className="text-xs font-medium text-text-primary">{question.header}</div>
            <p className="text-xs text-text-secondary">{question.question}</p>
            {question.options && question.options.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {question.options.map((opt) => {
                  const selected = answers[question.id] === opt.label;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() =>
                        setAnswers((prev) => ({ ...prev, [question.id]: opt.label }))
                      }
                      className={cn(
                        "rounded-md border px-2.5 py-1 text-left text-xs transition-colors",
                        selected
                          ? "border-accent bg-accent/20 text-accent"
                          : "border-border-default bg-bg-surface text-text-secondary hover:text-text-primary",
                      )}
                      title={opt.description}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}
            {(!question.options || question.options.length === 0 || question.isOther) && (
              <input
                type={question.isSecret ? "password" : "text"}
                value={answers[question.id] ?? ""}
                onChange={(e) =>
                  setAnswers((prev) => ({ ...prev, [question.id]: e.target.value }))
                }
                placeholder="请输入回复..."
                className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary focus:border-accent/50 focus:outline-none"
              />
            )}
          </div>
        ))}
        <div className="flex justify-end">
          <button
            type="submit"
            className="rounded-md bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30"
          >
            提交回复
          </button>
        </div>
      </form>
    );
  }

  if (request.method === "item/permissions/requestApproval") {
    const params = request.params as PermissionsRequestApprovalParams;
    return (
      <div className="fade-in my-2 rounded-lg border border-warning/30 bg-warning/5 p-3">
        <div className="mb-2 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-warning" />
          <span className="text-sm font-medium text-text-primary">权限审批</span>
          {requestStartedAtMs !== null && (
            <div className="ml-auto flex items-center gap-2">
              <LiveElapsed startedAtMs={requestStartedAtMs} prefix="已等待 " className="text-warning" />
              <TimePointBadge timestampMs={requestStartedAtMs} withSeconds />
            </div>
          )}
        </div>
        {params.reason && <p className="mb-2 text-xs text-text-secondary">{params.reason}</p>}
        <pre className="mb-3 max-h-36 overflow-auto rounded-md bg-bg-base p-2 font-mono text-xs text-text-secondary">
          {JSON.stringify(params.permissions, null, 2)}
        </pre>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() =>
              onRespond(request, { permissions: params.permissions, scope: "turn" })
            }
            className="rounded-md bg-success/20 px-3 py-1.5 text-xs font-medium text-success hover:bg-success/30"
          >
            本轮允许
          </button>
          <button
            onClick={() =>
              onRespond(request, { permissions: params.permissions, scope: "session" })
            }
            className="rounded-md bg-info/20 px-3 py-1.5 text-xs font-medium text-info hover:bg-info/30"
          >
            本次会话允许
          </button>
          <button
            onClick={() => onRespond(request, { permissions: {}, scope: "turn" })}
            className="rounded-md bg-danger/20 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/30"
          >
            拒绝
          </button>
        </div>
      </div>
    );
  }

  const isCommand =
    request.method === "item/commandExecution/requestApproval" ||
    request.method === "execCommandApproval";
  const isFileChange =
    request.method === "item/fileChange/requestApproval" ||
    request.method === "applyPatchApproval";

  if (isCommand) {
    const params = (request.params ?? {}) as Partial<CommandExecutionRequestApprovalParams> & {
      params?: { command?: string };
    };
    const command = params.command ?? params.params?.command ?? "";
    const sendDecision = (decision: CommandExecutionApprovalDecision) => {
      onRespond(request, { decision });
    };

    return (
      <div className="fade-in my-2 rounded-lg border border-warning/30 bg-warning/5 p-3">
        <div className="mb-1.5 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-warning" />
          <span className="text-sm font-medium text-text-primary">命令执行审批</span>
          {params.cwd && (
            <span className="ml-auto truncate font-mono text-[10px] text-text-tertiary">
              {params.cwd}
            </span>
          )}
          {requestStartedAtMs !== null && (
            <div className={cn("flex items-center gap-2", !params.cwd && "ml-auto")}>
              <LiveElapsed startedAtMs={requestStartedAtMs} prefix="已等待 " className="text-warning" />
              <TimePointBadge timestampMs={requestStartedAtMs} withSeconds />
            </div>
          )}
        </div>
        {params.reason && <p className="mb-2 text-xs text-text-secondary">{params.reason}</p>}
        {command && (
          <pre className="mb-3 max-h-40 overflow-auto rounded-md bg-bg-base p-2 font-mono text-xs text-text-secondary">
            {command}
          </pre>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => sendDecision("accept")}
            className="rounded-md bg-success/20 px-3 py-1.5 text-xs font-medium text-success hover:bg-success/30"
          >
            允许
          </button>
          <button
            onClick={() => sendDecision("acceptForSession")}
            className="rounded-md bg-info/20 px-3 py-1.5 text-xs font-medium text-info hover:bg-info/30"
          >
            本次会话允许
          </button>
          {params.proposedExecpolicyAmendment && (
            <button
              onClick={() =>
                sendDecision({
                  acceptWithExecpolicyAmendment: {
                    execpolicy_amendment: params.proposedExecpolicyAmendment!,
                  },
                })
              }
              className="rounded-md bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30"
            >
              始终允许此规则
            </button>
          )}
          <button
            onClick={() => sendDecision("decline")}
            className="rounded-md bg-danger/20 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/30"
          >
            拒绝
          </button>
          <button
            onClick={() => sendDecision("cancel")}
            className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
          >
            取消
          </button>
        </div>
      </div>
    );
  }

  if (isFileChange) {
    const params = (request.params ?? {}) as Partial<FileChangeRequestApprovalParams> & {
      changes?: Array<{ path: string }>;
    };
    const sendDecision = (decision: FileChangeApprovalDecision) => {
      onRespond(request, { decision });
    };
    const detail = params.changes?.map((entry) => entry.path).join("\n") ?? params.grantRoot ?? "";

    return (
      <div className="fade-in my-2 rounded-lg border border-warning/30 bg-warning/5 p-3">
        <div className="mb-1.5 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-warning" />
          <span className="text-sm font-medium text-text-primary">文件修改审批</span>
          {requestStartedAtMs !== null && (
            <div className="ml-auto flex items-center gap-2">
              <LiveElapsed startedAtMs={requestStartedAtMs} prefix="已等待 " className="text-warning" />
              <TimePointBadge timestampMs={requestStartedAtMs} withSeconds />
            </div>
          )}
        </div>
        {params.reason && <p className="mb-2 text-xs text-text-secondary">{params.reason}</p>}
        {detail && (
          <pre className="mb-3 max-h-40 overflow-auto rounded-md bg-bg-base p-2 font-mono text-xs text-text-secondary">
            {detail}
          </pre>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => sendDecision("accept")}
            className="rounded-md bg-success/20 px-3 py-1.5 text-xs font-medium text-success hover:bg-success/30"
          >
            允许
          </button>
          <button
            onClick={() => sendDecision("acceptForSession")}
            className="rounded-md bg-info/20 px-3 py-1.5 text-xs font-medium text-info hover:bg-info/30"
          >
            本次会话允许
          </button>
          <button
            onClick={() => sendDecision("decline")}
            className="rounded-md bg-danger/20 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/30"
          >
            拒绝
          </button>
          <button
            onClick={() => sendDecision("cancel")}
            className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
          >
            取消
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fade-in my-2 rounded-lg border border-warning/30 bg-warning/5 p-3">
      <div className="mb-2 flex items-center gap-2">
        <AlertCircle className="h-4 w-4 text-warning" />
        <span className="text-sm font-medium text-text-primary">需要审批</span>
        <span className="font-mono text-[10px] text-text-tertiary">{request.method}</span>
        {requestStartedAtMs !== null && (
          <div className="ml-auto flex items-center gap-2">
            <LiveElapsed startedAtMs={requestStartedAtMs} prefix="已等待 " className="text-warning" />
            <TimePointBadge timestampMs={requestStartedAtMs} withSeconds />
          </div>
        )}
      </div>
      <pre className="mb-3 max-h-36 overflow-auto rounded-md bg-bg-base p-2 font-mono text-xs text-text-secondary">
        {JSON.stringify(request.params ?? {}, null, 2)}
      </pre>
      <div className="flex gap-2">
        <button
          onClick={() => onRespond(request, { decision: "accept" })}
          className="rounded-md bg-success/20 px-3 py-1.5 text-xs font-medium text-success hover:bg-success/30"
        >
          允许
        </button>
        <button
          onClick={() => onRespond(request, { decision: "decline" })}
          className="rounded-md bg-danger/20 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/30"
        >
          拒绝
        </button>
      </div>
    </div>
  );
}

export function ApprovalCard({
  approval,
  onResolve,
}: {
  approval: PendingApproval;
  onResolve: (a: PendingApproval, approved: boolean) => void;
}) {
  return (
    <ServerRequestCard
      request={approval}
      onRespond={(req, result) => {
        const decision = (result as { decision?: unknown })?.decision;
        const accepted =
          decision === "accept" ||
          decision === "acceptForSession" ||
          (typeof decision === "object" && decision !== null);
        onResolve(req, accepted);
      }}
    />
  );
}
