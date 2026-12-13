type JschardetDetector = {
  detect: (input: string) => { encoding?: string | null; confidence?: number } | null | undefined;
};

let jschardetModule: JschardetDetector | null = null;
let jschardetLoadPromise: Promise<JschardetDetector | null> | null = null;

export function preloadCharsetDetector(): Promise<JschardetDetector | null> {
  if (jschardetModule) return Promise.resolve(jschardetModule);
  if (!jschardetLoadPromise) {
    jschardetLoadPromise = import("jschardet")
      .then((mod) => {
        const resolved =
          (mod as unknown as { default?: JschardetDetector }).default ??
          (mod as unknown as JschardetDetector);
        jschardetModule = typeof resolved?.detect === "function" ? resolved : null;
        return jschardetModule;
      })
      .catch(() => null);
  }
  return jschardetLoadPromise;
}

function detectWithLoadedJschardet(sample: string) {
  if (!jschardetModule) return null;
  try {
    return jschardetModule.detect(sample) ?? null;
  } catch {
    return null;
  }
}

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER_STRICT = new TextDecoder("utf-8", { fatal: true });
const UTF8_DECODER_LOOSE = new TextDecoder("utf-8");
const UTF8_BOM_BYTES = new Uint8Array([0xef, 0xbb, 0xbf]);

function tryCreateDecoder(label: string, fatal = true): TextDecoder | null {
  try {
    return new TextDecoder(label, { fatal });
  } catch {
    return null;
  }
}

const GB18030_DECODER_STRICT = tryCreateDecoder("gb18030", true);
const BIG5_DECODER_STRICT = tryCreateDecoder("big5", true);
const UTF16LE_DECODER_STRICT = tryCreateDecoder("utf-16le", true);
const UTF16BE_DECODER_STRICT = tryCreateDecoder("utf-16be", true);
const WIN1252_DECODER = tryCreateDecoder("windows-1252", false);

const HAN_IDEOGRAPH_RE = /[\u4e00-\u9fff]/g;

function strictDecodeLabel(label: string, bytes: Uint8Array): string | null {
  const decoder =
    label === "gb18030"
      ? GB18030_DECODER_STRICT
      : label === "big5"
        ? BIG5_DECODER_STRICT
        : tryCreateDecoder(label, true);
  if (!decoder) return null;
  try {
    const text = decoder.decode(bytes);
    if (!text || text.includes("\uFFFD")) return null;
    return text;
  } catch {
    return null;
  }
}

function countHan(text: string): number {
  return text.match(HAN_IDEOGRAPH_RE)?.length ?? 0;
}

/**
 * GB18030 is a superset and will happily decode many Big5/EUC sequences into the wrong
 * characters. A successful decode is not identification: compare candidates and only let
 * a statistical detector win when it is at least as Han-dense as the alternatives.
 */
function chooseLegacyCjkDecoding(bytes: Uint8Array): {
  encoding: string;
  text: string;
  confidence: number;
} | null {
  const decoded = new Map<string, string>();
  for (const label of ["gb18030", "big5"]) {
    const text = strictDecodeLabel(label, bytes);
    if (text !== null) decoded.set(label, text);
  }

  const detected = detectWithLoadedJschardet(bytesToBinarySample(bytes));
  const mapped = mapDetectedCharsetToDecoderLabel(detected?.encoding);
  const confidence = typeof detected?.confidence === "number" ? detected.confidence : 0;
  if (mapped && mapped !== "utf-8" && mapped !== "windows-1252") {
    const text = decoded.get(mapped) ?? strictDecodeLabel(mapped, bytes);
    if (text !== null) {
      decoded.set(mapped, text);
      let bestOther = 0;
      for (const [label, candidate] of decoded) {
        if (label === mapped) continue;
        bestOther = Math.max(bestOther, countHan(candidate));
      }
      if (confidence >= 0.2 && (countHan(text) >= bestOther || confidence >= 0.8)) {
        return { encoding: mapped, text, confidence };
      }
    }
  }

  let best: { encoding: string; text: string; han: number } | null = null;
  for (const [encoding, text] of decoded) {
    const han = countHan(text);
    if (!best || han > best.han || (han === best.han && encoding === "gb18030")) {
      best = { encoding, text, han };
    }
  }
  if (!best) return null;
  return {
    encoding: best.encoding,
    text: best.text,
    confidence: best.han > 0 ? 0.6 : 0.3,
  };
}

function mapDetectedCharsetToDecoderLabel(rawCharset: string | null | undefined): string | null {
  if (!rawCharset) return null;
  const charset = rawCharset.trim().toLowerCase();
  if (charset === "utf-8" || charset === "utf8" || charset === "ascii") return "utf-8";
  if (charset === "gb2312" || charset === "gbk" || charset === "gb18030" || charset === "hz-gb-2312") {
    return "gb18030";
  }
  if (charset === "big5" || charset === "big5-hkscs") return "big5";
  if (charset === "shift_jis" || charset === "shift-jis" || charset === "sjis" || charset === "windows-31j") {
    return "shift_jis";
  }
  if (charset === "euc-jp") return "euc-jp";
  if (charset === "euc-kr" || charset === "ks_c_5601-1987") return "euc-kr";
  if (charset === "utf-16le") return "utf-16le";
  if (charset === "utf-16be") return "utf-16be";
  if (charset === "iso-8859-1" || charset === "windows-1252" || charset === "latin1") {
    return "windows-1252";
  }
  return null;
}

function bytesToBinarySample(bytes: Uint8Array, maxBytes = 8192): string {
  const len = Math.min(bytes.byteLength, maxBytes);
  let binary = "";
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return binary;
}

export function detectBytesEncoding(bytes: Uint8Array): {
  encoding: string;
  confidence: number;
} {
  if (bytes.byteLength === 0) return { encoding: "utf-8", confidence: 1 };
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: "utf-8-bom", confidence: 1 };
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { encoding: "utf-16le", confidence: 1 };
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { encoding: "utf-16be", confidence: 1 };
  }
  const utf16Guess = looksLikeUtf16(bytes);
  if (utf16Guess) {
    return { encoding: utf16Guess, confidence: 0.9 };
  }
  try {
    UTF8_DECODER_STRICT.decode(bytes);
    return { encoding: "utf-8", confidence: 0.99 };
  } catch {
    // Not valid UTF-8; try loaded statistical detector or deterministic native decoders
  }
  const chosen = chooseLegacyCjkDecoding(bytes);
  if (chosen) {
    return { encoding: chosen.encoding, confidence: chosen.confidence };
  }
  void preloadCharsetDetector();
  return { encoding: "gb18030", confidence: 0 };
}

// ANSI CSI, OSC, DCS/APC/PM, and 2-byte escape sequences (common in terminal/command output)
const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

// Non-printable control characters excluding \t (0x09) and \n (0x0A)
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

// Zero-width / BOM / Unicode replacement artifacts that cause paste/render garbage
const INVISIBLE_GARBAGE_RE = /[\uFEFF\u200B-\u200D\u2060\uFFFD]/g;

// Internal Codex memory citation blocks that should never leak into user copy/export
const MEM_CITATION_BLOCK_RE = /<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/g;

// Detect contiguous non-ASCII Latin-1 byte-like runs (UTF-8 or GBK/GB18030 mis-decoded as ISO-8859-1)
const LATIN1_MOJIBAKE_RUN_RE = /[\u0080-\u00ff]{2,}/g;
const CJK_IDEOGRAPH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

/**
 * Strips terminal ANSI escape codes and unsafe control characters while normalizing line endings.
 */
export function stripAnsiAndControlChars(input: string): string {
  return input
    .replace(/\r\n?/g, "\n")
    .replace(ANSI_ESCAPE_RE, "")
    .replace(CONTROL_CHARS_RE, "");
}

/**
 * Strips unpaired UTF-16 surrogates so UTF-8 encoding never produces U+FFFD replacement chars.
 */
export function stripLoneSurrogates(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input[i] + input[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += input[i];
  }
  return out;
}

/**
 * Safely repairs byte sequences mis-decoded as Latin-1:
 * 1) UTF-8-as-Latin-1 (e.g. "ä¸­æ–‡" -> "中文")
 * 2) GBK/GB18030-as-Latin-1 (e.g. "ºËÐÄ½áÂÛ" -> "核心结论")
 * Only replaces a segment when strict decoding succeeds with fewer code points and no U+FFFD.
 */
export function repairLatin1Utf8Mojibake(input: string): string {
  if (!LATIN1_MOJIBAKE_RUN_RE.test(input)) return input;
  LATIN1_MOJIBAKE_RUN_RE.lastIndex = 0;

  return input.replace(LATIN1_MOJIBAKE_RUN_RE, (segment) => {
    const bytes = new Uint8Array(segment.length);
    for (let i = 0; i < segment.length; i++) {
      const code = segment.charCodeAt(i);
      if (code > 0xff) return segment;
      bytes[i] = code;
    }
    try {
      const decoded = UTF8_DECODER_STRICT.decode(bytes);
      if (decoded && !decoded.includes("\uFFFD") && decoded.length < segment.length) {
        return decoded;
      }
    } catch {
      // Fall through to GB18030 check
    }
    if (GB18030_DECODER_STRICT && bytes.length % 2 === 0) {
      try {
        const gbkDecoded = GB18030_DECODER_STRICT.decode(bytes);
        if (
          gbkDecoded &&
          !gbkDecoded.includes("\uFFFD") &&
          gbkDecoded.length < segment.length &&
          CJK_IDEOGRAPH_RE.test(gbkDecoded)
        ) {
          return gbkDecoded;
        }
      } catch {
        // Keep original segment
      }
    }
    if (BIG5_DECODER_STRICT && bytes.length % 2 === 0) {
      try {
        const big5Decoded = BIG5_DECODER_STRICT.decode(bytes);
        if (
          big5Decoded &&
          !big5Decoded.includes("\uFFFD") &&
          big5Decoded.length < segment.length &&
          CJK_IDEOGRAPH_RE.test(big5Decoded)
        ) {
          return big5Decoded;
        }
      } catch {
        // continue
      }
    }
    const detected = detectWithLoadedJschardet(segment);
    if (detected) {
      try {
        const label = mapDetectedCharsetToDecoderLabel(detected?.encoding);
        if (label && label !== "utf-8" && label !== "windows-1252") {
          const dec = tryCreateDecoder(label, true);
          const candidate = dec?.decode(bytes);
          if (
            candidate &&
            !candidate.includes("\uFFFD") &&
            candidate.length < segment.length &&
            CJK_IDEOGRAPH_RE.test(candidate)
          ) {
            return candidate;
          }
        }
      } catch {
        // Keep original segment
      }
    } else {
      void preloadCharsetDetector();
    }
    return segment;
  });
}

/**
 * Cleans copy/export text of ANSI escapes, control chars, lone surrogates, replacement chars,
 * zero-width artifacts, and Latin-1 mojibake, then normalizes to Unicode NFC.
 */
export function sanitizeExportText(input: string): string {
  if (!input) return "";
  // Strip ANSI escapes first, then repair Latin-1 mojibake BEFORE stripping C1 (0x80-0x9F)
  // because UTF-8 continuation bytes frequently fall in 0x80-0x9F.
  const noAnsi = input
    .replace(MEM_CITATION_BLOCK_RE, "")
    .replace(/\r\n?/g, "\n")
    .replace(ANSI_ESCAPE_RE, "");
  const repaired = repairLatin1Utf8Mojibake(noAnsi).replace(CONTROL_CHARS_RE, "");
  const validUtf16 = stripLoneSurrogates(repaired).replace(INVISIBLE_GARBAGE_RE, "");
  return validUtf16.normalize("NFC");
}

/**
 * Forces text through a canonical UTF-8 encode -> decode round-trip after sanitization,
 * guaranteeing clean UTF-8 characters for clipboard copy, quote insertion, and export.
 */
export function toUtf8String(input: string): string {
  const sanitized = sanitizeExportText(input);
  if (!sanitized) return "";
  return UTF8_DECODER_LOOSE.decode(UTF8_ENCODER.encode(sanitized));
}

function looksLikeUtf16(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  if (bytes.byteLength < 4 || bytes.byteLength % 2 !== 0) return null;
  const sampleLen = Math.min(bytes.byteLength, 200);
  let evenZeros = 0;
  let oddZeros = 0;
  for (let i = 0; i < sampleLen; i += 2) {
    if (bytes[i] === 0) evenZeros += 1;
    if (bytes[i + 1] === 0) oddZeros += 1;
  }
  const pairs = sampleLen / 2;
  if (oddZeros / pairs >= 0.35 && evenZeros / pairs < 0.1) return "utf-16le";
  if (evenZeros / pairs >= 0.35 && oddZeros / pairs < 0.1) return "utf-16be";
  return null;
}

/**
 * Automatically detects raw byte encoding (UTF-8 BOM, UTF-16LE/BE, UTF-8, GB18030/GBK, Big5,
 * Windows-1252) and transcodes to canonical sanitized UTF-8 text.
 */
export function detectAndDecodeBytesToUtf8(input: Uint8Array | ArrayBuffer): {
  text: string;
  encoding: string;
} {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength === 0) return { text: "", encoding: "utf-8" };

  // 1. BOM signatures
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    return {
      text: toUtf8String(UTF8_DECODER_LOOSE.decode(bytes.subarray(3))),
      encoding: "utf-8-bom",
    };
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe && UTF16LE_DECODER_STRICT) {
    return {
      text: toUtf8String(UTF16LE_DECODER_STRICT.decode(bytes.subarray(2))),
      encoding: "utf-16le",
    };
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff && UTF16BE_DECODER_STRICT) {
    return {
      text: toUtf8String(UTF16BE_DECODER_STRICT.decode(bytes.subarray(2))),
      encoding: "utf-16be",
    };
  }

  // 2. BOM-less UTF-16 heuristic
  const utf16Guess = looksLikeUtf16(bytes);
  if (utf16Guess === "utf-16le" && UTF16LE_DECODER_STRICT) {
    try {
      return { text: toUtf8String(UTF16LE_DECODER_STRICT.decode(bytes)), encoding: "utf-16le" };
    } catch {
      // continue
    }
  } else if (utf16Guess === "utf-16be" && UTF16BE_DECODER_STRICT) {
    try {
      return { text: toUtf8String(UTF16BE_DECODER_STRICT.decode(bytes)), encoding: "utf-16be" };
    } catch {
      // continue
    }
  }

  // 3. Strict UTF-8
  try {
    const utf8Text = UTF8_DECODER_STRICT.decode(bytes);
    return { text: toUtf8String(utf8Text), encoding: "utf-8" };
  } catch {
    // Fall through to legacy CJK encodings
  }

  // 4. Legacy CJK. A strict GB18030 decode is not proof of GB18030.
  const chosen = chooseLegacyCjkDecoding(bytes);
  if (chosen) {
    return { text: toUtf8String(chosen.text), encoding: chosen.encoding };
  }

  // 6. Windows-1252 / loose UTF-8 fallback
  if (!jschardetModule) {
    void preloadCharsetDetector();
  }
  if (WIN1252_DECODER) {
    return { text: toUtf8String(WIN1252_DECODER.decode(bytes)), encoding: "windows-1252" };
  }
  return { text: toUtf8String(UTF8_DECODER_LOOSE.decode(bytes)), encoding: "utf-8-loose" };
}

/**
 * Async variant. BOM, UTF-16, and strict UTF-8 are decisive. Every legacy CJK guess waits
 * for the statistical detector, because GB18030 can decode Big5 bytes without failing.
 */
export async function detectAndDecodeBytesToUtf8Async(
  input: Uint8Array | ArrayBuffer,
): Promise<{ text: string; encoding: string }> {
  const initial = detectAndDecodeBytesToUtf8(input);
  if (initial.encoding === "utf-8" || initial.encoding === "utf-8-bom" || initial.encoding === "utf-16le" || initial.encoding === "utf-16be") {
    return initial;
  }
  const loaded = await preloadCharsetDetector();
  if (!loaded) return initial;
  return detectAndDecodeBytesToUtf8(input);
}

/**
 * Unified lossless input decoder accepting either string or raw binary streams.
 */
export function decodeTextInput(input: string | Uint8Array | ArrayBuffer): string {
  if (typeof input === "string") {
    return toUtf8String(input);
  }
  return detectAndDecodeBytesToUtf8(input).text;
}

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|pre|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&");
}

function buildUtf8ClipboardHtml(plainText: string): string {
  const escaped = plainText
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  const bodyHtml = escaped
    .split("\n\n")
    .map((para) => `<p style="margin:0 0 8px 0;white-space:pre-wrap;">${para.replace(/\n/g, "<br/>")}</p>`)
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><!--StartFragment-->${bodyHtml}<!--EndFragment--></body></html>`;
}

/**
 * Extracts sanitized UTF-8 text from a paste event DataTransfer (preferring text/plain,
 * falling back to text/html if plain text is absent).
 */
export function extractSanitizedDataTransferText(
  dataTransfer: Pick<DataTransfer, "getData"> | null | undefined,
): { raw: string; clean: string; changed: boolean } {
  if (!dataTransfer) return { raw: "", clean: "", changed: false };
  const plain = dataTransfer.getData("text/plain") ?? "";
  if (plain) {
    const clean = toUtf8String(plain);
    return { raw: plain, clean, changed: clean !== plain };
  }
  const html = dataTransfer.getData("text/html") ?? "";
  if (html) {
    const stripped = stripHtmlToPlainText(html);
    const clean = toUtf8String(stripped).trim();
    return { raw: html, clean, changed: true };
  }
  return { raw: "", clean: "", changed: false };
}

/**
 * Reads the system clipboard with automatic encoding detection & forced UTF-8 transcoding
 * (supports binary Blob items via navigator.clipboard.read() as well as readText()).
 */
export async function readSanitizedClipboard(
  dataTransfer?: Pick<DataTransfer, "getData"> | null,
): Promise<{ text: string; encoding: string }> {
  if (dataTransfer) {
    const extracted = extractSanitizedDataTransferText(dataTransfer);
    return { text: extracted.clean, encoding: "utf-8" };
  }

  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.read === "function") {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (item.types.includes("text/plain")) {
          const blob = await item.getType("text/plain");
          const buf = await blob.arrayBuffer();
          return detectAndDecodeBytesToUtf8Async(buf);
        }
        if (item.types.includes("text/html")) {
          const blob = await item.getType("text/html");
          const buf = await blob.arrayBuffer();
          const decoded = await detectAndDecodeBytesToUtf8Async(buf);
          return {
            text: toUtf8String(stripHtmlToPlainText(decoded.text)).trim(),
            encoding: decoded.encoding,
          };
        }
      }
    } catch {
      // Fall through to readText() when clipboard.read permission is unavailable
    }
  }

  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function") {
    try {
      const raw = await navigator.clipboard.readText();
      return { text: toUtf8String(raw), encoding: "utf-8" };
    } catch {
      return { text: "", encoding: "utf-8" };
    }
  }

  return { text: "", encoding: "utf-8" };
}

function legacyExecCommandCopy(clean: string): boolean {
  if (typeof document === "undefined" || typeof document.execCommand !== "function") {
    return false;
  }
  const textarea = document.createElement("textarea");
  textarea.value = clean;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

/**
 * Encodes sanitized text into a strict UTF-8 byte buffer, optionally prepending a UTF-8 BOM
 * (0xEF 0xBB 0xBF) so WPS, Excel, Windows Notepad, and macOS QuickLook always detect UTF-8.
 */
export function encodeToUtf8Bytes(
  input: string,
  options: { bom?: boolean } = {},
): Uint8Array<ArrayBuffer> {
  const normalized = toUtf8String(input);
  const encoded = UTF8_ENCODER.encode(normalized);
  if (!options.bom) {
    const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
    copy.set(encoded);
    return copy;
  }
  const buffer = new ArrayBuffer(UTF8_BOM_BYTES.byteLength + encoded.byteLength);
  const out = new Uint8Array(buffer);
  out.set(UTF8_BOM_BYTES, 0);
  out.set(encoded, UTF8_BOM_BYTES.byteLength);
  return out;
}

/**
 * Creates a strict UTF-8 Blob for any text-based export stream (Markdown, HTML, CSV, JSON).
 */
export function createUtf8ExportBlob(
  content: string,
  mimeBase: string,
  options: { bom?: boolean } = {},
): Blob {
  const normalizedMime = mimeBase.split(";")[0].trim() || "text/plain";
  const bytes = encodeToUtf8Bytes(content, options);
  return new Blob([bytes], { type: `${normalizedMime};charset=utf-8` });
}

/**
 * Builds an OS-safe filename while preserving readable Chinese/Unicode characters.
 */
export function sanitizeSafeFilename(raw: string, fallback = "codex-export"): string {
  const clean = toUtf8String(raw)
    .replace(/[<>:"/\\|?*]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/-\./g, ".")
    .replace(/^[-.\s]+|[-.\s]+$/g, "")
    .slice(0, 64);
  return clean || fallback;
}

/**
 * Unified UTF-8 download helper used by all export actions.
 */
export function triggerUtf8Download(
  content: string,
  filename: string,
  mimeBase: string,
  options: { bom?: boolean } = {},
): void {
  const blob = createUtf8ExportBlob(content, mimeBase, options);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

/**
 * Copies UTF-8 sanitized text to the system clipboard with multi-platform compatibility:
 * - Optionally writes both text/plain (UTF-8) and text/html (<meta charset="utf-8">) via ClipboardItem
 *   so WPS, Word, Feishu, Notion, macOS, and Windows targets preserve UTF-8 without garbling.
 * - Falls back cleanly to navigator.clipboard.writeText and legacy execCommand("copy") on LAN HTTP.
 */
export async function copySanitizedText(
  input: string,
  options: { includeHtml?: boolean } = {},
): Promise<boolean> {
  const clean = toUtf8String(input);
  if (
    options.includeHtml &&
    typeof ClipboardItem !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function"
  ) {
    try {
      const plainBlob = new Blob([encodeToUtf8Bytes(clean, { bom: false })], {
        type: "text/plain;charset=utf-8",
      });
      const htmlBlob = new Blob(
        [encodeToUtf8Bytes(buildUtf8ClipboardHtml(clean), { bom: false })],
        { type: "text/html;charset=utf-8" },
      );
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": plainBlob,
          "text/html": htmlBlob,
        }),
      ]);
      return true;
    } catch {
      // Fall through to writeText
    }
  }

  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
    try {
      await navigator.clipboard.writeText(clean);
      return true;
    } catch {
      // Fall through to legacy execCommand copy
    }
  }

  return legacyExecCommandCopy(clean);
}
