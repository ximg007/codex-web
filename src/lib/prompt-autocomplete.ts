import type { ThreadItem, TurnPlanStep } from "@/lib/types";

export type PromptSuggestionSource =
  | "prediction"
  | "ai"
  | "context"
  | "history"
  | "thread"
  | "template";

export interface PromptCorpusEntry {
  text: string;
  count: number;
  lastUsedAt: number;
  cwd?: string | null;
  source: "history" | "episode" | "thread" | "local" | "template";
}

export interface PromptTurnContext {
  hasFailedCommand: boolean;
  failedCommandLabel: string | null;
  hasFileChanges: boolean;
  hasSuccessfulTestsAfterChanges: boolean;
  hasActivePlan: boolean;
  lastTurnFailed: boolean;
  hasAssistantReply?: boolean;
  lastAssistantSnippet?: string | null;
  threadIdentifiers?: string[];
}

export interface PromptSuggestionCandidate {
  id: string;
  fullText: string;
  suffix: string;
  source: PromptSuggestionSource;
  sourceLabel: string;
  score: number;
}

export interface AiInlineSuggestion {
  prefix: string;
  suffix: string;
}

export interface ResolvePromptAutocompleteInput {
  text: string;
  cursorPos: number;
  enabled: boolean;
  turnActive: boolean;
  isComposing: boolean;
  hasActiveTrigger: boolean;
  isShellMode: boolean;
  dismissedText: string | null;
  cwd?: string | null;
  predictionText?: string | null;
  turnContext?: PromptTurnContext | null;
  corpus: PromptCorpusEntry[];
  aiSuggestion?: AiInlineSuggestion | null;
  maxCandidates?: number;
}

const LOCAL_ACCEPTED_STORAGE_KEY = "codex-web-prompt-accepted-v1";
const AUTOCOMPLETE_ENABLED_KEY = "codex-web-tab-autocomplete-enabled";
const MAX_LOCAL_ACCEPTED = 60;
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const SENSITIVE_INPUT_RE =
  /\b(?:sk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{4,}|tvly-[A-Za-z0-9_-]{4,}|gh[pousr]_[A-Za-z0-9]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})|(?:api[_-]?key|password|passwd|secret|token)\s*(?:[:=]|为)/i;

export const BUILTIN_PROMPT_TEMPLATES: readonly string[] = [
  "请帮我排查当前问题的根因并给出最小化修复方案。",
  "请先分析现有实现的核心流程与风险点，再动手修改。",
  "帮我优化这个模块的交互体验和代码结构，并补充测试验证。",
  "帮我检查当前未提交的 Git 变更，确认没有遗漏边界或回归。",
  "我想实现一个新功能，先梳理技术方案和验收标准再动手。",
  "写一个完整的单元测试覆盖主流程与边界条件，然后跑通。",
  "分析一下当前报错的根本原因，给出定位证据与修复步骤。",
  "优化当前界面的布局、对比度与响应速度，保持改动聚焦。",
  "修复这个 Bug，先写复现测试再修复并验证全量通过。",
  "查一下这个模块的实现逻辑以及所有调用方。",
  "查看当前项目状态、最近修改和潜在风险点。",
  "检查所有类型定义、单测与生产构建是否全部通过。",
  "怎么用最简洁可靠的方案解决这个问题？先列出权衡。",
  "为什么这里会出现异常？请结合源码直接定位根因。",
  "总结本次改动的核心内容、验证结果以及后续建议。",
  "解释这段代码的设计意图、数据流和关键边界条件。",
  "对比这几种实现方案的复杂度、性能与维护成本。",
  "设计一个简洁可扩展的架构方案，避免过度抽象。",
  "实现这个需求并严格按 TDD 红绿循环完成验证。",
  "测试刚才的新功能，覆盖正常路径、异常输入与边界情况。",
  "补充缺失的回归测试并跑完完整类型检查与构建。",
  "部署并重启本地服务，做真实接口和页面端到端验证。",
  "提交前的最终检查：确认 diff 干净、构建通过、无敏感泄露。",
  "把上述修改应用到项目并运行完整验证门禁。",
  "给我列出按优先级排序的改造清单和验收标准。",
  "先思考后行动，先查明根因再给出最小化修改方案。",
  "排查报错根因并修复，补充回归测试后运行完整验证。",
  "运行完整类型检查、单元测试与构建，确认零回归后汇报结果。",
  "审查当前未提交的 Git 变更，重点检查边界条件、竞态和类型安全。",
  "为刚才的改动补充单元测试并验证通过。",
  "用 superpowers 技能进行严格验证并给出实测证据。",
  "重构这个模块以降低复杂度，保持对外接口和全部测试通过。",
  "梳理当前实现的核心流程、数据流和潜在风险点。",
  "按优先级拆解改造步骤，每一步给出可验证的验收标准。",
  "重启相关本地服务并做真实接口与界面端到端验证。",
  "继续按既定方案推进下一步，并在完成后给出实测证据。",
  "定位并修复当前测试失败的根因，确保全量测试转绿。",
  "Please analyze the root cause first and propose a minimal surgical fix.",
  "Help me debug this issue and add a regression test to verify the fix.",
  "Fix the bug cleanly with a failing test first, then verify the full suite passes.",
  "Explain how this module works, its data flow, and any subtle edge cases.",
  "Add focused unit tests covering happy path and edge cases, then make them pass.",
  "Check typecheck, unit tests, and production build to ensure zero regressions.",
  "Debug why this fails and show concrete evidence from the codebase.",
  "Refactor this module to simplify complexity while keeping all tests green.",
  "Run full typecheck, unit tests, and production build to verify zero regressions.",
  "Review uncommitted git diff for edge cases, race conditions, and security issues.",
  "Investigate the root cause first, then apply the minimal surgical fix with tests.",
  "Write focused unit tests covering happy path and edge cases, then make them pass.",
  "Optimize performance and UX without introducing unnecessary abstractions.",
  "Summarize the changes, verification results, and recommended next steps.",
];

const LEADING_FILLER_RE =
  /^(?:请帮我|麻烦帮我|可以帮我|能否帮我|现在帮我|帮我|请先|请|麻烦|现在|顺便|再|先|给我)\s*/;

export function isSensitivePromptText(text: string): boolean {
  return SENSITIVE_INPUT_RE.test(text);
}

function getBrowserStorage(): Storage | null {
  try {
    const candidate =
      typeof window !== "undefined" && window.localStorage
        ? window.localStorage
        : typeof globalThis !== "undefined"
          ? globalThis.localStorage
          : null;
    if (
      candidate &&
      typeof candidate.getItem === "function" &&
      typeof candidate.setItem === "function"
    ) {
      return candidate;
    }
    return null;
  } catch {
    return null;
  }
}

export function readAutocompleteEnabled(): boolean {
  try {
    const storage = getBrowserStorage();
    if (!storage) return true;
    const raw = storage.getItem(AUTOCOMPLETE_ENABLED_KEY);
    if (raw === null) return true;
    return raw !== "0" && raw !== "false";
  } catch {
    return true;
  }
}

export function writeAutocompleteEnabled(enabled: boolean): void {
  try {
    getBrowserStorage()?.setItem(AUTOCOMPLETE_ENABLED_KEY, enabled ? "1" : "0");
  } catch {
    // localStorage unavailable
  }
}

export function readLocalAcceptedPrompts(): PromptCorpusEntry[] {
  try {
    const storage = getBrowserStorage();
    if (!storage) return [];
    const raw = storage.getItem(LOCAL_ACCEPTED_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is PromptCorpusEntry =>
          Boolean(item) &&
          typeof item.text === "string" &&
          item.text.trim().length >= 4 &&
          !isSensitivePromptText(item.text),
      )
      .slice(0, MAX_LOCAL_ACCEPTED);
  } catch {
    return [];
  }
}

export function recordAcceptedPrompt(rawText: string, cwd?: string | null): void {
  const text = rawText.trim().replace(/\s+/g, " ");
  if (text.length < 4 || text.length > 240) return;
  if (text.startsWith("/") || text.startsWith("!")) return;
  if (isSensitivePromptText(text)) return;

  const now = Date.now();
  const existing = readLocalAcceptedPrompts();
  const key = text.toLowerCase();
  const idx = existing.findIndex((entry) => entry.text.toLowerCase() === key);
  if (idx >= 0) {
    const prev = existing[idx];
    existing[idx] = {
      ...prev,
      text,
      count: Math.min(999, (prev.count || 1) + 1),
      lastUsedAt: now,
      cwd: cwd || prev.cwd || null,
      source: "local",
    };
  } else {
    existing.unshift({
      text,
      count: 1,
      lastUsedAt: now,
      cwd: cwd || null,
      source: "local",
    });
  }
  existing.sort((left, right) => right.lastUsedAt - left.lastUsedAt);
  try {
    getBrowserStorage()?.setItem(
      LOCAL_ACCEPTED_STORAGE_KEY,
      JSON.stringify(existing.slice(0, MAX_LOCAL_ACCEPTED)),
    );
  } catch {
    // localStorage unavailable
  }
}

export function deriveContextualNextPrompts(
  turnContext: PromptTurnContext | null | undefined,
): Array<{ text: string; score: number }> {
  if (!turnContext) return [];
  const suggestions: Array<{ text: string; score: number }> = [];

  if (turnContext.hasFailedCommand) {
    const label = turnContext.failedCommandLabel
      ? `（${turnContext.failedCommandLabel.slice(0, 48)}）`
      : "";
    suggestions.push({
      text: `排查刚才失败命令${label}的报错根因并修复，然后重跑验证。`,
      score: 95,
    });
  }
  if (turnContext.hasFileChanges && !turnContext.hasSuccessfulTestsAfterChanges) {
    suggestions.push({
      text: "运行完整类型检查与单元测试，验证刚才的代码改动没有引入回归。",
      score: 90,
    });
  }
  if (turnContext.hasActivePlan) {
    suggestions.push({
      text: "按上述计划继续执行下一步，并在完成后给出验证结果。",
      score: 85,
    });
  }
  if (turnContext.lastTurnFailed && !turnContext.hasFailedCommand) {
    suggestions.push({
      text: "排查上一轮执行失败的原因并给出最小修复后重试。",
      score: 88,
    });
  }
  if (turnContext.hasFileChanges && turnContext.hasSuccessfulTestsAfterChanges) {
    suggestions.push({
      text: "审查当前未提交的 Git 变更，确认无遗漏边界后再准备交付。",
      score: 78,
    });
  }
  if (suggestions.length === 0 && turnContext.hasAssistantReply) {
    suggestions.push({
      text: "基于上述方案直接开始实施，并在完成后运行完整测试验证。",
      score: 72,
    });
    suggestions.push({
      text: "继续补充关键边界细节并检查潜在风险点。",
      score: 65,
    });
  }
  return suggestions;
}

function extractActiveClause(text: string): { head: string; clause: string } {
  const boundaryMatch = text.match(/^([\s\S]*[\n。！？；;.!?]\s*)([^\n。！？；;.!?]+)$/);
  if (boundaryMatch) {
    return { head: boundaryMatch[1], clause: boundaryMatch[2] };
  }
  return { head: "", clause: text };
}

function meetsMinimumPrefix(fragment: string): boolean {
  const trimmed = fragment.trimStart();
  if (!trimmed) return false;
  if (CJK_RE.test(trimmed)) return trimmed.length >= 1;
  return trimmed.length >= 2;
}

function computeCandidateScore(
  entry: PromptCorpusEntry,
  cwd: string | null | undefined,
  nowMs: number,
  isFullTextMatch: boolean,
): number {
  const baseBySource: Record<PromptCorpusEntry["source"], number> = {
    thread: 60,
    local: 52,
    episode: 44,
    history: 40,
    template: 16,
  };
  const freq = Math.log2(Math.max(1, entry.count || 1) + 1) * 14;
  const ageHours = entry.lastUsedAt > 0 ? Math.max(0, (nowMs - entry.lastUsedAt) / 3_600_000) : 720;
  const recency = entry.source === "template" ? 0 : 28 / (1 + ageHours / 24);
  const cwdBoost = cwd && entry.cwd && entry.cwd === cwd ? 26 : 0;
  const fullMatchBoost = isFullTextMatch ? 12 : 0;
  return Number(((baseBySource[entry.source] ?? 20) + freq + recency + cwdBoost + fullMatchBoost).toFixed(2));
}

function sourceToDisplay(source: PromptCorpusEntry["source"]): {
  mapped: PromptSuggestionSource;
  label: string;
} {
  if (source === "thread") return { mapped: "thread", label: "当前会话" };
  if (source === "template") return { mapped: "template", label: "模板" };
  return { mapped: "history", label: "历史" };
}

export function resolvePromptAutocomplete(
  input: ResolvePromptAutocompleteInput,
): PromptSuggestionCandidate[] {
  const {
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
    corpus,
    maxCandidates = 5,
  } = input;

  if (!enabled || isComposing || hasActiveTrigger || isShellMode) return [];
  if (cursorPos < text.length) return [];
  if (dismissedText !== null && dismissedText === text) return [];
  if (text && isSensitivePromptText(text)) return [];

  const results: PromptSuggestionCandidate[] = [];
  const seenSuffixes = new Set<string>();

  const pushCandidate = (candidate: PromptSuggestionCandidate) => {
    const key = candidate.suffix.trim().toLowerCase();
    if (!key || seenSuffixes.has(key)) return;
    seenSuffixes.add(key);
    results.push(candidate);
  };

  // Mode A: Empty input -> next-step suggestion (upstream prediction > grounded context)
  if (text.length === 0) {
    if (turnActive) return [];
    const trimmedPrediction = predictionText?.trim();
    if (trimmedPrediction && !isSensitivePromptText(trimmedPrediction)) {
      pushCandidate({
        id: `prediction:${trimmedPrediction}`,
        fullText: trimmedPrediction,
        suffix: trimmedPrediction,
        source: "prediction",
        sourceLabel: "AI 建议",
        score: 200,
      });
    }
    for (const ctx of deriveContextualNextPrompts(turnContext)) {
      pushCandidate({
        id: `context:${ctx.text}`,
        fullText: ctx.text,
        suffix: ctx.text,
        source: "context",
        sourceLabel: "上下文",
        score: ctx.score,
      });
    }
    if (results.length === 0) {
      const sameCwdTop = corpus.find(
        (entry) =>
          entry.source !== "template" &&
          (!cwd || entry.cwd === cwd) &&
          entry.text.trim().length >= 4 &&
          entry.text.trim().length <= 60 &&
          !isSensitivePromptText(entry.text),
      );
      if (sameCwdTop) {
        const starter = sameCwdTop.text.trim();
        pushCandidate({
          id: `starter:history:${starter}`,
          fullText: starter,
          suffix: starter,
          source: "history",
          sourceLabel: "常用",
          score: 55,
        });
      }
      pushCandidate({
        id: "starter:default",
        fullText: "请先梳理当前工作区的核心结构与待办事项。",
        suffix: "请先梳理当前工作区的核心结构与待办事项。",
        source: "context",
        sourceLabel: "推荐",
        score: 48,
      });
    }
    return results.slice(0, maxCandidates);
  }

  // Mode B: Mid-sentence inline prefix / clause-tail completion
  const { head, clause } = extractActiveClause(text);
  const tryFull = meetsMinimumPrefix(text);
  const tryClause = head.length > 0 && meetsMinimumPrefix(clause);
  if (!tryFull && !tryClause) return [];

  const rawMatches: PromptSuggestionCandidate[] = [];

  // Merge Tier-2 AI inline continuation with progressive typing overlap
  if (input.aiSuggestion?.suffix && !isSensitivePromptText(input.aiSuggestion.suffix)) {
    const aiPrefix = input.aiSuggestion.prefix;
    const aiSuffix = input.aiSuggestion.suffix;
    if (text === aiPrefix) {
      rawMatches.push({
        id: `ai:${aiSuffix}`,
        fullText: `${text}${aiSuffix}`,
        suffix: aiSuffix,
        source: "ai",
        sourceLabel: "AI 续写",
        score: 118,
      });
    } else if (aiPrefix && text.startsWith(aiPrefix) && text.length > aiPrefix.length) {
      const typedDelta = text.slice(aiPrefix.length);
      if (
        aiSuffix.length > typedDelta.length &&
        aiSuffix.toLowerCase().startsWith(typedDelta.toLowerCase())
      ) {
        const remaining = aiSuffix.slice(typedDelta.length);
        if (remaining) {
          rawMatches.push({
            id: `ai:prog:${remaining}`,
            fullText: `${text}${remaining}`,
            suffix: remaining,
            source: "ai",
            sourceLabel: "AI 续写",
            score: 120,
          });
        }
      }
    }
  }

  // Thread identifier / file-path tail completion (e.g., "修改 ChatC" -> "omposer.tsx")
  const tailTokenMatch = text.match(/([A-Za-z0-9_./-]{3,})$/);
  if (tailTokenMatch && turnContext?.threadIdentifiers?.length) {
    const token = tailTokenMatch[1];
    const tokenLower = token.toLowerCase();
    for (const ident of turnContext.threadIdentifiers) {
      if (ident.length > token.length && ident.toLowerCase().startsWith(tokenLower)) {
        const suffix = ident.slice(token.length);
        rawMatches.push({
          id: `thread:ident:${ident}`,
          fullText: `${text}${suffix}`,
          suffix,
          source: "thread",
          sourceLabel: "当前会话",
          score: 112,
        });
      }
    }
  }

  const allEntries: PromptCorpusEntry[] = [
    ...corpus,
    ...BUILTIN_PROMPT_TEMPLATES.map((tpl) => ({
      text: tpl,
      count: 1,
      lastUsedAt: 0,
      cwd: null,
      source: "template" as const,
    })),
  ];

  const nowMs = Date.now();
  const textLower = text.toLowerCase();
  const clauseLower = clause.toLowerCase();
  const strippedFull = text.replace(LEADING_FILLER_RE, "");
  const strippedClause = clause.replace(LEADING_FILLER_RE, "");
  const tryStrippedFull =
    strippedFull.length > 0 && strippedFull !== text && meetsMinimumPrefix(strippedFull);
  const tryStrippedClause =
    head.length > 0 &&
    strippedClause.length > 0 &&
    strippedClause !== clause &&
    meetsMinimumPrefix(strippedClause);
  const strippedFullLower = strippedFull.toLowerCase();
  const strippedClauseLower = strippedClause.toLowerCase();

  for (const entry of allEntries) {
    const candidateText = entry.text.trim();
    if (!candidateText || isSensitivePromptText(candidateText)) continue;
    const candidateLower = candidateText.toLowerCase();

    if (tryFull && candidateText.length > text.length && candidateLower.startsWith(textLower)) {
      const suffix = candidateText.slice(text.length);
      if (suffix) {
        const { mapped, label } = sourceToDisplay(entry.source);
        rawMatches.push({
          id: `${mapped}:${candidateText}`,
          fullText: `${text}${suffix}`,
          suffix,
          source: mapped,
          sourceLabel: label,
          score: computeCandidateScore(entry, cwd, nowMs, true),
        });
        continue;
      }
    }

    if (tryClause && candidateText.length > clause.length && candidateLower.startsWith(clauseLower)) {
      const suffix = candidateText.slice(clause.length);
      if (suffix) {
        const { mapped, label } = sourceToDisplay(entry.source);
        rawMatches.push({
          id: `${mapped}:clause:${candidateText}`,
          fullText: `${head}${clause}${suffix}`,
          suffix,
          source: mapped,
          sourceLabel: label,
          score: computeCandidateScore(entry, cwd, nowMs, false),
        });
        continue;
      }
    }

    if (
      tryStrippedFull &&
      candidateText.length > strippedFull.length &&
      candidateLower.startsWith(strippedFullLower)
    ) {
      const suffix = candidateText.slice(strippedFull.length);
      if (suffix) {
        const { mapped, label } = sourceToDisplay(entry.source);
        rawMatches.push({
          id: `${mapped}:stripped:${candidateText}`,
          fullText: `${text}${suffix}`,
          suffix,
          source: mapped,
          sourceLabel: label,
          score: Math.max(1, computeCandidateScore(entry, cwd, nowMs, false) - 8),
        });
        continue;
      }
    }

    if (
      tryStrippedClause &&
      candidateText.length > strippedClause.length &&
      candidateLower.startsWith(strippedClauseLower)
    ) {
      const suffix = candidateText.slice(strippedClause.length);
      if (suffix) {
        const { mapped, label } = sourceToDisplay(entry.source);
        rawMatches.push({
          id: `${mapped}:stripped-clause:${candidateText}`,
          fullText: `${text}${suffix}`,
          suffix,
          source: mapped,
          sourceLabel: label,
          score: Math.max(1, computeCandidateScore(entry, cwd, nowMs, false) - 10),
        });
      }
    }
  }

  rawMatches.sort((left, right) => right.score - left.score || left.suffix.length - right.suffix.length);
  for (const match of rawMatches) {
    pushCandidate(match);
    if (results.length >= maxCandidates) break;
  }

  return results;
}

/**
 * Extracts the next natural chunk (word, path segment, or CJK phrase/clause)
 * from a ghost-text suffix for Alt+Right / Cmd+Right partial acceptance.
 */
export function extractNextCompletionChunk(suffix: string): string {
  if (!suffix) return "";

  // Leading whitespace + next path segment or ASCII word
  const asciiToken = suffix.match(/^(\s*(?:[A-Za-z0-9_.-]+\/|[A-Za-z0-9_.-]+))/);
  if (asciiToken) {
    return asciiToken[1];
  }

  // Leading punctuation or whitespace-only fallback
  const punctLead = suffix.match(/^(\s*[^\s\u3400-\u9fff\uf900-\ufaffA-Za-z0-9]+)/);
  if (punctLead) {
    return punctLead[1];
  }

  // CJK segment: stop at the first punctuation/space within 8 chars, otherwise take 6 CJK chars
  const cjkClause = suffix.match(/^(\s*[\u3400-\u9fff\uf900-\ufaff]{1,8}[，。、；：！？,.;:!?])/);
  if (cjkClause) {
    return cjkClause[1];
  }

  const cjkChunk = suffix.match(/^(\s*[\u3400-\u9fff\uf900-\ufaff]{1,6})/);
  if (cjkChunk) {
    return cjkChunk[1];
  }

  return suffix.slice(0, Math.min(suffix.length, 8));
}

const TEST_CMD_RE = /\b(vitest|jest|pytest|npm\s+(?:run\s+)?(?:test|check|typecheck)|pnpm\s+test|cargo\s+test|go\s+test|tsc\b)\b/i;
const IDENT_EXTRACT_RE = /\b(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]{2,}|[A-Z][A-Za-z0-9]{3,}\.(?:tsx?|mjs|cjs|jsx?|py|rs|go|md|json)|[A-Z][a-z]+[A-Z][A-Za-z0-9]{2,})\b/g;

export function extractComposerContextFromThread(
  items: ThreadItem[],
  turnPlan: { explanation: string | null; plan: TurnPlanStep[] } | null,
  lastTurnFailed: boolean,
): {
  recentUserPrompts: string[];
  turnContext: PromptTurnContext;
} {
  const recentUserPrompts: string[] = [];
  const seenPrompts = new Set<string>();

  let lastUserIdx = -1;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.type === "userMessage") {
      if (lastUserIdx === -1) lastUserIdx = i;
      const text = item.content
        .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim()
        .replace(/\s+/g, " ");
      const key = text.toLowerCase();
      if (text.length >= 4 && !seenPrompts.has(key) && !isSensitivePromptText(text)) {
        seenPrompts.add(key);
        recentUserPrompts.push(text);
      }
    }
  }

  const tailItems = lastUserIdx >= 0 ? items.slice(lastUserIdx + 1) : items;
  let hasFailedCommand = false;
  let failedCommandLabel: string | null = null;
  let hasFileChanges = false;
  let hasSuccessfulTestsAfterChanges = false;
  let hasAssistantReply = false;
  let lastAssistantSnippet: string | null = null;
  const identSet = new Set<string>();

  const collectIdentifiers = (raw: string) => {
    if (!raw) return;
    const matches = raw.match(IDENT_EXTRACT_RE);
    if (!matches) return;
    for (const token of matches) {
      if (token.length >= 4 && token.length <= 64 && !isSensitivePromptText(token)) {
        identSet.add(token);
        const base = token.split("/").pop();
        if (base && base.length >= 4) identSet.add(base);
      }
      if (identSet.size >= 40) break;
    }
  };

  for (let i = items.length - 1; i >= Math.max(0, items.length - 18); i -= 1) {
    const item = items[i];
    if (item.type === "agentMessage" && item.text.trim()) {
      hasAssistantReply = true;
      if (!lastAssistantSnippet) {
        lastAssistantSnippet = item.text.trim().replace(/\s+/g, " ").slice(0, 160);
      }
      collectIdentifiers(item.text);
    } else if (item.type === "fileChange") {
      for (const ch of item.changes || []) {
        if (ch?.path) collectIdentifiers(ch.path);
      }
    } else if (item.type === "commandExecution") {
      collectIdentifiers(item.command);
    }
  }

  for (const item of tailItems) {
    if (item.type === "fileChange") {
      hasFileChanges = true;
      hasSuccessfulTestsAfterChanges = false;
    } else if (item.type === "commandExecution") {
      const failed =
        item.status === "failed" ||
        (typeof item.exitCode === "number" && item.exitCode !== 0);
      if (failed) {
        hasFailedCommand = true;
        failedCommandLabel = item.command.trim();
      } else if (item.status === "completed" && TEST_CMD_RE.test(item.command)) {
        hasSuccessfulTestsAfterChanges = true;
      }
    }
  }

  const hasActivePlan = Boolean(
    turnPlan?.plan?.some((step) => step.status === "pending" || step.status === "inProgress"),
  );

  return {
    recentUserPrompts: recentUserPrompts.slice(0, 40),
    turnContext: {
      hasFailedCommand,
      failedCommandLabel,
      hasFileChanges,
      hasSuccessfulTestsAfterChanges,
      hasActivePlan,
      lastTurnFailed,
      hasAssistantReply,
      lastAssistantSnippet,
      threadIdentifiers: Array.from(identSet).slice(0, 32),
    },
  };
}
