import { useEffect, useRef, useState } from "react";

const MAX_WAIT_MS = 2000;
const TIME_CONSUMING_RATE = 2;

export function closeUnbalancedFences(markdown: string): string {
  const matches = markdown.match(/^[ \t]*```/gm);
  if (!matches || matches.length % 2 === 0) {
    return markdown;
  }
  return `${markdown}\n\`\`\``;
}

export function useThrottleMarkdownRender(content: string, streaming: boolean): string {
  const renderStartRef = useRef(performance.now());
  const nextAllowedAtRef = useRef(0);
  const [throttled, setThrottled] = useState(content);

  useEffect(() => {
    const now = performance.now();
    const elapsed = Math.max(0, now - renderStartRef.current);
    nextAllowedAtRef.current = now + Math.min(MAX_WAIT_MS, elapsed * TIME_CONSUMING_RATE);
  }, [throttled]);

  useEffect(() => {
    if (!streaming) {
      setThrottled(content);
      return;
    }

    const flush = () => {
      renderStartRef.current = performance.now();
      setThrottled(content);
    };

    const delay = nextAllowedAtRef.current - performance.now();
    if (delay <= 0) {
      flush();
      return;
    }

    const timer = setTimeout(flush, delay);
    return () => clearTimeout(timer);
  }, [content, streaming]);

  return streaming ? closeUnbalancedFences(throttled) : content;
}
