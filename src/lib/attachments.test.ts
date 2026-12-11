import { describe, it, expect } from "vitest";
import {
  MAX_ATTACHMENT_BYTES,
  arrayBufferToBase64,
  buildUploadPaths,
  formatFileSize,
  formatQuoteMarkdown,
  isImageFile,
  sanitizeFilename,
  validateAttachmentFile,
} from "./attachments";

describe("attachments helpers", () => {
  it("sanitizes path traversal and preserves Chinese/alphanumeric names", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("C:\\Users\\demo\\Q3 财报 (最终版).pdf")).toBe("Q3_财报_最终版_.pdf");
    expect(sanitizeFilename("my report..v2.csv")).toBe("my_report.v2.csv");
    expect(sanitizeFilename("   ")).toBe("attachment");
  });

  it("builds deterministic upload paths under codexHome or /tmp fallback", () => {
    const withHome = buildUploadPaths("/Users/test/.local/share/codex/", "thread/abc 123", "notes.md", 1700000000);
    expect(withHome.dirPath).toBe("/Users/test/.local/share/codex/uploads/thread_abc_123");
    expect(withHome.filePath).toBe("/Users/test/.local/share/codex/uploads/thread_abc_123/1700000000-notes.md");

    const fallback = buildUploadPaths(null, null, "data.json", 42);
    expect(fallback.dirPath).toBe("/tmp/codex-web/uploads/draft");
    expect(fallback.filePath).toBe("/tmp/codex-web/uploads/draft/42-data.json");
  });

  it("encodes binary ArrayBuffer to base64 accurately", () => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode("Hello Codex 附件!");
    const b64 = arrayBufferToBase64(bytes.buffer);
    expect(Buffer.from(b64, "base64").toString("utf8")).toBe("Hello Codex 附件!");
  });

  it("detects images by MIME type or extension", () => {
    expect(isImageFile(new File(["x"], "shot.png", { type: "image/png" }))).toBe(true);
    expect(isImageFile(new File(["x"], "diagram.webp", { type: "" }))).toBe(true);
    expect(isImageFile(new File(["x"], "report.pdf", { type: "application/pdf" }))).toBe(false);
  });

  it("validates maximum attachment size", () => {
    const okFile = new File(["hello"], "small.txt", { type: "text/plain" });
    expect(validateAttachmentFile(okFile)).toBeNull();

    const hugeFile = { name: "huge.bin", size: MAX_ATTACHMENT_BYTES + 1 } as File;
    expect(validateAttachmentFile(hugeFile)).toContain("exceeds");
  });

  it("formats file sizes and markdown quotes", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2.0 KB");
    expect(formatFileSize(2 * 1024 * 1024)).toBe("2.0 MB");
    expect(formatQuoteMarkdown("line 1\nline 2")).toBe("> line 1\n> line 2\n\n");
    expect(formatQuoteMarkdown("   ")).toBe("");
  });
});
