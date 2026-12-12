import { useEffect, useRef, useState } from "react";

const MIN_DEBOUNCE_MS = 16;
const MAX_WAIT_MS = 1200;
const TIME_CONSUMING_RATE = 2;

export function closeUnbalancedFences(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let openFence: { char: "`" | "~"; length: number } | null = null;

  for (const line of lines) {
    if (!openFence) {
      const openMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
      if (openMatch) {
        const seq = openMatch[1];
        openFence = { char: seq[0] as "`" | "~", length: seq.length };
      }
    } else {
      const trimmed = line.trim();
      if (
        trimmed.length >= openFence.length &&
        trimmed.split("").every((ch) => ch === openFence!.char)
      ) {
        openFence = null;
      }
    }
  }

  if (!openFence) return markdown;
  return `${markdown}\n${openFence.char.repeat(openFence.length)}`;
}

export function repairStreamingTailMarkdown(markdown: string): string {
  const fenceClosed = closeUnbalancedFences(markdown);
  if (fenceClosed !== markdown) {
    return fenceClosed;
  }

  const lines = fenceClosed.split("\n");
  const lastIdx = lines.length - 1;
  if (lastIdx < 0) return fenceClosed;

  let tail = lines[lastIdx];
  if (!tail || /^\s*$/.test(tail)) return fenceClosed;

  // Close unclosed inline code backtick on the streaming tail line
  const singleBackticks = tail.match(/(?<!`)`(?!`)/g);
  if (singleBackticks && singleBackticks.length % 2 === 1) {
    tail = `${tail}\``;
  }

  // Close unclosed bold **... on the streaming tail line (ignoring inside backticks)
  const withoutInlineCode = tail.replace(/`[^`]*`/g, "");
  const boldTokens = withoutInlineCode.match(/\*\*/g);
  if (boldTokens && boldTokens.length % 2 === 1 && !/\*\*\s*$/.test(withoutInlineCode)) {
    tail = `${tail}**`;
  }

  if (tail === lines[lastIdx]) return fenceClosed;
  lines[lastIdx] = tail;
  return lines.join("\n");
}

interface RenderSyncSnapshot {
  rendered: string;
  lastCommittedAt: number;
}

export function useThrottleMarkdownRender(
  content: string,
  streaming: boolean,
  debounceMs = MIN_DEBOUNCE_MS,
): string {
  const renderStartRef = useRef(performance.now());
  const nextAllowedAtRef = useRef(0);
  const latestContentRef = useRef(content);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [snapshot, setSnapshot] = useState<RenderSyncSnapshot>(() => ({
    rendered: content,
    lastCommittedAt: performance.now(),
  }));

  latestContentRef.current = content;

  useEffect(() => {
    const now = performance.now();
    const elapsed = Math.max(0, now - renderStartRef.current);
    const adaptiveWait = Math.min(
      MAX_WAIT_MS,
      Math.max(debounceMs, elapsed * TIME_CONSUMING_RATE),
    );
    nextAllowedAtRef.current = now + adaptiveWait;
  }, [snapshot.rendered, debounceMs]);

  useEffect(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (!streaming) {
      setSnapshot((prev) =>
        prev.rendered === content
          ? prev
          : { rendered: content, lastCommittedAt: performance.now() },
      );
      return;
    }

    const commitLatest = () => {
      timerRef.current = null;
      const latest = latestContentRef.current;
      renderStartRef.current = performance.now();
      setSnapshot((prev) =>
        prev.rendered === latest
          ? prev
          : { rendered: latest, lastCommittedAt: renderStartRef.current },
      );
    };

    const isContentReset =
      content.length < snapshot.rendered.length ||
      (snapshot.rendered.length > 0 && !content.startsWith(snapshot.rendered));
    if (isContentReset) {
      commitLatest();
      return;
    }

    const remainingThrottle = nextAllowedAtRef.current - performance.now();
    const delay = Math.max(debounceMs, remainingThrottle);
    timerRef.current = setTimeout(commitLatest, delay);

    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [content, streaming, debounceMs, snapshot.rendered]);

  if (!streaming) {
    return content;
  }
  const activeText =
    content.length < snapshot.rendered.length ||
    (snapshot.rendered.length > 0 && !content.startsWith(snapshot.rendered))
      ? content
      : snapshot.rendered;
  return repairStreamingTailMarkdown(activeText);
}
