import type { UserInput } from "./types";

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export interface StagedAttachment {
  id: string;
  kind: "image" | "file" | "skill" | "mention";
  label: string;
  input: UserInput;
  previewUrl?: string;
  sizeBytes?: number;
  stagedPath?: string;
  uploading?: boolean;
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

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error(`Failed to read "${file.name}" as data URL`));
    };
    reader.onerror = () => reject(new Error(`Failed to read "${file.name}"`));
    reader.readAsDataURL(file);
  });
}

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(arrayBufferToBase64(reader.result));
      } else {
        reject(new Error(`Failed to read "${file.name}" as binary`));
      }
    };
    reader.onerror = () => reject(new Error(`Failed to read "${file.name}"`));
    reader.readAsArrayBuffer(file);
  });
}

export function isImageFile(file: File): boolean {
  if (file.type && file.type.startsWith("image/")) return true;
  return /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(file.name);
}

export function validateAttachmentFile(file: File): string | null {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return `"${file.name}" (${formatFileSize(file.size)}) exceeds the ${formatFileSize(MAX_ATTACHMENT_BYTES)} limit.`;
  }
  return null;
}

export function formatQuoteMarkdown(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return "";
  return (
    trimmed
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n") + "\n\n"
  );
}
