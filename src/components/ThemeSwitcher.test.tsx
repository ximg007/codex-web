import { describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import ThemeSwitcher from "./ThemeSwitcher";

describe("ThemeSwitcher", () => {
  it("opens grouped theme popover and switches to a Chinese aesthetic theme", () => {
    const onChange = vi.fn();
    render(<ThemeSwitcher theme="warm-charcoal" onChange={onChange} collapsed={false} />);

    const trigger = screen.getByRole("button", { name: "切换主题（当前：暖炭陶土）" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("dialog", { name: "选择界面皮肤" })).toBeInTheDocument();
    expect(screen.getByText("国风雅韵")).toBeInTheDocument();
    expect(screen.getByText("经典主题")).toBeInTheDocument();

    const celadonButton = screen.getByRole("button", { name: /青瓷玉白/ });
    fireEvent.click(celadonButton);

    expect(onChange).toHaveBeenCalledWith("celadon-jade");
    expect(screen.queryByRole("dialog", { name: "选择界面皮肤" })).not.toBeInTheDocument();
  });

  it("closes popover on Escape and works in collapsed mode", () => {
    const onChange = vi.fn();
    render(<ThemeSwitcher theme="azurite-mist" onChange={onChange} collapsed={true} />);

    const trigger = screen.getByRole("button", { name: "切换主题（当前：石青宣纸）" });
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "选择界面皮肤" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "选择界面皮肤" })).not.toBeInTheDocument();
  });
});
