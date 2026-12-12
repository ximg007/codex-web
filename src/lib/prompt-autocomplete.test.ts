import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deriveContextualNextPrompts,
  extractComposerContextFromThread,
  extractNextCompletionChunk,
  readLocalAcceptedPrompts,
  recordAcceptedPrompt,
  resolvePromptAutocomplete,
  type PromptCorpusEntry,
} from "./prompt-autocomplete";
import {
  makeCommandExecutionItem,
  makeTextInput,
  makeUserMessageItem,
} from "@/test/fixtures";

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

describe("prompt-autocomplete", () => {
  beforeEach(() => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    Object.defineProperty(window, "localStorage", {
      value: storage,
      configurable: true,
    });
  });

  it("ranks upstream prediction ahead of contextual next-step when input is empty", () => {
    const candidates = resolvePromptAutocomplete({
      text: "",
      cursorPos: 0,
      enabled: true,
      turnActive: false,
      isComposing: false,
      hasActiveTrigger: false,
      isShellMode: false,
      dismissedText: null,
      cwd: "/repo/app",
      predictionText: "运行完整构建并重启服务验证",
      turnContext: {
        hasFailedCommand: true,
        failedCommandLabel: "npm test",
        hasFileChanges: true,
        hasSuccessfulTestsAfterChanges: false,
        hasActivePlan: false,
        lastTurnFailed: false,
      },
      corpus: [],
    });

    expect(candidates.length).toBeGreaterThanOrEqual(2);
    expect(candidates[0].source).toBe("prediction");
    expect(candidates[0].suffix).toBe("运行完整构建并重启服务验证");
    expect(candidates[1].source).toBe("context");
  });

  it("derives grounded contextual next-step prompts when upstream prediction is absent", () => {
    const failedCmd = deriveContextualNextPrompts({
      hasFailedCommand: true,
      failedCommandLabel: "npm run typecheck",
      hasFileChanges: false,
      hasSuccessfulTestsAfterChanges: false,
      hasActivePlan: false,
      lastTurnFailed: false,
    });
    expect(failedCmd[0]?.text).toContain("npm run typecheck");

    const editedFiles = deriveContextualNextPrompts({
      hasFailedCommand: false,
      failedCommandLabel: null,
      hasFileChanges: true,
      hasSuccessfulTestsAfterChanges: false,
      hasActivePlan: false,
      lastTurnFailed: false,
    });
    expect(editedFiles[0]?.text).toContain("单元测试");
  });

  it("hides empty-input next-step suggestions while turnActive is true, but still completes typed prefixes", () => {
    const corpus: PromptCorpusEntry[] = [
      {
        text: "顺便补充边界测试用例",
        count: 3,
        lastUsedAt: Date.now(),
        cwd: "/repo/app",
        source: "history",
      },
    ];
    const emptyActive = resolvePromptAutocomplete({
      text: "",
      cursorPos: 0,
      enabled: true,
      turnActive: true,
      isComposing: false,
      hasActiveTrigger: false,
      isShellMode: false,
      dismissedText: null,
      cwd: "/repo/app",
      predictionText: "Should not show while running",
      corpus,
    });
    expect(emptyActive).toEqual([]);

    const typedActive = resolvePromptAutocomplete({
      text: "顺便补充",
      cursorPos: 4,
      enabled: true,
      turnActive: true,
      isComposing: false,
      hasActiveTrigger: false,
      isShellMode: false,
      dismissedText: null,
      cwd: "/repo/app",
      predictionText: null,
      corpus,
    });
    expect(typedActive[0]?.suffix).toBe("边界测试用例");
  });

  it("respects CJK 1-char / ASCII 2-char minimum, preserves user casing, and boosts same-cwd frecency", () => {
    const now = Date.now();
    const corpus: PromptCorpusEntry[] = [
      {
        text: "Run full typecheck and unit tests",
        count: 1,
        lastUsedAt: now - 5000,
        cwd: "/repo/other",
        source: "history",
      },
      {
        text: "Run vitest and verify contract on gateway",
        count: 2,
        lastUsedAt: now - 1000,
        cwd: "/repo/app",
        source: "history",
      },
      {
        text: "帮我用 superpowers 技能严格验证",
        count: 2,
        lastUsedAt: now,
        cwd: "/repo/app",
        source: "history",
      },
    ];

    // 1 ASCII char does not trigger noise
    expect(
      resolvePromptAutocomplete({
        text: "r",
        cursorPos: 1,
        enabled: true,
        turnActive: false,
        isComposing: false,
        hasActiveTrigger: false,
        isShellMode: false,
        dismissedText: null,
        cwd: "/repo/app",
        corpus,
      }),
    ).toEqual([]);

    // 2 ASCII chars match case-insensitively and preserve user's typed casing
    const asciiHits = resolvePromptAutocomplete({
      text: "run ",
      cursorPos: 4,
      enabled: true,
      turnActive: false,
      isComposing: false,
      hasActiveTrigger: false,
      isShellMode: false,
      dismissedText: null,
      cwd: "/repo/app",
      corpus,
    });
    expect(asciiHits[0]?.fullText).toBe("run vitest and verify contract on gateway");
    expect(asciiHits[0]?.suffix).toBe("vitest and verify contract on gateway");

    // 1 CJK char matches immediately
    const cjkHits = resolvePromptAutocomplete({
      text: "帮",
      cursorPos: 1,
      enabled: true,
      turnActive: false,
      isComposing: false,
      hasActiveTrigger: false,
      isShellMode: false,
      dismissedText: null,
      cwd: "/repo/app",
      corpus,
    });
    expect(cjkHits[0]?.suffix).toBe("我用 superpowers 技能严格验证");
  });

  it("supports multi-sentence clause-tail completion after punctuation or newline", () => {
    const corpus: PromptCorpusEntry[] = [
      {
        text: "运行完整类型检查与单元测试",
        count: 3,
        lastUsedAt: Date.now(),
        cwd: "/repo/app",
        source: "history",
      },
    ];
    const text = "先修复 ChatComposer 的焦点问题。运行完整";
    const hits = resolvePromptAutocomplete({
      text,
      cursorPos: text.length,
      enabled: true,
      turnActive: false,
      isComposing: false,
      hasActiveTrigger: false,
      isShellMode: false,
      dismissedText: null,
      cwd: "/repo/app",
      corpus,
    });
    expect(hits[0]?.suffix).toBe("类型检查与单元测试");
    expect(hits[0]?.fullText).toBe("先修复 ChatComposer 的焦点问题。运行完整类型检查与单元测试");
  });

  it("enforces strict safety guards for caret mid-text, IME composition, popovers, shell mode, dismiss, and secrets", () => {
    const base = {
      text: "帮我优化",
      cursorPos: 4,
      enabled: true,
      turnActive: false,
      isComposing: false,
      hasActiveTrigger: false,
      isShellMode: false,
      dismissedText: null,
      cwd: "/repo/app",
      corpus: [
        {
          text: "帮我优化输入栏补全",
          count: 2,
          lastUsedAt: Date.now(),
          cwd: "/repo/app",
          source: "history" as const,
        },
      ],
    };

    expect(resolvePromptAutocomplete({ ...base, cursorPos: 2 })).toEqual([]);
    expect(resolvePromptAutocomplete({ ...base, isComposing: true })).toEqual([]);
    expect(resolvePromptAutocomplete({ ...base, hasActiveTrigger: true })).toEqual([]);
    expect(resolvePromptAutocomplete({ ...base, isShellMode: true })).toEqual([]);
    expect(resolvePromptAutocomplete({ ...base, dismissedText: "帮我优化" })).toEqual([]);
    expect(resolvePromptAutocomplete({ ...base, enabled: false })).toEqual([]);
    expect(
      resolvePromptAutocomplete({
        ...base,
        text: "api_key=sk-1234",
        cursorPos: 15,
        corpus: [
          {
            text: "api_key=sk-1234567890",
            count: 5,
            lastUsedAt: Date.now(),
            source: "history",
          },
        ],
      }),
    ).toEqual([]);
  });

  it("extracts natural CJK and English chunks for partial Alt+Right acceptance", () => {
    expect(extractNextCompletionChunk(" unit tests for composer")).toBe(" unit");
    expect(extractNextCompletionChunk("src/components/ChatComposer.tsx")).toBe("src/");
    expect(extractNextCompletionChunk("单元测试，然后重跑验证。")).toBe("单元测试，");
    expect(extractNextCompletionChunk("检查所有组件是否存在类型漂移问题")).toBe("检查所有组件");
    expect(extractNextCompletionChunk("")).toBe("");
  });

  it("persists local accepted prompts with frecency counts and blocks secrets", () => {
    recordAcceptedPrompt("请审查当前修改并运行测试", "/repo/app");
    recordAcceptedPrompt("请审查当前修改并运行测试", "/repo/app");
    recordAcceptedPrompt("设置 token=sk-supersecret1234567890", "/repo/app");

    const stored = readLocalAcceptedPrompts();
    expect(stored).toHaveLength(1);
    expect(stored[0].text).toBe("请审查当前修改并运行测试");
    expect(stored[0].count).toBe(2);
    expect(stored[0].cwd).toBe("/repo/app");
  });

  it("extracts scrubbed recent user prompts and latest-turn failure signals from thread items", () => {
    const items = [
      makeUserMessageItem({
        id: "u1",
        content: [makeTextInput("设置 api_key=sk-shouldneverappear123456")],
      }),
      makeUserMessageItem({
        id: "u2",
        content: [makeTextInput("帮我重构 ChatComposer 的键盘处理")],
      }),
      makeCommandExecutionItem({
        id: "cmd1",
        command: "npm run typecheck",
        status: "failed",
        exitCode: 2,
      }),
    ];

    const extracted = extractComposerContextFromThread(items, null, true);
    expect(extracted.recentUserPrompts).toEqual(["帮我重构 ChatComposer 的键盘处理"]);
    expect(extracted.turnContext.hasFailedCommand).toBe(true);
    expect(extracted.turnContext.failedCommandLabel).toBe("npm run typecheck");
    expect(extracted.turnContext.lastTurnFailed).toBe(true);
  });

  it("strips polite Chinese wrappers, completes thread identifiers, and merges progressive AI continuations", () => {
    // Polite wrapper "麻烦帮我排查" matches history/template starting with "排查"
    const politeHits = resolvePromptAutocomplete({
      text: "麻烦帮我排查",
      cursorPos: 6,
      enabled: true,
      turnActive: false,
      isComposing: false,
      hasActiveTrigger: false,
      isShellMode: false,
      dismissedText: null,
      cwd: "/repo/app",
      corpus: [],
    });
    expect(politeHits.length).toBeGreaterThan(0);
    expect(politeHits[0].fullText.startsWith("麻烦帮我排查")).toBe(true);

    // Thread identifier completion
    const identHits = resolvePromptAutocomplete({
      text: "帮我检查 ChatC",
      cursorPos: 10,
      enabled: true,
      turnActive: false,
      isComposing: false,
      hasActiveTrigger: false,
      isShellMode: false,
      dismissedText: null,
      cwd: "/repo/app",
      turnContext: {
        hasFailedCommand: false,
        failedCommandLabel: null,
        hasFileChanges: false,
        hasSuccessfulTestsAfterChanges: false,
        hasActivePlan: false,
        lastTurnFailed: false,
        threadIdentifiers: ["src/components/ChatComposer.tsx", "ChatComposer.tsx"],
      },
      corpus: [],
    });
    expect(identHits[0]?.suffix).toBe("omposer.tsx");

    // Progressive AI overlap trims already-typed characters without flicker
    const aiHits = resolvePromptAutocomplete({
      text: "把购物车接口改成异步",
      cursorPos: 10,
      enabled: true,
      turnActive: false,
      isComposing: false,
      hasActiveTrigger: false,
      isShellMode: false,
      dismissedText: null,
      cwd: "/repo/app",
      aiSuggestion: {
        prefix: "把购物车接口改成",
        suffix: "异步队列并处理幂等性",
      },
      corpus: [],
    });
    expect(aiHits[0]?.source).toBe("ai");
    expect(aiHits[0]?.suffix).toBe("队列并处理幂等性");

    // Idle empty box always offers a useful starter even when upstream prediction is null
    const emptyHits = resolvePromptAutocomplete({
      text: "",
      cursorPos: 0,
      enabled: true,
      turnActive: false,
      isComposing: false,
      hasActiveTrigger: false,
      isShellMode: false,
      dismissedText: null,
      cwd: "/repo/app",
      predictionText: null,
      corpus: [],
    });
    expect(emptyHits.length).toBeGreaterThan(0);
    expect(emptyHits[0]?.suffix.length).toBeGreaterThan(4);
  });
});
