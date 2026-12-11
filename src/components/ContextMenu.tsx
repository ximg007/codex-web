import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  onSelect: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

interface ContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
}

const VIEWPORT_PADDING = 8;

export function ContextMenu({ menu, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [activeIndex, setActiveIndex] = useState<number>(-1);

  useLayoutEffect(() => {
    if (!menu) {
      setPosition(null);
      setActiveIndex(-1);
      return;
    }
    let left = menu.x;
    let top = menu.y;
    const el = menuRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const maxLeft = Math.max(VIEWPORT_PADDING, window.innerWidth - rect.width - VIEWPORT_PADDING);
      const maxTop = Math.max(VIEWPORT_PADDING, window.innerHeight - rect.height - VIEWPORT_PADDING);
      left = Math.min(Math.max(VIEWPORT_PADDING, left), maxLeft);
      top = Math.min(Math.max(VIEWPORT_PADDING, top), maxTop);
    }
    setPosition({ left, top });
    setActiveIndex(-1);
  }, [menu]);

  useEffect(() => {
    if (!menu) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      const enabledIndices = menu.items
        .map((item, idx) => (item.disabled ? -1 : idx))
        .filter((idx) => idx >= 0);
      if (enabledIndices.length === 0) return;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((prev) => {
          const pos = enabledIndices.indexOf(prev);
          return enabledIndices[(pos + 1) % enabledIndices.length];
        });
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((prev) => {
          const pos = enabledIndices.indexOf(prev);
          return enabledIndices[(pos <= 0 ? enabledIndices.length - 1 : pos - 1)];
        });
      } else if (event.key === "Enter" || event.key === " ") {
        if (activeIndex >= 0 && menu.items[activeIndex] && !menu.items[activeIndex].disabled) {
          event.preventDefault();
          const chosen = menu.items[activeIndex];
          onClose();
          chosen.onSelect();
        }
      }
    };

    const handleDismiss = () => onClose();

    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("wheel", handleDismiss, { passive: true });
    window.addEventListener("resize", handleDismiss);
    window.addEventListener("blur", handleDismiss);

    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("wheel", handleDismiss);
      window.removeEventListener("resize", handleDismiss);
      window.removeEventListener("blur", handleDismiss);
    };
  }, [menu, activeIndex, onClose]);

  if (!menu || menu.items.length === 0) return null;

  const coords = position ?? { left: menu.x, top: menu.y };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="Context menu"
      style={{ left: coords.left, top: coords.top }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 min-w-[196px] max-w-[260px] rounded-lg border border-border-default bg-bg-surface p-1 shadow-2xl slide-up"
    >
      {menu.items.map((item, idx) => (
        <div key={item.id}>
          {item.dividerBefore && <div className="my-1 h-px bg-border-subtle" role="separator" />}
          <button
            type="button"
            role="menuitem"
            disabled={item.disabled}
            aria-disabled={item.disabled || undefined}
            onMouseEnter={() => !item.disabled && setActiveIndex(idx)}
            onClick={() => {
              if (item.disabled) return;
              onClose();
              item.onSelect();
            }}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
              item.disabled
                ? "cursor-not-allowed opacity-40 text-text-tertiary"
                : item.danger
                  ? cn(
                      "text-danger",
                      activeIndex === idx ? "bg-danger/15" : "hover:bg-danger/15",
                    )
                  : cn(
                      "text-text-secondary",
                      activeIndex === idx
                        ? "bg-bg-elevated text-text-primary"
                        : "hover:bg-bg-elevated hover:text-text-primary",
                    ),
            )}
          >
            {item.icon && <span className="shrink-0">{item.icon}</span>}
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.shortcut && (
              <span className="shrink-0 font-mono text-[10px] text-text-tertiary">
                {item.shortcut}
              </span>
            )}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
