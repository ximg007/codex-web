import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  copySanitizedText,
  createUtf8ExportBlob,
  decodeTextInput,
  detectAndDecodeBytesToUtf8,
  detectAndDecodeBytesToUtf8Async,
  detectBytesEncoding,
  encodeToUtf8Bytes,
  extractSanitizedDataTransferText,
  preloadCharsetDetector,
  readSanitizedClipboard,
  repairLatin1Utf8Mojibake,
  sanitizeExportText,
  sanitizeSafeFilename,
  stripAnsiAndControlChars,
  toUtf8String,
} from "./text-encoding";

const writeTextMock = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  writeTextMock.mockClear();
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: writeTextMock },
    configurable: true,
  });
});

describe("text-encoding UTF-8 sanitization & encoding", () => {
  it("strips ANSI escape sequences and control characters while preserving tabs and newlines", () => {
    const dirty = "\u001b[32mPASS\u001b[0m\t核心测试\r\n\u0000\u0007第2行";
    expect(stripAnsiAndControlChars(dirty)).toBe("PASS\t核心测试\n第2行");
  });

  it("repairs UTF-8 bytes mis-decoded as Latin-1 without corrupting valid text", () => {
    // Construct real Latin-1 mojibake of "中文报告"
    const utf8Bytes = new TextEncoder().encode("中文报告");
    const mojibake = Array.from(utf8Bytes, (b) => String.fromCharCode(b)).join("");
    expect(mojibake).not.toBe("中文报告");
    expect(repairLatin1Utf8Mojibake(`标题: ${mojibake} (OK)`)).toBe("标题: 中文报告 (OK)");
    expect(repairLatin1Utf8Mojibake("正常中文与 English 文本")).toBe("正常中文与 English 文本");
  });

  it("strips lone UTF-16 surrogates, replacement chars, zero-width chars, and mem citations", () => {
    const dirty =
      "正常内容\uFFFD\u200B\uFEFF\uD800完成<oai-mem-citation><rollout_ids>123</rollout_ids></oai-mem-citation>";
    expect(sanitizeExportText(dirty)).toBe("正常内容完成");
    expect(toUtf8String(dirty)).toBe("正常内容完成");
  });

  it("encodes UTF-8 bytes with optional BOM and builds charset=utf-8 Blob", async () => {
    const bytesWithBom = encodeToUtf8Bytes("导出中文\uFFFD内容", { bom: true });
    expect(Array.from(bytesWithBom.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder("utf-8").decode(bytesWithBom)).toBe("导出中文内容");

    const bytesNoBom = encodeToUtf8Bytes("导出中文内容", { bom: false });
    expect(bytesNoBom[0]).not.toBe(0xef);
    expect(new TextDecoder("utf-8").decode(bytesNoBom)).toBe("导出中文内容");

    const blob = createUtf8ExportBlob("表格,值\n中文,1", "text/markdown", { bom: true });
    expect(blob.type).toBe("text/markdown;charset=utf-8");
    const buf = new Uint8Array(await blob.arrayBuffer());
    expect(Array.from(buf.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder("utf-8").decode(buf)).toBe("表格,值\n中文,1");
  });

  it("preserves Chinese characters in safe filenames while removing illegal path chars", () => {
    expect(sanitizeSafeFilename("这两天改造/升级:总结?.md")).toBe("这两天改造-升级-总结-.md".replace(/-\./, "."));
    expect(sanitizeSafeFilename("这两天改造与升级总结")).toBe("这两天改造与升级总结");
    expect(sanitizeSafeFilename("///:::***", "fallback")).toBe("fallback");
  });

  it("copies sanitized UTF-8 text to clipboard", async () => {
    const ok = await copySanitizedText("\u001b[31m错误\u001b[0m\uFFFD信息");
    expect(ok).toBe(true);
    expect(writeTextMock).toHaveBeenCalledWith("错误信息");
  });

  it("repairs GB18030/GBK bytes mis-decoded as Latin-1 (e.g. ºËÐÄ½áÂÛ -> 核心结论)", () => {
    const gbkBytes = Uint8Array.from([0xba, 0xcb, 0xd0, 0xc4, 0xbd, 0xe1, 0xc2, 0xdb]);
    const latin1Garbled = Array.from(gbkBytes, (b) => String.fromCharCode(b)).join("");
    expect(latin1Garbled).not.toBe("核心结论");
    expect(toUtf8String(`**${latin1Garbled}**`)).toBe("**核心结论**");
  });

  it("auto-detects and decodes GB18030, UTF-16LE/BE, and UTF-8 BOM raw byte streams", () => {
    // GB18030 bytes for "核心结论：我们已完成转码"
    const gbkBytes = Uint8Array.from([
      0xba, 0xcb, 0xd0, 0xc4, 0xbd, 0xe1, 0xc2, 0xdb, 0xa3, 0xba, 0xce, 0xd2,
      0xc3, 0xc7, 0xd2, 0xd1, 0xcd, 0xea, 0xb3, 0xc9, 0xd7, 0xaa, 0xc2, 0xeb,
    ]);
    expect(detectBytesEncoding(gbkBytes).encoding).toBe("gb18030");
    const gbkRes = detectAndDecodeBytesToUtf8(gbkBytes);
    expect(gbkRes.encoding).toBe("gb18030");
    expect(gbkRes.text).toBe("核心结论：我们已完成转码");
    expect(decodeTextInput(gbkBytes)).toBe("核心结论：我们已完成转码");

    // UTF-16LE with BOM for "中文" (0x4E2D, 0x6587)
    const utf16le = Uint8Array.from([0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65]);
    expect(detectAndDecodeBytesToUtf8(utf16le)).toEqual({ text: "中文", encoding: "utf-16le" });

    // UTF-16BE with BOM for "中文"
    const utf16be = Uint8Array.from([0xfe, 0xff, 0x4e, 0x2d, 0x65, 0x87]);
    expect(detectAndDecodeBytesToUtf8(utf16be)).toEqual({ text: "中文", encoding: "utf-16be" });

    // UTF-8 with BOM
    const utf8Bom = encodeToUtf8Bytes("统一编码", { bom: true });
    expect(detectAndDecodeBytesToUtf8(utf8Bom)).toEqual({ text: "统一编码", encoding: "utf-8-bom" });
  });

  it("lazily loads jschardet on demand without breaking async byte decoding", async () => {
    const gbkBytes = Uint8Array.from([0xba, 0xcb, 0xd0, 0xc4, 0xbd, 0xe1, 0xc2, 0xdb]);
    const res = await detectAndDecodeBytesToUtf8Async(gbkBytes);
    expect(res).toEqual({ text: "核心结论", encoding: "gb18030" });

    const detector = await preloadCharsetDetector();
    expect(detector).not.toBeNull();
    expect(typeof detector?.detect).toBe("function");
  });

  it("does not accept a successful GB18030 decode of Big5 bytes", () => {
    const big5Bytes = Uint8Array.from([
      0xb4, 0xfa, 0xb8, 0xd5, 0xbd, 0x73, 0xbd, 0x58, 0xac, 0x4f, 0xa7, 0x5f, 0xa5, 0xbf, 0xbd,
      0x54, 0xc3, 0xd1, 0xa7, 0x4f, 0xc1, 0x63, 0xc5, 0xe9, 0xa4, 0xa4, 0xa4, 0xe5, 0xa4, 0xba,
      0xae, 0x65, 0xa1, 0x41, 0xb3, 0x6f, 0xac, 0x71, 0xa4, 0xe5, 0xa6, 0x72, 0xc0, 0xb3, 0xb8,
      0xd3, 0xa8, 0xcf, 0xa5, 0xce, 0x20, 0x42, 0x69, 0x67, 0x35, 0xa1, 0x43,
    ]);
    expect(detectAndDecodeBytesToUtf8(big5Bytes)).toEqual({
      text: "測試編碼是否正確識別繁體中文內容，這段文字應該使用 Big5。",
      encoding: "big5",
    });
  });

  it("reads binary GB18030 clipboard blobs and sanitizes DataTransfer paste streams", async () => {
    const gbkBytes = Uint8Array.from([0xba, 0xcb, 0xd0, 0xc4, 0xbd, 0xe1, 0xc2, 0xdb]);
    const readMock = vi.fn().mockResolvedValue([
      {
        types: ["text/plain"],
        getType: vi.fn().mockResolvedValue(new Blob([gbkBytes], { type: "text/plain" })),
      },
    ]);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock, read: readMock },
      configurable: true,
    });

    const clipRes = await readSanitizedClipboard();
    expect(clipRes.encoding).toBe("gb18030");
    expect(clipRes.text).toBe("核心结论");

    // DataTransfer HTML-only fallback & mojibake repair
    const htmlOnlyDt = {
      getData: (type: string) =>
        type === "text/html" ? "<p>第一行<br/>第二行 &amp; 完成</p>" : "",
    };
    expect(extractSanitizedDataTransferText(htmlOnlyDt)).toEqual({
      raw: "<p>第一行<br/>第二行 &amp; 完成</p>",
      clean: "第一行\n第二行 & 完成",
      changed: true,
    });
  });

  it("writes multi-format UTF-8 ClipboardItem (text/plain + text/html) when includeHtml is true", async () => {
    const writeMock = vi.fn().mockResolvedValue(undefined);
    const createdItems: Array<Record<string, Blob>> = [];
    class MockClipboardItem {
      constructor(public data: Record<string, Blob>) {
        createdItems.push(data);
      }
    }
    vi.stubGlobal("ClipboardItem", MockClipboardItem);
    Object.defineProperty(navigator, "clipboard", {
      value: { write: writeMock, writeText: writeTextMock },
      configurable: true,
    });

    try {
      const ok = await copySanitizedText("**核心结论**\n多平台一致", { includeHtml: true });
      expect(ok).toBe(true);
      expect(writeMock).toHaveBeenCalledTimes(1);
      expect(createdItems).toHaveLength(1);
      expect(createdItems[0]["text/plain"].type).toBe("text/plain;charset=utf-8");
      expect(createdItems[0]["text/html"].type).toBe("text/html;charset=utf-8");
      const plainText = new TextDecoder("utf-8").decode(
        await createdItems[0]["text/plain"].arrayBuffer(),
      );
      const htmlText = new TextDecoder("utf-8").decode(
        await createdItems[0]["text/html"].arrayBuffer(),
      );
      expect(plainText).toBe("**核心结论**\n多平台一致");
      expect(htmlText).toContain('<meta charset="utf-8">');
      expect(htmlText).toContain("多平台一致");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
