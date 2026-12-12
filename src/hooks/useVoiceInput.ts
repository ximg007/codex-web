import { useCallback, useEffect, useRef, useState } from "react";

export type VoiceLanguage = "zh-CN" | "en-US";
export type VoiceEngineMode = "browser" | "local";

export interface LocalSttStatus {
  available: boolean;
  backend: string | null;
  model: string | null;
  maxBytes?: number;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const MAX_LOCAL_RECORDING_SECONDS = 120;
const VOICE_MODE_STORAGE_KEY = "codex-voice-mode";

const CJK_CHAR_CLASS = "[\\u3400-\\u9fff\\uf900-\\ufaff\\u3000-\\u303f\\uff00-\\uffef]";
const CJK_GAP_RE = new RegExp(`(${CJK_CHAR_CLASS})\\s+(?=${CJK_CHAR_CLASS})`, "g");
const CJK_PUNCT_BEFORE_SPACE_RE = /\s+([，。！？；：、）】》”’])/g;
const CJK_PUNCT_AFTER_SPACE_RE = /([，。！？；：、（【《“‘])\s+/g;

export function normalizeVoiceTranscript(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(CJK_GAP_RE, "$1")
    .replace(CJK_PUNCT_BEFORE_SPACE_RE, "$1")
    .replace(CJK_PUNCT_AFTER_SPACE_RE, "$1");
}

function readStoredVoiceMode(): VoiceEngineMode | null {
  if (typeof window === "undefined") return null;
  try {
    const saved = localStorage.getItem(VOICE_MODE_STORAGE_KEY);
    return saved === "browser" || saved === "local" ? saved : null;
  } catch {
    return null;
  }
}

function writeStoredVoiceMode(mode: VoiceEngineMode): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(VOICE_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function hasMediaRecorderSupport(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

export function mapSpeechRecognitionError(code: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "麦克风权限被拒绝，请在浏览器地址栏允许麦克风访问";
    case "audio-capture":
      return "未检测到可用麦克风设备";
    case "no-speech":
      return "未检测到语音输入";
    case "network":
      return "浏览器在线语音识别网络不可用";
    case "aborted":
      return "";
    default:
      return `语音识别失败（${code}）`;
  }
}

function pickRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

export function useVoiceInput({
  onTranscript,
  disabled = false,
  probeLocalStt = true,
}: {
  onTranscript: (text: string) => void;
  disabled?: boolean;
  probeLocalStt?: boolean;
}) {
  const browserSupported = Boolean(getSpeechRecognitionCtor());
  const mediaRecorderSupported = hasMediaRecorderSupport();

  const [localStt, setLocalStt] = useState<LocalSttStatus>({
    available: false,
    backend: null,
    model: null,
  });
  const [mode, setMode] = useState<VoiceEngineMode>(() =>
    readStoredVoiceMode() ?? (browserSupported ? "browser" : "local"),
  );
  const [language, setLanguage] = useState<VoiceLanguage>("zh-CN");
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [interimText, setInterimText] = useState("");
  const [elapsedSec, setElapsedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const localAvailableRef = useRef(false);
  const mountedRef = useRef(true);
  const interimTextRef = useRef("");

  const localAvailable = mediaRecorderSupported && localStt.available;
  localAvailableRef.current = localAvailable;

  useEffect(() => {
    if (!probeLocalStt || !mediaRecorderSupported || typeof fetch !== "function") return;
    let cancelled = false;
    fetch("/api/gateway/stt")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: LocalSttStatus | null) => {
        if (cancelled || !data) return;
        setLocalStt({
          available: Boolean(data.available),
          backend: data.backend ?? null,
          model: data.model ?? null,
          maxBytes: data.maxBytes,
        });
        const savedMode = readStoredVoiceMode();
        const isHighAccuracyApi =
          data.available && (data.backend === "magpie" || data.backend === "api");
        if (!browserSupported && data.available) {
          setMode("local");
        } else if (!savedMode && isHighAccuracyApi) {
          setMode("local");
        } else if (!data.available && browserSupported) {
          setMode("browser");
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [probeLocalStt, mediaRecorderSupported, browserSupported]);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setElapsedSec(0);
  }, []);

  const stopMediaTracks = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    clearTimer();
    if (recognitionRef.current) {
      const activeRec = recognitionRef.current;
      recognitionRef.current = null;
      try {
        activeRec.stop();
      } catch {
        const pendingInterim = normalizeVoiceTranscript(interimTextRef.current);
        interimTextRef.current = "";
        setInterimText("");
        if (pendingInterim) {
          onTranscriptRef.current(pendingInterim);
        }
      }
      setRecording(false);
      return;
    }
    interimTextRef.current = "";
    setInterimText("");
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try {
        recorderRef.current.stop();
      } catch {
        stopMediaTracks();
        setRecording(false);
      }
      return;
    }
    stopMediaTracks();
    setRecording(false);
  }, [clearTimer, stopMediaTracks]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearInterval(timerRef.current);
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
      if (recorderRef.current) {
        recorderRef.current.ondataavailable = null;
        recorderRef.current.onstop = null;
        if (recorderRef.current.state !== "inactive") {
          try {
            recorderRef.current.stop();
          } catch {
            // ignore
          }
        }
        recorderRef.current = null;
      }
      stopMediaTracks();
    };
  }, [stopMediaTracks]);

  const startBrowserRecognition = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError("当前浏览器不支持 Web Speech API");
      return;
    }
    setError(null);
    setInterimText("");

    const recognition = new Ctor();
    recognition.lang = language;
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onresult = (event) => {
      let finalChunk = "";
      let interimChunk = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const transcript = res?.[0]?.transcript ?? "";
        if (res?.isFinal) {
          finalChunk += transcript;
        } else {
          interimChunk += transcript;
        }
      }
      const normalizedInterim = normalizeVoiceTranscript(interimChunk);
      interimTextRef.current = normalizedInterim;
      setInterimText(normalizedInterim);
      const normalizedFinal = normalizeVoiceTranscript(finalChunk);
      if (normalizedFinal) {
        onTranscriptRef.current(normalizedFinal);
      }
    };

    recognition.onerror = (event) => {
      if (event.error === "network" && localAvailableRef.current) {
        setMode("local");
        writeStoredVoiceMode("local");
        setError("浏览器在线语音网络不可用，已切换为本地 Whisper 录音，请再点击麦克风开始录音");
      } else {
        const mapped = mapSpeechRecognitionError(event.error);
        if (mapped) setError(mapped);
      }
      recognitionRef.current = null;
      clearTimer();
      interimTextRef.current = "";
      setInterimText("");
      setRecording(false);
    };

    recognition.onend = () => {
      const pendingInterim = normalizeVoiceTranscript(interimTextRef.current);
      interimTextRef.current = "";
      recognitionRef.current = null;
      clearTimer();
      setInterimText("");
      if (pendingInterim) {
        onTranscriptRef.current(pendingInterim);
      }
      setRecording(false);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setRecording(true);
      setElapsedSec(0);
      timerRef.current = setInterval(() => {
        setElapsedSec((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      recognitionRef.current = null;
      setRecording(false);
      setError(`启动语音识别失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [language, clearTimer]);

  const startLocalRecording = useCallback(async () => {
    if (!mediaRecorderSupported) {
      setError("当前浏览器不支持录音接口（MediaRecorder）");
      return;
    }
    setError(null);
    setInterimText("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType = pickRecorderMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        clearTimer();
        stopMediaTracks();
        recorderRef.current = null;
        if (!mountedRef.current) {
          chunksRef.current = [];
          return;
        }
        setRecording(false);

        const audioBlob = new Blob(chunksRef.current, {
          type: mimeType || recorder.mimeType || "audio/webm",
        });
        chunksRef.current = [];
        if (audioBlob.size === 0) {
          setError("未录到有效音频");
          return;
        }

        setTranscribing(true);
        try {
          const params = new URLSearchParams({ lang: language });
          const resp = await fetch(`/api/gateway/transcribe?${params.toString()}`, {
            method: "POST",
            headers: {
              "Content-Type": audioBlob.type || "audio/webm",
            },
            body: audioBlob,
          });
          const data = (await resp.json().catch(() => ({}))) as { text?: string; error?: string };
          if (!mountedRef.current) return;
          if (!resp.ok) {
            throw new Error(data.error || `本地转写失败（HTTP ${resp.status}）`);
          }
          const transcript = normalizeVoiceTranscript(data.text ?? "");
          if (transcript) {
            onTranscriptRef.current(transcript);
          } else {
            setError("未识别出有效文字，请靠近麦克风重试");
          }
        } catch (err) {
          if (mountedRef.current) {
            setError(err instanceof Error ? err.message : String(err));
          }
        } finally {
          if (mountedRef.current) {
            setTranscribing(false);
          }
        }
      };

      recorder.start(250);
      setRecording(true);
      setElapsedSec(0);
      let elapsed = 0;
      timerRef.current = setInterval(() => {
        elapsed += 1;
        setElapsedSec(elapsed);
        if (elapsed >= MAX_LOCAL_RECORDING_SECONDS && recorder.state !== "inactive") {
          recorder.stop();
        }
      }, 1000);
    } catch (err) {
      stopMediaTracks();
      setRecording(false);
      setError(
        err instanceof Error && err.name === "NotAllowedError"
          ? "麦克风权限被拒绝，请在浏览器地址栏允许麦克风访问"
          : `无法访问麦克风：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }, [mediaRecorderSupported, language, clearTimer, stopMediaTracks]);

  const toggle = useCallback(() => {
    if (disabled || transcribing) return;
    if (recording) {
      stop();
      return;
    }
    if (mode === "browser" && browserSupported) {
      startBrowserRecognition();
    } else if (localAvailable) {
      void startLocalRecording();
    } else if (browserSupported) {
      startBrowserRecognition();
    } else {
      setError("当前环境不支持语音录入（浏览器缺少 SpeechRecognition 且本地未检测到 Whisper）");
    }
  }, [
    disabled,
    transcribing,
    recording,
    stop,
    mode,
    browserSupported,
    localAvailable,
    startBrowserRecognition,
    startLocalRecording,
  ]);

  const toggleLanguage = useCallback(() => {
    setLanguage((prev) => (prev === "zh-CN" ? "en-US" : "zh-CN"));
  }, []);

  const toggleMode = useCallback(() => {
    if (recording || transcribing) return;
    setError(null);
    setMode((prev) => {
      let next = prev;
      if (prev === "browser" && localAvailable) next = "local";
      else if (prev === "local" && browserSupported) next = "browser";
      if (next !== prev) writeStoredVoiceMode(next);
      return next;
    });
  }, [recording, transcribing, localAvailable, browserSupported]);

  return {
    supported: browserSupported || localAvailable,
    browserSupported,
    localAvailable,
    localBackend: localStt.backend,
    mode,
    language,
    recording,
    transcribing,
    interimText,
    elapsedSec,
    error,
    clearError: () => setError(null),
    toggle,
    stop,
    toggleLanguage,
    toggleMode,
  };
}
