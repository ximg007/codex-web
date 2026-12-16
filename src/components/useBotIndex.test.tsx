import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import { notifyBotsChanged, resetBotIndexStoreForTests, useBotIndex, useBotThreadLabels } from "./useBotIndex";

function Count({ tag }: { tag: string }) {
  const { index } = useBotIndex();
  return <div data-testid={tag}>{index ? index.bots.length : "none"}</div>;
}
function Label({ id }: { id: string }) {
  const labels = useBotThreadLabels();
  return <div data-testid={`label-${id}`}>{labels.get(id)?.name ?? "-"}</div>;
}

describe("useBotIndex shared store (T8)", () => {
  const fetchMock = vi.fn();
  let threads: unknown[] = [];
  const reply = (data: unknown) => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(data)) });
  const count = (u: string) => fetchMock.mock.calls.filter((c) => c[0] === u).length;

  beforeEach(() => {
    resetBotIndexStoreForTests();
    threads = [{ threadId: "t1", botId: "b1", createdAt: 1, blocked: false }];
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string) => {
      if (url === "/api/gateway/bots/index")
        return reply({ rootExists: true, bots: [{ id: "b1", name: "示例甲", automations: [] }], errors: [], threadCounts: {} });
      if (url === "/api/gateway/bots/threads") return reply({ threads });
      return reply({});
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shares one request between components mounted together", async () => {
    render(
      <>
        <Count tag="a" />
        <Count tag="b" />
        <Label id="t1" />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId("a")).toHaveTextContent("1"));
    expect(screen.getByTestId("b")).toHaveTextContent("1");
    expect(screen.getByTestId("label-t1")).toHaveTextContent("示例甲");
    expect(count("/api/gateway/bots/index")).toBe(1);
    expect(count("/api/gateway/bots/threads")).toBe(1);
  });

  it("refetches after a change notification, even one that arrives while a request is in flight", async () => {
    render(<Label id="t2" />);
    threads = [...threads, { threadId: "t2", botId: "b1", createdAt: 2, blocked: false }];
    act(() => notifyBotsChanged());
    await waitFor(() => expect(screen.getByTestId("label-t2")).toHaveTextContent("示例甲"));
    expect(count("/api/gateway/bots/index")).toBe(2);
  });
});
