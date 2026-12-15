import type { UserInput } from "./types";
import { toUtf8String } from "./text-encoding";

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const PROGRESS_THRESHOLD_BYTES = 2 * 1024 * 1024;

export type UploadPhase = "reading" | "sending" | "writing";

export interface UploadProgress {
  phase: UploadPhase;
  /** 0..1；null 表示无法测量（服务端写盘阶段） */
  ratio: number | null;
}

export interface StagedAttachment {
  id: string;
  kind: "image" | "file" | "skill" | "mention";
  label: string;
  input: UserInput;
  previewUrl?: string;
  sizeBytes?: number;
  stagedPath?: string;
  uploading?: boolean;
  progress?: UploadProgress;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop()?.trim() || "attachment";
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\.\.+/g, ".")
    .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (cleaned || "attachment").slice(0, 120);
}

export function sanitizePathSegment(segment: string): string {
  const cleaned = segment.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return (cleaned || "session").slice(0, 64);
}

export function buildUploadPaths(
  codexHome: string | null | undefined,
  threadId: string | null | undefined,
  filename: string,
  nowMs = Date.now(),
): { dirPath: string; filePath: string; safeName: string } {
  const root = (codexHome?.trim() || "/tmp/codex-web").replace(/\/+$/, "");
  const threadSegment = sanitizePathSegment(threadId || "draft");
  const safeName = sanitizeFilename(filename);
  const dirPath = `${root}/uploads/${threadSegment}`;
  const filePath = `${dirPath}/${nowMs}-${safeName}`;
  return { dirPath, filePath, safeName };
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

export function formatUploadProgress(progress: UploadProgress): string {
  if (progress.phase === "writing" || progress.ratio === null) return "写入中…";
  const percent = Math.round(Math.max(0, Math.min(1, progress.ratio)) * 100);
  return `${progress.phase === "reading" ? "读取" : "上传"} ${percent}%`;
}

function watchReadProgress(reader: FileReader, onProgress?: (ratio: number) => void) {
  if (!onProgress) return;
  reader.onprogress = (e) => {
    if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
  };
}

export function readFileAsDataUrl(file: File, onProgress?: (ratio: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    watchReadProgress(reader, onProgress);
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error(`无法以 Data URL 方式读取文件“${file.name}”`));
    };
    reader.onerror = () => reject(new Error(`无法读取文件“${file.name}”`));
    reader.readAsDataURL(file);
  });
}

export function readFileAsBase64(file: File, onProgress?: (ratio: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    watchReadProgress(reader, onProgress);
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        onProgress?.(1);
        resolve(arrayBufferToBase64(reader.result));
      } else {
        reject(new Error(`无法以二进制方式读取文件“${file.name}”`));
      }
    };
    reader.onerror = () => reject(new Error(`无法读取文件“${file.name}”`));
    reader.readAsArrayBuffer(file);
  });
}

export function isImageFile(file: File): boolean {
  if (file.type && file.type.startsWith("image/")) return true;
  return /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(file.name);
}

export function validateAttachmentFile(file: File): string | null {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return `“${file.name}” (${formatFileSize(file.size)}) 超过 ${formatFileSize(MAX_ATTACHMENT_BYTES)} 大小限制。`;
  }
  return null;
}

export function formatQuoteMarkdown(rawText: string): string {
  const trimmed = toUtf8String(rawText).trim();
  if (!trimmed) return "";
  return (
    trimmed
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n") + "\n\n"
  );
}
