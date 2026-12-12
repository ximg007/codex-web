import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import {
  useVoiceInput,
  mapSpeechRecognitionError,
  normalizeVoiceTranscript,
  type SpeechRecognitionLike,
} from "./useVoiceInput";

class MockSpeechRecognition implements SpeechRecognitionLike {
  static instances: MockSpeechRecognition[] = [];
  lang = "zh-CN";
  continuous = false;
  interimResults = false;
  onresult: SpeechRecognitionLike["onresult"] = null;
  onerror: SpeechRecognitionLike["onerror"] = null;
  onend: SpeechRecognitionLike["onend"] = null;
  start = vi.fn();
  stop = vi.fn(() => {
    this.onend?.();
  });
  abort = vi.fn();

  constructor() {
    MockSpeechRecognition.instances.push(this);
  }
}

describe("useVoiceInput", () => {
  const originalWindow = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };

  afterEach(() => {
    delete originalWindow.SpeechRecognition;
    delete originalWindow.webkitSpeechRecognition;
    localStorage.removeItem("codex-voice-mode");
    MockSpeechRecognition.instances = [];
    vi.restoreAllMocks();
  });

  it("maps Web Speech error codes to actionable Chinese diagnostics", () => {
    expect(mapSpeechRecognitionError("not-allowed")).toContain("麦克风权限");
    expect(mapSpeechRecognitionError("audio-capture")).toContain("麦克风设备");
    expect(mapSpeechRecognitionError("network")).toContain("网络不可用");
    expect(mapSpeechRecognitionError("aborted")).toBe("");
  });

  it("strips spurious CJK inter-character spaces while preserving English spacing", () => {
    expect(normalizeVoiceTranscript("现 在 这 个 功 能 很 不 好 用")).toBe("现在这个功能很不好用");
    expect(normalizeVoiceTranscript("本 地 stt 是 什 么 意 思")).toBe("本地 stt 是什么意思");
    expect(normalizeVoiceTranscript("hello   world  from  codex")).toBe("hello world from codex");
  });

  it("flushes unfinalized interim transcript when stopping browser recognition", () => {
    originalWindow.webkitSpeechRecognition = MockSpeechRecognition;
    const onTranscript = vi.fn();

    const { result } = renderHook(() =>
      useVoiceInput({ onTranscript, probeLocalStt: false }),
    );

    act(() => {
      result.current.toggle();
    });
    const instance = MockSpeechRecognition.instances[0];

    act(() => {
      instance.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: { isFinal: false, 0: { transcript: "现 在 测 试 停 止" } },
        },
      });
    });
    expect(onTranscript).not.toHaveBeenCalled();

    act(() => {
      result.current.stop();
    });
    expect(onTranscript).toHaveBeenCalledTimes(1);
    expect(onTranscript).toHaveBeenCalledWith("现在测试停止");
  });

  it("streams interim transcript and commits final text via Web Speech API", () => {
    originalWindow.webkitSpeechRecognition = MockSpeechRecognition;
    const onTranscript = vi.fn();

    const { result } = renderHook(() =>
      useVoiceInput({ onTranscript, probeLocalStt: false }),
    );

    expect(result.current.supported).toBe(true);
    expect(result.current.mode).toBe("browser");

    act(() => {
      result.current.toggle();
    });

    expect(result.current.recording).toBe(true);
    const instance = MockSpeechRecognition.instances[0];
    expect(instance.start).toHaveBeenCalledTimes(1);
    expect(instance.lang).toBe("zh-CN");

    act(() => {
      instance.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: { isFinal: false, 0: { transcript: "帮我重构" } },
        },
      });
    });
    expect(result.current.interimText).toBe("帮我重构");
    expect(onTranscript).not.toHaveBeenCalled();

    act(() => {
      instance.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: { isFinal: true, 0: { transcript: "帮我重构登录模块" } },
        },
      });
    });
    expect(onTranscript).toHaveBeenCalledWith("帮我重构登录模块");
    expect(result.current.interimText).toBe("");

    act(() => {
      result.current.toggle();
    });
    expect(instance.stop).toHaveBeenCalledTimes(1);
    expect(result.current.recording).toBe(false);
  });

  it("auto-switches to local Whisper mode when browser speech hits network error and local STT is available", async () => {
    originalWindow.webkitSpeechRecognition = MockSpeechRecognition;
    const mockMediaRecorder = vi.fn();
    Object.defineProperty(globalThis, "MediaRecorder", {
      value: mockMediaRecorder,
      configurable: true,
    });
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: vi.fn() },
      configurable: true,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ available: true, backend: "whisper", model: "small" }),
      }),
    );

    const { result } = renderHook(() =>
      useVoiceInput({ onTranscript: vi.fn(), probeLocalStt: true }),
    );

    await waitFor(() => expect(result.current.localAvailable).toBe(true));

    act(() => {
      result.current.toggle();
    });
    const instance = MockSpeechRecognition.instances[0];

    act(() => {
      instance.onerror?.({ error: "network" });
    });

    expect(result.current.mode).toBe("local");
    expect(result.current.error).toContain("本地 Whisper");
    expect(result.current.recording).toBe(false);
  });
});
