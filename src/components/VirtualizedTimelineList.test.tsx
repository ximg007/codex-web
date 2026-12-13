import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act } from "@testing-library/react";
import { useRef } from "react";
import {
  VirtualizedTimelineList,
  type VirtualTimelineRow,
  type VirtualizedTimelineListHandle,
} from "./VirtualizedTimelineList";

function makeRows(count: number): VirtualTimelineRow[] {
  return Array.from({ length: count }, (_, idx) => ({
    key: `row-${idx}`,
    itemKeys: [`item-${idx}`],
    estimateHeight: 80,
    render: () => (
      <div data-testid="timeline-row" data-thread-item-id={`item-${idx}`}>
        Message {idx}
      </div>
    ),
  }));
}

function Harness({
  rows,
  threshold,
  onHandle,
}: {
  rows: VirtualTimelineRow[];
  threshold?: number;
  onHandle?: (handle: VirtualizedTimelineListHandle | null) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={scrollRef} style={{ height: 640, overflowY: "auto" }}>
      <VirtualizedTimelineList
        ref={(instance) => onHandle?.(instance)}
        rows={rows}
        scrollRef={scrollRef}
        virtualizeThreshold={threshold}
      />
    </div>
  );
}

describe("VirtualizedTimelineList", () => {
  let rectSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const isRow = this.hasAttribute("data-index");
      const height = isRow ? 80 : 640;
      return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
        bottom: height,
      right: 768,
      width: 768,
        height,
      toJSON: () => ({}),
      };
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return 640;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        return 768;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get() {
        return (this as HTMLElement).hasAttribute("data-index") ? 80 : 640;
      },
    });
  });

  afterEach(() => {
    rectSpy.mockRestore();
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get() {
        return 0;
      },
    });
  });

  it("renders all rows directly below the virtualization threshold", () => {
    const { getByTestId, getAllByTestId } = render(
      <Harness rows={makeRows(12)} threshold={40} />,
    );
    expect(getByTestId("timeline-list").getAttribute("data-virtualized")).toBe("false");
    expect(getAllByTestId("timeline-row")).toHaveLength(12);
  });

  it("virtualizes long conversations so only a bounded window of DOM nodes is mounted", () => {
    const handleBox: { current: VirtualizedTimelineListHandle | null } = { current: null };
    const { getByTestId, getAllByTestId } = render(
      <Harness
        rows={makeRows(250)}
        threshold={40}
        onHandle={(next) => {
          handleBox.current = next;
        }}
      />,
    );

    const listEl = getByTestId("timeline-list");
    expect(listEl.getAttribute("data-virtualized")).toBe("true");
    const mountedRows = getAllByTestId("timeline-row");
    expect(mountedRows.length).toBeGreaterThan(0);
    expect(mountedRows.length).toBeLessThan(40);
    expect(handleBox.current?.isVirtualized()).toBe(true);
  });

  it("resolves off-screen item jumps by row index without throwing", () => {
    const handleBox: { current: VirtualizedTimelineListHandle | null } = { current: null };
    const scrollToSpy = vi.fn();
    const origScrollTo = Element.prototype.scrollTo;
    Element.prototype.scrollTo = scrollToSpy;
    try {
      render(
        <Harness
          rows={makeRows(120)}
          threshold={40}
          onHandle={(next) => {
            handleBox.current = next;
          }}
        />,
      );
      let jumped = false;
      act(() => {
        jumped = handleBox.current?.scrollToItemKey("item-95", "smooth") ?? false;
      });
      expect(jumped).toBe(true);
      expect(handleBox.current?.scrollToItemKey("non-existent-item")).toBe(false);
    } finally {
      Element.prototype.scrollTo = origScrollTo;
    }
  });
});
