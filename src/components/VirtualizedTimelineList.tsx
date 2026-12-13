import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  type ReactNode,
  type RefObject,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

export const DEFAULT_VIRTUALIZE_THRESHOLD = 40;
const DEFAULT_OVERSCAN = 8;
const DEFAULT_INITIAL_RECT = { width: 768, height: 640 };

function escapeAttrSelectorValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

export interface VirtualTimelineRow {
  key: string;
  itemKeys: readonly string[];
  estimateHeight: number;
  render: () => ReactNode;
}

export interface VirtualizedTimelineListHandle {
  isVirtualized: () => boolean;
  scrollToItemKey: (itemKey: string, behavior?: ScrollBehavior) => boolean;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
}

export interface VirtualizedTimelineListProps {
  rows: readonly VirtualTimelineRow[];
  scrollRef: RefObject<HTMLDivElement | null>;
  autoStickToBottom?: boolean;
  virtualizeThreshold?: number;
  overscan?: number;
}

export const VirtualizedTimelineList = forwardRef<
  VirtualizedTimelineListHandle,
  VirtualizedTimelineListProps
>(function VirtualizedTimelineList(
  {
    rows,
    scrollRef,
    autoStickToBottom = false,
    virtualizeThreshold = DEFAULT_VIRTUALIZE_THRESHOLD,
    overscan = DEFAULT_OVERSCAN,
  },
  ref,
) {
  const shouldVirtualize = rows.length > virtualizeThreshold;

  const itemKeyToRowIndex = useMemo(() => {
    const map = new Map<string, number>();
    for (let idx = 0; idx < rows.length; idx += 1) {
      const row = rows[idx];
      for (const itemKey of row.itemKeys) {
        map.set(itemKey, idx);
      }
    }
    return map;
  }, [rows]);

  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? rows.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => rows[index]?.estimateHeight ?? 96,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan,
    enabled: shouldVirtualize,
    initialRect: DEFAULT_INITIAL_RECT,
  });

  const totalSize = shouldVirtualize ? virtualizer.getTotalSize() : 0;

  useEffect(() => {
    if (!shouldVirtualize || !autoStickToBottom) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "auto" });
  }, [shouldVirtualize, autoStickToBottom, totalSize, scrollRef]);

  useImperativeHandle(
    ref,
    () => ({
      isVirtualized: () => shouldVirtualize,
      scrollToItemKey: (itemKey: string, behavior: ScrollBehavior = "smooth") => {
        const container = scrollRef.current;
        if (!container || !itemKey) return false;
        const escaped = escapeAttrSelectorValue(itemKey);
        const focusMounted = () => {
          const target = scrollRef.current?.querySelector(
            `[data-thread-item-id="${escaped}"]`,
          );
          if (target && "scrollIntoView" in target) {
            target.scrollIntoView({ behavior, block: "center" });
            return true;
          }
          return false;
        };

        if (focusMounted()) return true;
        if (!shouldVirtualize) return false;

        const rowIndex = itemKeyToRowIndex.get(itemKey);
        if (rowIndex === undefined) return false;

        virtualizer.scrollToIndex(rowIndex, { align: "center", behavior: "auto" });
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            focusMounted();
          });
        });
        return true;
      },
      scrollToBottom: (behavior: ScrollBehavior = "smooth") => {
        const el = scrollRef.current;
        if (!el) return;
        if (shouldVirtualize && rows.length > 0) {
          virtualizer.scrollToIndex(rows.length - 1, { align: "end", behavior: "auto" });
        }
        el.scrollTo({ top: el.scrollHeight, behavior });
      },
    }),
    [shouldVirtualize, scrollRef, itemKeyToRowIndex, virtualizer, rows.length],
  );

  if (!shouldVirtualize) {
    return (
      <div data-testid="timeline-list" data-virtualized="false" className="space-y-2">
        {rows.map((row) => (
          <div key={row.key}>{row.render()}</div>
        ))}
      </div>
    );
  }

  const virtualRows = virtualizer.getVirtualItems();

  return (
    <div
      data-testid="timeline-list"
      data-virtualized="true"
      style={{
        height: `${totalSize}px`,
        width: "100%",
        position: "relative",
      }}
    >
      {virtualRows.map((virtualRow) => {
        const row = rows[virtualRow.index];
        if (!row) return null;
        const isLast = virtualRow.index === rows.length - 1;
        return (
          <div
            key={row.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              transform: `translateY(${virtualRow.start}px)`,
            }}
            className={isLast ? undefined : "pb-2"}
          >
            {row.render()}
          </div>
        );
      })}
    </div>
  );
});
