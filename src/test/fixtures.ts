import type {
  Thread,
  ThreadGoal,
  ThreadItem,
  Turn,
  UserInput,
} from "@/lib/types";

type UserMessageItem = Extract<ThreadItem, { type: "userMessage" }>;
type AgentMessageItem = Extract<ThreadItem, { type: "agentMessage" }>;
type CommandExecutionItem = Extract<ThreadItem, { type: "commandExecution" }>;
type ReasoningItem = Extract<ThreadItem, { type: "reasoning" }>;
type TextUserInput = Extract<UserInput, { type: "text" }>;

export function makeTextInput(
  text = "Hello",
  overrides: Partial<Omit<TextUserInput, "type" | "text">> = {},
): TextUserInput {
  return {
    type: "text",
    text,
    text_elements: [],
    ...overrides,
  };
}

export function makeUserMessageItem(
  overrides: Partial<Omit<UserMessageItem, "type">> = {},
): UserMessageItem {
  return {
    type: "userMessage",
    id: "user-1",
    clientId: null,
    content: [makeTextInput("Hello")],
    ...overrides,
  };
}

export function makeAgentMessageItem(
  overrides: Partial<Omit<AgentMessageItem, "type">> = {},
): AgentMessageItem {
  return {
    type: "agentMessage",
    id: "agent-1",
    text: "Done.",
    phase: null,
    moderation: null,
    memoryCitation: null,
    delivery: null,
    questions: null,
    ...overrides,
  };
}

export function makeCommandExecutionItem(
  overrides: Partial<Omit<CommandExecutionItem, "type">> = {},
): CommandExecutionItem {
  return {
    type: "commandExecution",
    id: "cmd-1",
    pluginId: null,
    scriptPath: null,
    command: "npm test",
    cwd: "/workspace",
    processId: null,
    source: "agent",
    status: "completed",
    commandActions: [],
    aggregatedOutput: "",
    exitCode: 0,
    durationMs: 100,
    ...overrides,
  };
}

export function makeReasoningItem(
  overrides: Partial<Omit<ReasoningItem, "type">> = {},
): ReasoningItem {
  return {
    type: "reasoning",
    id: "reasoning-1",
    summary: [],
    content: [],
    ...overrides,
  };
}

export function makeTurn(overrides: Partial<Turn> = {}): Turn {
  return {
    id: "turn-1",
    clientTurnId: null,
    rootTurnId: null,
    items: [],
    itemsView: "full",
    status: "completed",
    error: null,
    startedAt: null,
    completedAt: null,
    durationMs: null,
    ...overrides,
  };
}

export function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: "thread-1",
    sessionId: "sess-1",
    forkedFromId: null,
    parentThreadId: null,
    preview: "hello",
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: "paginated",
    modelProvider: "openai",
    model: "gpt-5",
    reasoningEffort: "medium",
    createdAt: 1700000000,
    updatedAt: 1700000001,
    recencyAt: 1700000001,
    status: { type: "idle" },
    path: null,
    cwd: "/workspace",
    cliVersion: "0.177.3",
    originator: "codex-web",
    source: "cli",
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: null,
    turns: [],
    ...overrides,
  };
}

export function makeThreadGoal(
  overrides: Partial<ThreadGoal> = {},
): ThreadGoal {
  return {
    threadId: "thread-1",
    objective: "Complete task",
    status: "active",
    tokenBudget: null,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: 1700000000,
    updatedAt: 1700000001,
    ...overrides,
  };
}
