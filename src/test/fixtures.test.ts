import { describe, expect, it } from "vitest";
import {
  makeAgentMessageItem,
  makeCommandExecutionItem,
  makeReasoningItem,
  makeTextInput,
  makeThread,
  makeThreadGoal,
  makeTurn,
  makeUserMessageItem,
} from "./fixtures";

describe("protocol test fixtures", () => {
  it("builds valid default protocol objects with strict required fields", () => {
    const userItem = makeUserMessageItem({
      id: "u1",
      content: [makeTextInput("Fix build")],
    });
    const commandItem = makeCommandExecutionItem({
      id: "c1",
      command: "npm run typecheck",
      exitCode: 0,
    });
    const reasoningItem = makeReasoningItem({
      id: "r1",
      summary: ["Check tsconfig"],
    });
    const agentItem = makeAgentMessageItem({
      id: "a1",
      text: "Fixed.",
    });
    const turn = makeTurn({
      id: "turn-1",
      status: "inProgress",
      items: [userItem, reasoningItem, commandItem, agentItem],
    });
    const thread = makeThread({
      id: "thr-1",
      turns: [turn],
    });
    const goal = makeThreadGoal({
      threadId: thread.id,
      objective: "Keep tsc green",
    });

    expect(thread.turns).toHaveLength(1);
    expect(thread.turns[0].itemsView).toBe("full");
    expect(userItem.clientId).toBeNull();
    expect(commandItem.pluginId).toBeNull();
    expect(goal.tokensUsed).toBe(0);
  });
});
