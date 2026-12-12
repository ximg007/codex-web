// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
  SttService,
  audioExtensionForContentType,
  normalizeSttLanguage,
  MAX_STT_AUDIO_BYTES,
} from "../../server/stt-service.mjs";
import { CodexGateway } from "../../server/gateway.mjs";
import { GatewayStore } from "../../server/store.mjs";
import type { AgentEnginePort } from "../../server/types.d.mts";

describe("SttService", () => {
  it("maps valid audio content types and rejects non-audio types", () => {
    expect(audioExtensionForContentType("audio/webm;codecs=opus")).toBe(".webm");
    expect(audioExtensionForContentType("audio/mp4")).toBe(".m4a");
    expect(audioExtensionForContentType("audio/wav")).toBe(".wav");
    expect(audioExtensionForContentType("audio/ogg")).toBe(".ogg");
    expect(audioExtensionForContentType("audio/mpeg")).toBe(".mp3");
    expect(audioExtensionForContentType("text/plain")).toBeNull();
    expect(audioExtensionForContentType("application/json")).toBeNull();
  });

  it("normalizes BCP-47 language tags to safe short codes", () => {
    expect(normalizeSttLanguage("zh-CN")).toBe("zh");
    expect(normalizeSttLanguage("en-US")).toBe("en");
    expect(normalizeSttLanguage("auto")).toBeNull();
    expect(normalizeSttLanguage("")).toBeNull();
    expect(normalizeSttLanguage("zh; rm -rf /")).toBeNull();
  });

  it("reports unavailable when no local STT binary is found", () => {
    const service = new SttService({
      whichFn: () => null,
      env: {},
    });
    expect(service.getStatus()).toMatchObject({
      available: false,
      backend: null,
      maxBytes: MAX_STT_AUDIO_BYTES,
    });
  });

  it("transcribes audio using whisper backend and cleans up temp directory", async () => {
    let capturedTempDir = "";
    const runFileFn = vi.fn(async (_cmd: string, args: string[]) => {
      const outIdx = args.indexOf("--output_dir");
      capturedTempDir = args[outIdx + 1];
      await writeFile(join(capturedTempDir, "audio.txt"), "  测试语音转文字结果 \n", "utf8");
      return { stdout: "", stderr: "" };
    });

    const service = new SttService({
      whichFn: (bin: string) => (bin === "whisper" ? "/usr/local/bin/whisper" : null),
      runFileFn,
      env: { CODEX_STT_MODEL: "base" },
    });

    expect(service.getStatus()).toMatchObject({
      available: true,
      backend: "whisper",
      model: "base",
    });

    const result = await service.transcribe(Buffer.from("fake-webm-bytes"), {
      contentType: "audio/webm",
      language: "zh-CN",
    });

    expect(result.text).toBe("测试语音转文字结果");
    expect(result.backend).toBe("whisper");
    expect(runFileFn).toHaveBeenCalledTimes(1);
    expect(capturedTempDir).not.toBe("");
    expect(existsSync(capturedTempDir)).toBe(false);
  });

  it("cleans up temp directory even when transcription command fails", async () => {
    let capturedTempDir = "";
    const runFileFn = vi.fn(async (_cmd: string, args: string[]) => {
      const outIdx = args.indexOf("--output_dir");
      capturedTempDir = args[outIdx + 1];
      throw new Error("whisper exited with code 1");
    });

    const service = new SttService({
      whichFn: (bin: string) => (bin === "whisper" ? "/usr/local/bin/whisper" : null),
      runFileFn,
      env: {},
    });

    await expect(
      service.transcribe(Buffer.from("fake-webm"), {
        contentType: "audio/webm",
        language: "en-US",
      }),
    ).rejects.toThrow(/whisper exited/);

    expect(capturedTempDir).not.toBe("");
    expect(existsSync(capturedTempDir)).toBe(false);
  });

  it("rejects empty, oversized, and unsupported audio inputs before invoking binary", async () => {
    const runFileFn = vi.fn();
    const service = new SttService({
      whichFn: (bin: string) => (bin === "whisper" ? "/usr/local/bin/whisper" : null),
      runFileFn,
      env: {},
    });

    await expect(
      service.transcribe(Buffer.alloc(0), { contentType: "audio/webm" }),
    ).rejects.toThrow(/empty/i);
    await expect(
      service.transcribe(Buffer.from("abc"), { contentType: "text/plain" }),
    ).rejects.toThrow(/unsupported/i);
    await expect(
      service.transcribe(Buffer.alloc(MAX_STT_AUDIO_BYTES + 1), { contentType: "audio/webm" }),
    ).rejects.toThrow(/too large/i);
    expect(runFileFn).not.toHaveBeenCalled();
  });

  it("serves GET /api/gateway/stt and POST /api/gateway/transcribe through CodexGateway", async () => {
    const store = new GatewayStore(":memory:");
    const fakeEngine = {
      on: () => {},
      start: async () => {},
      stop: async () => {},
      getCapabilities: () => ({ available: true }),
      getRuntimeInfo: () => ({ mode: "test" }),
      isAlive: () => true,
      getState: () => "open",
      sendRaw: () => {},
      request: async () => ({}),
      respond: () => {},
    } as unknown as AgentEnginePort;
    const sttService = new SttService({
      whichFn: (bin: string) => (bin === "whisper" ? "/usr/local/bin/whisper" : null),
      runFileFn: async (_cmd: string, args: string[]) => {
        const outIdx = args.indexOf("--output_dir");
        await writeFile(join(args[outIdx + 1], "audio.txt"), "网关语音转写成功", "utf8");
        return { stdout: "", stderr: "" };
      },
      env: { CODEX_STT_MODEL: "tiny" },
    });
    const gateway = new CodexGateway({
      engine: fakeEngine,
      store,
      sttService,
    });

    const callGateway = async (
      method: string,
      url: string,
      headers: Record<string, string> = {},
      body?: Buffer,
    ) => {
      const req = Readable.from(body ? [body] : []) as unknown as import("node:http").IncomingMessage;
      req.method = method;
      req.url = url;
      req.headers = headers;
      let statusCode = 0;
      let responseBody = "";
      const res = {
        writeHead(code: number) {
          statusCode = code;
        },
        end(chunk?: string) {
          responseBody = chunk ? String(chunk) : "";
        },
      } as unknown as import("node:http").ServerResponse;
      await gateway.handleHttpRequest(req, res);
      return { statusCode, json: responseBody ? JSON.parse(responseBody) : null };
    };

    try {
      const statusRes = await callGateway("GET", "/api/gateway/stt");
      expect(statusRes.statusCode).toBe(200);
      expect(statusRes.json).toMatchObject({ available: true, backend: "whisper", model: "tiny" });

      const badMime = await callGateway(
        "POST",
        "/api/gateway/transcribe?lang=zh-CN",
        { "content-type": "text/plain" },
        Buffer.from("not audio"),
      );
      expect(badMime.statusCode).toBe(415);

      const okRes = await callGateway(
        "POST",
        "/api/gateway/transcribe?lang=zh-CN",
        { "content-type": "audio/webm" },
        Buffer.from("fake-audio"),
      );
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json).toMatchObject({ text: "网关语音转写成功", backend: "whisper" });
    } finally {
      await gateway.stop();
    }
  });

  it("uses configured transcription API backend and normalizes CJK spacing", async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "语 音 录 入 ， 很 准 确 ！" } }],
      }),
    });
    const service = new SttService({
      whichFn: () => null,
      fetchFn: fetchFn as unknown as typeof fetch,
      env: {
        CODEX_STT_API_URL: "http://127.0.0.1:3425/v1/chat/completions",
        CODEX_STT_API_MODEL: "vertex-ai/gemini-3.5-transcribe",
      },
    });

    expect(service.getStatus()).toMatchObject({
      available: true,
      backend: "api",
      model: "vertex-ai/gemini-3.5-transcribe",
    });

    const result = await service.transcribe(Buffer.from("fake-webm"), {
      contentType: "audio/webm;codecs=opus",
      language: "zh-CN",
    });
    expect(result.text).toBe("语音录入，很准确！");
    expect(result.backend).toBe("api");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("falls back to local whisper when API transcription fails", async () => {
    const fetchFn = vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED"));
    const runFileFn = vi.fn(async (_cmd: string, args: string[]) => {
      const outIdx = args.indexOf("--output_dir");
      await writeFile(join(args[outIdx + 1], "audio.txt"), "降 级 到 本 地 识 别", "utf8");
      return { stdout: "", stderr: "" };
    });
    const service = new SttService({
      whichFn: (bin: string) => (bin === "whisper" ? "/usr/local/bin/whisper" : null),
      runFileFn,
      fetchFn: fetchFn as unknown as typeof fetch,
      env: {
        CODEX_STT_API_URL: "http://127.0.0.1:3425/v1/chat/completions",
        CODEX_STT_MODEL: "base",
      },
    });

    const result = await service.transcribe(Buffer.from("fake-webm"), {
      contentType: "audio/webm",
      language: "zh-CN",
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(runFileFn).toHaveBeenCalledTimes(1);
    expect(result.text).toBe("降级到本地识别");
    expect(result.backend).toBe("whisper");
  });
});
