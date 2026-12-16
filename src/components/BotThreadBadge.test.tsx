import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { BotThreadBadge, BotThreadBadgeFor } from "./BotThreadBadge";
import { resetBotIndexStoreForTests } from "./useBotIndex";

describe("BotThreadBadge (T8)", () => {
  beforeEach(() => {
    resetBotIndexStoreForTests();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve({
          ok: true,
          status: 200,
          text: () =>
            Promise.resolve(
              JSON.stringify(
                url === "/api/gateway/bots/index"
                  ? { rootExists: true, bots: [{ id: "b 1", name: "示例甲", automations: [] }], errors: [], threadCounts: {} }
                  : { threads: [{ threadId: "t1", botId: "b 1", createdAt: 1, blocked: false }] },
              ),
            ),
        }),
      ),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("renders nothing without a label, plain text by default, a link to the bot with link", () => {
    const { container, rerender } = render(
      <MemoryRouter>
        <BotThreadBadge label={null} />
      </MemoryRouter>,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <MemoryRouter>
        <BotThreadBadge label={{ botId: "b 1", name: "示例甲" }} />
      </MemoryRouter>,
    );
    expect(screen.getByText("示例甲")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    rerender(
      <MemoryRouter>
        <BotThreadBadge label={{ botId: "b 1", name: "示例甲" }} link />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "机器人：示例甲" })).toHaveAttribute("href", "/automation/bots/b%201");
  });

  it("BotThreadBadgeFor looks the thread up in the shared index", async () => {
    render(
      <MemoryRouter>
        <BotThreadBadgeFor threadId="t1" link />
        <BotThreadBadgeFor threadId="other" link />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("link", { name: "机器人：示例甲" })).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
});
