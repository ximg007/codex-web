export const MAX_STT_AUDIO_BYTES: number;

export function audioExtensionForContentType(contentType: string): string | null;
export function normalizeSttLanguage(language: string | null | undefined): string | null;

export interface SttStatus {
  available: boolean;
  backend: string | null;
  model: string | null;
  maxBytes: number;
}

export interface SttTranscriptionResult {
  text: string;
  backend: string | null;
  model: string | null;
  durationMs: number;
}

export class SttService {
  constructor(options?: {
    whichFn?: (binary: string) => string | null;
    runFileFn?: (
      cmd: string,
      args: string[],
      options?: Record<string, unknown>,
    ) => Promise<{ stdout: string; stderr: string }>;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
  });
  getStatus(): SttStatus;
  transcribe(
    audioBuffer: Buffer,
    options?: { contentType?: string; language?: string | null },
  ): Promise<SttTranscriptionResult>;
}
