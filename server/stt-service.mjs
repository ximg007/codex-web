import { execFile, execFileSync } from "node:child_process";
import { accessSync, constants as fsConstants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const MAX_STT_AUDIO_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_API_TIMEOUT_MS = 30_000;
const DEFAULT_API_STT_MODEL = "vertex-ai/gemini-3.5-transcribe";
const WHISPER_MIN_BYTES = {
  small: 400 * 1024 * 1024,
  base: 100 * 1024 * 1024,
  tiny: 50 * 1024 * 1024,
};
const CJK_GAP_RE =
  /([\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef])\s+(?=[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef])/g;
const CJK_PUNCT_BEFORE_SPACE_RE = /\s+([，。！？；：、）】》”’])/g;
const CJK_PUNCT_AFTER_SPACE_RE = /([，。！？；：、（【《“‘])\s+/g;

function resolveCachedWhisperModel(homeDir = homedir()) {
  const cacheDir = join(homeDir, ".cache", "whisper");
  for (const name of ["small", "base", "tiny"]) {
    const candidate = join(cacheDir, `${name}.pt`);
    try {
      if (existsSync(candidate) && statSync(candidate).size >= WHISPER_MIN_BYTES[name]) {
        return name;
      }
    } catch {
      // ignore stat errors
    }
  }
  return "base";
}

export function normalizeTranscriptText(raw) {
  if (!raw) return "";
  return raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(CJK_GAP_RE, "$1")
    .replace(CJK_PUNCT_BEFORE_SPACE_RE, "$1")
    .replace(CJK_PUNCT_AFTER_SPACE_RE, "$1");
}

const AUDIO_MIME_TO_EXT = {
  "audio/webm": ".webm",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/m4a": ".m4a",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/ogg": ".ogg",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/flac": ".flac",
};

const AUDIO_MIME_TO_API_FORMAT = {
  "audio/webm": "webm",
  "audio/mp4": "mp4",
  "audio/x-m4a": "mp4",
  "audio/m4a": "mp4",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/flac": "flac",
};

function audioFormatForContentType(contentType) {
  if (!contentType || typeof contentType !== "string") return null;
  const normalized = contentType.split(";")[0].trim().toLowerCase();
  return AUDIO_MIME_TO_API_FORMAT[normalized] ?? null;
}

function isProcessAlive(pid) {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function detectLocalMagpieGateway(homeDir = homedir()) {
  const gatewayPath = join(homeDir, ".config", "magpie", "gateway.json");
  if (!existsSync(gatewayPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(gatewayPath, "utf8"));
    const addr = typeof raw?.addr === "string" ? raw.addr.trim() : "";
    const pid = typeof raw?.pid === "number" ? raw.pid : 0;
    if (!addr || !isProcessAlive(pid)) return null;
    return {
      available: true,
      backend: "magpie",
      apiUrl: `http://${addr}/v1/chat/completions`,
      apiKey: "magpie",
      model: DEFAULT_API_STT_MODEL,
    };
  } catch {
    return null;
  }
}

function buildApiTranscriptionPrompt(lang) {
  if (lang === "en") {
    return "Transcribe the audio accurately with natural punctuation. Output only the transcribed text with no extra commentary.";
  }
  return "请准确转写这段语音，输出规范的简体中文并加上合理标点。保留英文技术名词（如 Codex、API、Bug、WebSocket 等），不要在中文字之间加空格，只输出转写文本本身，不要添加任何解释。";
}

function extractCompletionText(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

export function audioExtensionForContentType(contentType) {
  if (!contentType || typeof contentType !== "string") return null;
  const normalized = contentType.split(";")[0].trim().toLowerCase();
  return AUDIO_MIME_TO_EXT[normalized] ?? null;
}

export function normalizeSttLanguage(language) {
  if (!language || typeof language !== "string") return null;
  const trimmed = language.trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") return null;
  if (!/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})?$/.test(trimmed)) {
    return null;
  }
  return trimmed.split("-")[0].toLowerCase();
}

function isExecutableFile(filePath) {
  try {
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function getExtraBinarySearchDirs(homeDir = homedir()) {
  const dirs = [
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    join(homeDir, ".local", "bin"),
  ];
  const pythonRoots = [
    "/Library/Frameworks/Python.framework/Versions",
    join(homeDir, "Library", "Python"),
  ];
  for (const root of pythonRoots) {
    if (!existsSync(root)) continue;
    try {
      const entries = readdirSync(root).sort().reverse();
      for (const entry of entries) {
        const binDir = join(root, entry, "bin");
        if (existsSync(binDir)) dirs.push(binDir);
      }
    } catch {
      // ignore unreadable dirs
    }
  }
  return dirs;
}

function defaultWhich(binary) {
  try {
    const found = execFileSync("which", [binary], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (found) return found;
  } catch {
    // fall through to well-known macOS/Homebrew/Python bin directories (launchd minimal PATH)
  }
  for (const dir of getExtraBinarySearchDirs()) {
    const candidate = join(dir, binary);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

function buildRuntimeEnv(baseEnv, binaryPath) {
  const existingPath = baseEnv.PATH || "";
  const extraDirs = [
    ...(binaryPath ? [dirname(binaryPath)] : []),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const parts = existingPath.split(":").filter(Boolean);
  for (const dir of extraDirs) {
    if (dir && !parts.includes(dir)) {
      parts.push(dir);
    }
  }
  return { ...baseEnv, PATH: parts.join(":") };
}

function defaultRunFile(cmd, args, options) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { ...options, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = typeof stderr === "string" && stderr.trim() ? `: ${stderr.trim().slice(0, 240)}` : "";
        reject(new Error(`${cmd} failed${detail || `: ${err.message}`}`));
        return;
      }
      resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

export class SttService {
  constructor({
    whichFn = defaultWhich,
    runFileFn = defaultRunFile,
    fetchFn = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    detectApiFn,
    env = process.env,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = {}) {
    this.whichFn = whichFn;
    this.runFileFn = runFileFn;
    this.fetchFn = fetchFn;
    this.detectApiFn =
      detectApiFn !== undefined
        ? detectApiFn
        : whichFn === defaultWhich && runFileFn === defaultRunFile
          ? detectLocalMagpieGateway
          : null;
    this.env = env;
    this.timeoutMs = timeoutMs;
    this.cachedBackend = null;
    this.cachedCliBackend = null;
  }

  detectCliBackend() {
    if (this.cachedCliBackend) return this.cachedCliBackend;

    const customCmd = this.env.CODEX_STT_CMD?.trim();
    if (customCmd) {
      this.cachedCliBackend = {
        available: true,
        backend: "custom",
        binary: customCmd,
        model: this.env.CODEX_STT_MODEL?.trim() || "default",
      };
      return this.cachedCliBackend;
    }

    const candidates = [
      { backend: "mlx-whisper", binary: "mlx_whisper", defaultModel: "mlx-community/whisper-small-mlx" },
      { backend: "whisper-cli", binary: "whisper-cli", defaultModel: this.env.CODEX_STT_MODEL_PATH || "base" },
      { backend: "whisper", binary: "whisper", defaultModel: resolveCachedWhisperModel() },
    ];

    for (const candidate of candidates) {
      const resolved = this.whichFn(candidate.binary);
      if (resolved) {
        this.cachedCliBackend = {
          available: true,
          backend: candidate.backend,
          binary: resolved,
          model: this.env.CODEX_STT_MODEL?.trim() || candidate.defaultModel,
        };
        return this.cachedCliBackend;
      }
    }

    this.cachedCliBackend = {
      available: false,
      backend: null,
      binary: null,
      model: null,
    };
    return this.cachedCliBackend;
  }

  detectApiBackend() {
    if (!this.fetchFn) return null;
    if (this.env.CODEX_STT_CMD?.trim()) return null;
    const forcedBackend = this.env.CODEX_STT_BACKEND?.trim().toLowerCase();
    if (
      forcedBackend === "whisper" ||
      forcedBackend === "mlx-whisper" ||
      forcedBackend === "whisper-cli"
    ) {
      return null;
    }

    const explicitUrl = this.env.CODEX_STT_API_URL?.trim();
    if (explicitUrl) {
      const lowered = explicitUrl.toLowerCase();
      if (lowered === "off" || lowered === "none" || lowered === "false") {
        return null;
      }
      return {
        available: true,
        backend: "api",
        apiUrl: explicitUrl,
        apiKey: this.env.CODEX_STT_API_KEY?.trim() || "magpie",
        model: this.env.CODEX_STT_API_MODEL?.trim() || DEFAULT_API_STT_MODEL,
      };
    }

    if (typeof this.detectApiFn === "function") {
      const detected = this.detectApiFn();
      if (detected?.available && detected.apiUrl) {
        return {
          ...detected,
          model: this.env.CODEX_STT_API_MODEL?.trim() || detected.model || DEFAULT_API_STT_MODEL,
        };
      }
    }
    return null;
  }

  detectBackend() {
    if (this.cachedBackend) return this.cachedBackend;

    const apiBackend = this.detectApiBackend();
    if (apiBackend) {
      this.cachedBackend = apiBackend;
      return this.cachedBackend;
    }

    this.cachedBackend = this.detectCliBackend();
    return this.cachedBackend;
  }

  async transcribeViaApi(apiBackend, audioBuffer, { contentType, lang }) {
    const format = audioFormatForContentType(contentType) || "webm";
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      Math.min(this.timeoutMs, DEFAULT_API_TIMEOUT_MS),
    );
    try {
      const response = await this.fetchFn(apiBackend.apiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiBackend.apiKey ? { Authorization: `Bearer ${apiBackend.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: apiBackend.model,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: buildApiTranscriptionPrompt(lang) },
                {
                  type: "input_audio",
                  input_audio: {
                    data: audioBuffer.toString("base64"),
                    format,
                  },
                },
              ],
            },
          ],
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        throw new Error(`STT API HTTP ${response.status}${bodyText ? `: ${bodyText.slice(0, 180)}` : ""}`);
      }
      const json = await response.json();
      return normalizeTranscriptText(extractCompletionText(json));
    } finally {
      clearTimeout(timer);
    }
  }

  getStatus() {
    const detected = this.detectBackend();
    return {
      available: detected.available,
      backend: detected.backend,
      model: detected.model,
      maxBytes: MAX_STT_AUDIO_BYTES,
    };
  }

  async transcribe(audioBuffer, { contentType = "audio/webm", language = null } = {}) {
    if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
      const err = new Error("Audio payload is empty");
      err.statusCode = 400;
      throw err;
    }
    if (audioBuffer.length > MAX_STT_AUDIO_BYTES) {
      const err = new Error(`Audio payload is too large (max ${MAX_STT_AUDIO_BYTES} bytes)`);
      err.statusCode = 413;
      throw err;
    }
    const ext = audioExtensionForContentType(contentType);
    if (!ext) {
      const err = new Error(`Unsupported audio content type: ${contentType}`);
      err.statusCode = 415;
      throw err;
    }

    const detected = this.detectBackend();
    if (!detected.available) {
      const err = new Error("No local STT backend available (install whisper or set CODEX_STT_CMD)");
      err.statusCode = 503;
      throw err;
    }

    const startedAt = Date.now();
    const lang = normalizeSttLanguage(language);

    if (detected.apiUrl) {
      try {
        const text = await this.transcribeViaApi(detected, audioBuffer, { contentType, lang });
        return {
          text,
          backend: detected.backend,
          model: detected.model,
          durationMs: Date.now() - startedAt,
        };
      } catch (apiErr) {
        const fallbackCli = this.detectCliBackend();
        if (!fallbackCli.available || !fallbackCli.binary) {
          throw apiErr;
        }
        return this.transcribeViaCli(fallbackCli, audioBuffer, { ext, lang, startedAt });
      }
    }

    if (!detected.binary) {
      const err = new Error("No local STT backend available (install whisper or set CODEX_STT_CMD)");
      err.statusCode = 503;
      throw err;
    }
    return this.transcribeViaCli(detected, audioBuffer, { ext, lang, startedAt });
  }

  async transcribeViaCli(detected, audioBuffer, { ext, lang, startedAt }) {
    const workDir = await mkdtemp(join(tmpdir(), "codex-web-stt-"));
    const audioPath = join(workDir, `audio${ext}`);
    const runtimeEnv = buildRuntimeEnv(this.env, detected.binary);

    try {
      await writeFile(audioPath, audioBuffer, { mode: 0o600 });
      let text = "";

      if (detected.backend === "whisper" || detected.backend === "mlx-whisper") {
        const args = [
          audioPath,
          "--model",
          detected.model,
          "--output_format",
          "txt",
          "--output_dir",
          workDir,
        ];
        if (detected.backend === "whisper") {
          args.push("--fp16", "False", "--condition_on_previous_text", "False");
        }
        if (lang) {
          args.push("--language", lang);
        }
        if (lang === "zh") {
          args.push(
            "--initial_prompt",
            "以下是简体中文普通话技术对话，包含 Codex、API、Bug、WebSocket、语音录入、代码修改等词汇，请输出规范的简体中文和标点符号。",
          );
        }
        await this.runFileFn(detected.binary, args, {
          timeout: this.timeoutMs,
          env: runtimeEnv,
        });
        const txtPath = join(workDir, "audio.txt");
        text = normalizeTranscriptText(await readFile(txtPath, "utf8"));
      } else if (detected.backend === "whisper-cli") {
        const outPrefix = join(workDir, "audio");
        const args = ["-f", audioPath, "-otxt", "-of", outPrefix];
        if (detected.model) args.push("-m", detected.model);
        if (lang) args.push("-l", lang);
        await this.runFileFn(detected.binary, args, {
          timeout: this.timeoutMs,
          env: runtimeEnv,
        });
        text = normalizeTranscriptText(await readFile(`${outPrefix}.txt`, "utf8"));
      } else {
        const args = lang ? [audioPath, lang] : [audioPath];
        const { stdout } = await this.runFileFn(detected.binary, args, {
          timeout: this.timeoutMs,
          env: runtimeEnv,
        });
        text = normalizeTranscriptText(stdout);
      }

      return {
        text,
        backend: detected.backend,
        model: detected.model,
        durationMs: Date.now() - startedAt,
      };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
