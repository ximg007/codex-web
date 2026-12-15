import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  extractNextCompletionChunk,
  isSensitivePromptText,
  readAutocompleteEnabled,
  readLocalAcceptedPrompts,
  recordAcceptedPrompt,
  resolvePromptAutocomplete,
  writeAutocompleteEnabled,
  type AiInlineSuggestion,
  type PromptCorpusEntry,
  type PromptSuggestionCandidate,
  type PromptTurnContext,
} from "@/lib/prompt-autocomplete";

export interface UsePromptAutocompleteOptions {
  text: string;
  cursorPos: number;
  cwd: string;
  turnActive: boolean;
  isComposing: boolean;
  hasActiveTrigger: boolean;
  isShellMode: boolean;
  predictionText?: string | null;
  turnContext?: PromptTurnContext | null;
  recentUserPrompts?: string[];
}

interface UndoSnapshot {
  previousText: string;
  acceptedText: string;
}

interface ServerSuggestPayload {
  entries?: Array<{
    text?: unknown;
    count?: unknown;
    lastUsedAt?: unknown;
    cwd?: unknown;
    source?: unknown;
  }>;
}

export function usePromptAutocomplete({
  text,
  cursorPos,
  cwd,
  turnActive,
  isComposing,
  hasActiveTrigger,
  isShellMode,
  predictionText = null,
  turnContext = null,
  recentUserPrompts = [],
}: UsePromptAutocompleteOptions) {
  const [enabled, setEnabled] = useState<boolean>(() => readAutocompleteEnabled());
  const [serverCorpus, setServerCorpus] = useState<PromptCorpusEntry[]>([]);
  const [localRevision, setLocalRevision] = useState(0);
  const [dismissedText, setDismissedText] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [aiSuggestion, setAiSuggestion] = useState<AiInlineSuggestion | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const undoSnapshotRef = useRef<UndoSnapshot | null>(null);
  // The Magpie continuation request currently in flight. It is kept alive
  // while the user keeps typing along its prefix: the reply still applies as a
  // progressive continuation, and the model takes ~3.5s, so aborting on every
  // keystroke meant a steady typist never saw a suggestion.
  const aiInflightRef = useRef<{ prefix: string; controller: AbortController } | null>(null);
  const [aiInflightPrefix, setAiInflightPrefix] = useState<string | null>(null);
  // Debounce timer for the next continuation request (null when none is due).
  const aiTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const toggleEnabled = useCallback(() => {
    setEnabled((prev) => {
      const next = !prev;
      writeAutocompleteEnabled(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!enabled || typeof fetch !== "function") return;
    const controller = new AbortController();
    const query = new URLSearchParams({ limit: "150" });
    if (cwd) query.set("cwd", cwd);

    fetch(`/api/gateway/prompt-suggestions?${query.toString()}`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: ServerSuggestPayload | null) => {
        if (controller.signal.aborted || !payload || !Array.isArray(payload.entries)) return;
        const parsed: PromptCorpusEntry[] = [];
        for (const item of payload.entries) {
          if (typeof item?.text !== "string" || !item.text.trim()) continue;
          parsed.push({
            text: item.text,
            count: typeof item.count === "number" ? item.count : 1,
            lastUsedAt: typeof item.lastUsedAt === "number" ? item.lastUsedAt : 0,
            cwd: typeof item.cwd === "string" ? item.cwd : null,
            source: item.source === "episode" ? "episode" : "history",
          });
        }
        setServerCorpus(parsed);
      })
      .catch(() => {
        // Offline or test environment without gateway server; local/thread/template sources still work.
      });

    return () => {
      controller.abort();
    };
  }, [cwd, enabled]);

  useEffect(() => {
    setActiveIndex(0);
    setDismissedText((prev) => (prev === text ? prev : null));
    setAiSuggestion((prev) => {
      if (!prev) return null;
      if (text === prev.prefix) return prev;
      if (
        prev.prefix &&
        text.startsWith(prev.prefix) &&
        prev.suffix.toLowerCase().startsWith(text.slice(prev.prefix.length).toLowerCase()) &&
        prev.suffix.length > text.slice(prev.prefix.length).length
      ) {
        return prev;
      }
      return null;
    });
  }, [text]);

  const mergedCorpus = useMemo<PromptCorpusEntry[]>(() => {
    const now = Date.now();
    const threadEntries: PromptCorpusEntry[] = recentUserPrompts
      .filter((entry) => typeof entry === "string" && entry.trim().length >= 4)
      .map((entry, idx) => ({
        text: entry.trim(),
        count: 1,
        lastUsedAt: now - idx * 60_000,
        cwd: cwd || null,
        source: "thread",
      }));
    const localEntries = readLocalAcceptedPrompts();
    return [...threadEntries, ...localEntries, ...serverCorpus];
    // localRevision is not read here, but it is the refresh signal for localStorage-backed
    // accepted prompts (bumped after prompt accept/send), so it must stay in the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recentUserPrompts, cwd, serverCorpus, localRevision]);

  const candidates = useMemo<PromptSuggestionCandidate[]>(
    () =>
      resolvePromptAutocomplete({
        text,
        cursorPos,
        enabled,
        turnActive,
        isComposing,
        hasActiveTrigger,
        isShellMode,
        dismissedText,
        cwd,
        predictionText,
        turnContext,
        corpus: mergedCorpus,
        aiSuggestion,
      }),
    [
      text,
      cursorPos,
      enabled,
      turnActive,
      isComposing,
      hasActiveTrigger,
      isShellMode,
      dismissedText,
      cwd,
      predictionText,
      turnContext,
      mergedCorpus,
      aiSuggestion,
    ],
  );

  // Tier-2 Magpie AI continuation when user pauses on a novel prompt without exact history hit
  const hasStrongLocalMatch = candidates.some(
    (cand) =>
      cand.source === "prediction" ||
      cand.source === "history" ||
      cand.source === "thread" ||
      cand.source === "ai",
  );

  useEffect(
    () => () => {
      aiInflightRef.current?.controller.abort();
      aiInflightRef.current = null;
    },
    [],
  );

  useEffect(() => {
    const trimmed = text.trim();
    const hasCjk = /[\u3400-\u9fff\uf900-\ufaff]/.test(trimmed);
    const meetsAiThreshold = hasCjk ? trimmed.length >= 3 : trimmed.length >= 6;
    const eligible = !(
      !enabled ||
      isComposing ||
      hasActiveTrigger ||
      isShellMode ||
      cursorPos < text.length ||
      dismissedText === text ||
      !meetsAiThreshold ||
      hasStrongLocalMatch ||
      isSensitivePromptText(text) ||
      typeof fetch !== "function"
    );

    const inflight = aiInflightRef.current;
    if (inflight) {
      if (eligible && text.startsWith(inflight.prefix)) return;
      inflight.controller.abort();
      aiInflightRef.current = null;
      setAiInflightPrefix(null);
      setAiLoading(false);
    }
    if (!eligible) {
      setAiLoading(false);
      return;
    }

    const timer = setTimeout(() => {
      aiTimerRef.current = null;
      const prefix = text;
      const controller = new AbortController();
      aiInflightRef.current = { prefix, controller };
      setAiInflightPrefix(prefix);
      setAiLoading(true);
      fetch("/api/gateway/prompt-complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prefix: text,
          cwd: cwd || null,
          contextSummary: turnContext?.lastAssistantSnippet || "",
        }),
        signal: controller.signal,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((payload: { suffix?: unknown } | null) => {
          if (controller.signal.aborted) return;
          const suffix = typeof payload?.suffix === "string" ? payload.suffix : "";
          if (suffix) {
            setAiSuggestion({ prefix, suffix });
          }
        })
        .catch(() => {
          // Gracefully degrade to Tier-1 local suggestions
        })
        .finally(() => {
          if (aiInflightRef.current?.controller !== controller) return;
          aiInflightRef.current = null;
          // Re-runs this effect: if the reply no longer fits the current text,
          // a fresh request is scheduled for it.
          setAiInflightPrefix(null);
          setAiLoading(false);
        });
    }, 550);

    aiTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (aiTimerRef.current === timer) aiTimerRef.current = null;
    };
  }, [
    text,
    cursorPos,
    cwd,
    enabled,
    isComposing,
    hasActiveTrigger,
    isShellMode,
    dismissedText,
    hasStrongLocalMatch,
    turnContext?.lastAssistantSnippet,
    aiInflightPrefix,
  ]);

  const safeIndex = candidates.length > 0 ? activeIndex % candidates.length : 0;
  const activeCandidate = candidates[safeIndex] ?? null;

  const acceptFull = useCallback(() => {
    if (!activeCandidate) return null;
    const nextText = activeCandidate.fullText;
    undoSnapshotRef.current = {
      previousText: text,
      acceptedText: nextText,
    };
    // Accepting is not sending: chained Tabs would otherwise store every
    // half-written step as a prompt. notifySent records what is sent.
    return {
      nextText,
      nextCursor: nextText.length,
      source: activeCandidate.source,
    };
  }, [activeCandidate, text]);

  const acceptChunk = useCallback(() => {
    if (!activeCandidate) return null;
    const chunk = extractNextCompletionChunk(activeCandidate.suffix);
    if (!chunk) return null;
    const nextText = `${text}${chunk}`;
    undoSnapshotRef.current = {
      previousText: text,
      acceptedText: nextText,
    };
    return {
      nextText,
      nextCursor: nextText.length,
      completedAll: chunk === activeCandidate.suffix,
      source: activeCandidate.source,
    };
  }, [activeCandidate, text]);

  const undoLastAccept = useCallback((currentText: string) => {
    const snapshot = undoSnapshotRef.current;
    if (!snapshot || currentText !== snapshot.acceptedText) return null;
    undoSnapshotRef.current = null;
    return {
      nextText: snapshot.previousText,
      nextCursor: snapshot.previousText.length,
    };
  }, []);

  const cycleNext = useCallback(() => {
    if (candidates.length <= 1) return;
    setActiveIndex((idx) => (idx + 1) % candidates.length);
  }, [candidates.length]);

  const cyclePrev = useCallback(() => {
    if (candidates.length <= 1) return;
    setActiveIndex((idx) => (idx - 1 + candidates.length) % candidates.length);
  }, [candidates.length]);

  const dismiss = useCallback(() => {
    setDismissedText(text);
  }, [text]);

  /** True while a continuation is scheduled or in flight (read at key time). */
  const isAiPending = useCallback(
    () => aiTimerRef.current !== null || aiInflightRef.current !== null,
    [],
  );

  const notifySent = useCallback(
    (sentText: string) => {
      undoSnapshotRef.current = null;
      recordAcceptedPrompt(sentText, cwd);
      setLocalRevision((rev) => rev + 1);
    },
    [cwd],
  );

  return {
    enabled,
    toggleEnabled,
    candidates,
    activeCandidate,
    activeIndex: safeIndex,
    candidateCount: candidates.length,
    aiLoading,
    isAiPending,
    acceptFull,
    acceptChunk,
    undoLastAccept,
    cycleNext,
    cyclePrev,
    dismiss,
    notifySent,
  };
}
