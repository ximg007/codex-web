import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ContextMenu, type ContextMenuState } from "./ContextMenu";

describe("ContextMenu", () => {
  it("renders menu items, skips disabled items on keyboard navigation, and invokes selected action", () => {
    const onCopy = vi.fn();
    const onDisabled = vi.fn();
    const onDelete = vi.fn();
    const onClose = vi.fn();

    const menu: ContextMenuState = {
      x: 120,
      y: 160,
      items: [
        { id: "copy", label: "Copy", onSelect: onCopy },
        { id: "disabled", label: "Disabled", disabled: true, onSelect: onDisabled },
        { id: "delete", label: "Delete", danger: true, dividerBefore: true, onSelect: onDelete },
      ],
    };

    render(<ContextMenu menu={menu} onClose={onClose} />);

    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Disabled" }));
    expect(onDisabled).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Enter" });

    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape and outside mousedown", () => {
    const onClose = vi.fn();
    const menu: ContextMenuState = {
      x: 40,
      y: 40,
      items: [{ id: "a", label: "Action", onSelect: vi.fn() }],
    };

    render(<ContextMenu menu={menu} onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("does not dismiss on programmatic container scroll, but closes on user wheel", () => {
    const onClose = vi.fn();
    const menu: ContextMenuState = {
      x: 40,
      y: 40,
      items: [{ id: "a", label: "Action", onSelect: vi.fn() }],
    };

    render(<ContextMenu menu={menu} onClose={onClose} />);
    const scroller = document.createElement("div");
    document.body.appendChild(scroller);
    fireEvent.scroll(scroller);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.wheel(window);
    expect(onClose).toHaveBeenCalledTimes(1);
    document.body.removeChild(scroller);
  });
});
