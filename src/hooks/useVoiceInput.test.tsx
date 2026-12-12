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
    expect(normalizeVoiceTranscript("语 音 录 入 ， 测 试 Codex API 。")).toBe(
      "语音录入，测试 Codex API。",
    );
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

  it("defaults to high-accuracy server STT when magpie backend is available and user has no stored preference", async () => {
    originalWindow.webkitSpeechRecognition = MockSpeechRecognition;
    Object.defineProperty(globalThis, "MediaRecorder", {
      value: vi.fn(),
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
        json: async () => ({
          available: true,
          backend: "magpie",
          model: "vertex-ai/gemini-3.5-transcribe",
        }),
      }),
    );

    const { result } = renderHook(() =>
      useVoiceInput({ onTranscript: vi.fn(), probeLocalStt: true }),
    );

    await waitFor(() => expect(result.current.mode).toBe("local"));
    expect(result.current.localBackend).toBe("magpie");
  });

  it("does not double-commit final transcript when stop triggers a final onresult before onend", () => {
    class FinalizingMockSpeechRecognition extends MockSpeechRecognition {
      stop = vi.fn(() => {
        this.onresult?.({
          resultIndex: 0,
          results: {
            length: 1,
            0: { isFinal: true, 0: { transcript: "今 天 的 会 话" } },
          },
        });
        this.onend?.();
      });
    }
    originalWindow.webkitSpeechRecognition = FinalizingMockSpeechRecognition;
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
          0: { isFinal: false, 0: { transcript: "今 天 的 会 话" } },
        },
      });
    });

    act(() => {
      result.current.stop();
    });

    expect(onTranscript).toHaveBeenCalledTimes(1);
    expect(onTranscript).toHaveBeenCalledWith("今天的会话");
  });

  it("does not upload audio when unmounted mid-recording in local mode", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ available: true, backend: "whisper", model: "small" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const stopTrack = vi.fn();
    const mockStream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(mockStream) },
    });

    class UnmountMockRecorder {
      static isTypeSupported = () => true;
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((ev: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = "recording";
        this.ondataavailable?.({ data: new Blob(["abc"], { type: "audio/webm" }) } as BlobEvent);
      }
      stop() {
        this.state = "inactive";
        this.onstop?.();
      }
    }
    vi.stubGlobal("MediaRecorder", UnmountMockRecorder);

    const { result, unmount } = renderHook(() =>
      useVoiceInput({ onTranscript: vi.fn(), probeLocalStt: true }),
    );

    await waitFor(() => expect(result.current.localAvailable).toBe(true));
    await act(async () => {
      result.current.toggle();
    });
    expect(result.current.recording).toBe(true);

    unmount();
    expect(stopTrack).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
