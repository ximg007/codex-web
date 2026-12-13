import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeAutocompleteEnabled } from "@/lib/prompt-autocomplete";
import { usePromptAutocomplete, type UsePromptAutocompleteOptions } from "./usePromptAutocomplete";

interface PendingCompletion {
  prefix: string;
  signal: AbortSignal;
  resolve: (suffix: string) => void;
}

function stubGateway(): PendingCompletion[] {
  const completions: PendingCompletion[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (String(url).startsWith("/api/gateway/prompt-complete")) {
        const body = JSON.parse(String(init?.body)) as { prefix: string };
        const signal = init!.signal!;
        return new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
          completions.push({
            prefix: body.prefix,
            signal,
            resolve: (suffix) => resolve({ ok: true, json: async () => ({ suffix }) }),
          });
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({ entries: [] }) });
    }),
  );
  return completions;
}

const options = (text: string): UsePromptAutocompleteOptions => ({
  text,
  cursorPos: text.length,
  cwd: "/repo",
  turnActive: false,
  isComposing: false,
  hasActiveTrigger: false,
  isShellMode: false,
});

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("usePromptAutocomplete AI continuation", () => {
  beforeEach(() => {
    localStorage.clear();
    writeAutocompleteEnabled(true);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the in-flight request while the user types along its prefix", async () => {
    const completions = stubGateway();
    const { result, rerender } = renderHook((props: UsePromptAutocompleteOptions) => usePromptAutocomplete(props), {
      initialProps: options("优化输入栏的渲染"),
    });
    await advance(600);
    expect(completions.map((c) => c.prefix)).toEqual(["优化输入栏的渲染"]);

    rerender(options("优化输入栏的渲染性能"));
    await advance(600);
    expect(completions).toHaveLength(1);
    expect(completions[0].signal.aborted).toBe(false);
    expect(result.current.aiLoading).toBe(true);

    await act(async () => {
      completions[0].resolve("性能并减少重绘");
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.candidates.find((c) => c.source === "ai")?.suffix).toBe("并减少重绘");
    expect(result.current.aiLoading).toBe(false);

    // The merged continuation covers the current text: no new request.
    await advance(600);
    expect(completions).toHaveLength(1);
  });

  it("aborts and re-requests when the text diverges from the in-flight prefix", async () => {
    const completions = stubGateway();
    const { rerender } = renderHook((props: UsePromptAutocompleteOptions) => usePromptAutocomplete(props), {
      initialProps: options("优化输入栏的渲染"),
    });
    await advance(600);
    expect(completions).toHaveLength(1);

    rerender(options("优化输入栏"));
    expect(completions[0].signal.aborted).toBe(true);
    await advance(600);
    expect(completions.map((c) => c.prefix)).toEqual(["优化输入栏的渲染", "优化输入栏"]);
  });

  it("re-requests for the current text when the late reply no longer fits", async () => {
    const completions = stubGateway();
    const { result, rerender } = renderHook((props: UsePromptAutocompleteOptions) => usePromptAutocomplete(props), {
      initialProps: options("优化输入栏的渲染"),
    });
    await advance(600);
    rerender(options("优化输入栏的渲染速度"));

    await act(async () => {
      completions[0].resolve("性能并减少重绘");
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.candidates.some((c) => c.source === "ai")).toBe(false);
    await advance(600);
    expect(completions.map((c) => c.prefix)).toEqual(["优化输入栏的渲染", "优化输入栏的渲染速度"]);
  });
});
