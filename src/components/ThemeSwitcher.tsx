import { useEffect, useRef, useState } from "react";
import { Check, ChevronUp, Palette } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  THEMES,
  THEME_GROUPS,
  getThemeOption,
  type ThemeId,
  type ThemeOption,
} from "@/lib/theme";

interface ThemeSwitcherProps {
  theme: ThemeId;
  onChange: (next: ThemeId) => void;
  collapsed: boolean;
}

function ThemeSwatch({ item, size = "md" }: { item: ThemeOption; size?: "sm" | "md" }) {
  const dims = size === "sm" ? "h-4 w-4" : "h-5 w-7";
  if (size === "sm") {
    return (
      <span
        className={cn("inline-block shrink-0 rounded-full border border-border-default", dims)}
        style={{
          background: `conic-gradient(from 135deg, ${item.swatchBg} 0deg 180deg, ${item.swatchAccent} 180deg 300deg, ${item.swatchSecondary} 300deg 360deg)`,
        }}
        aria-hidden="true"
      />
    );
  }
  return (
    <span
      className={cn(
        "inline-flex shrink-0 overflow-hidden rounded-md border border-border-default shadow-2xs",
        dims,
      )}
      aria-hidden="true"
    >
      <span className="h-full w-1/2" style={{ backgroundColor: item.swatchBg }} />
      <span className="h-full w-[30%]" style={{ backgroundColor: item.swatchAccent }} />
      <span className="h-full w-[20%]" style={{ backgroundColor: item.swatchSecondary }} />
    </span>
  );
}

export default function ThemeSwitcher({ theme, onChange, collapsed }: ThemeSwitcherProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const currentOption = getThemeOption(theme);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const handleSelect = (nextId: ThemeId) => {
    onChange(nextId);
    setOpen(false);
  };

  return (
    <div ref={containerRef} className="relative">
      {open && (
        <div
          role="dialog"
          aria-label="选择界面皮肤"
          className={cn(
            "absolute bottom-full z-50 mb-2 w-60 max-w-[calc(100vw-2rem)] rounded-xl border border-border-default bg-bg-elevated p-2 shadow-xl slide-up",
            collapsed ? "left-0" : "left-0",
          )}
        >
          <div className="flex items-center justify-between px-2 pb-1.5 pt-0.5 text-[11px] font-medium text-text-secondary border-b border-border-subtle">
            <span className="inline-flex items-center gap-1.5">
              <Palette className="h-3.5 w-3.5 text-accent" />
              界面皮肤
            </span>
            <span className="text-[10px] text-text-tertiary">高对比度</span>
          </div>
          <div className="mt-1.5 max-h-[65dvh] space-y-2 overflow-y-auto pr-0.5">
            {THEME_GROUPS.map((group) => {
              const groupThemes = THEMES.filter((item) => item.group === group.id);
              return (
                <div key={group.id}>
                  <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-text-tertiary">
                    {group.label}
                  </div>
                  <div className="space-y-1">
                    {groupThemes.map((item) => {
                      const active = item.id === theme;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleSelect(item.id)}
                          aria-pressed={active}
                          className={cn(
                            "flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors",
                            active
                              ? "bg-accent-dim text-text-primary ring-1 ring-accent"
                              : "text-text-primary hover:bg-bg-surface",
                          )}
                        >
                          <ThemeSwatch item={item} size="md" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-text-primary">
                                {item.label}
                              </span>
                              <span className="shrink-0 rounded border border-border-default bg-bg-surface px-1 py-px text-[10px] leading-tight text-text-secondary">
                                {item.mode === "light" ? "浅" : "深"}
                              </span>
                            </div>
                            <div className="truncate text-[10px] text-text-tertiary">
                              {item.elements}
                            </div>
                          </div>
                          {active && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {collapsed ? (
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          className="mx-auto flex h-8 w-8 items-center justify-center rounded-lg border border-border-subtle bg-bg-elevated text-text-primary hover:border-border-default transition-colors"
          aria-label={`切换主题（当前：${currentOption.label}）`}
          aria-expanded={open}
          aria-haspopup="dialog"
          title={`切换主题（当前：${currentOption.label}）`}
        >
          <ThemeSwatch item={currentOption} size="sm" />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          className={cn(
            "flex min-h-8 items-center gap-2 rounded-lg border px-2 py-1 text-left transition-colors",
            open
              ? "border-accent bg-accent-dim text-text-primary"
              : "border-border-subtle bg-bg-elevated text-text-primary hover:border-border-default",
          )}
          aria-label={`切换主题（当前：${currentOption.label}）`}
          aria-expanded={open}
          aria-haspopup="dialog"
          title={`切换主题（当前：${currentOption.label}）`}
        >
          <ThemeSwatch item={currentOption} size="sm" />
          <span className="max-w-20 truncate text-[11px] font-medium text-text-primary">
            {currentOption.label}
          </span>
          <ChevronUp
            className={cn(
              "h-3 w-3 shrink-0 text-text-tertiary transition-transform",
              open && "rotate-180 text-accent",
            )}
          />
        </button>
      )}
    </div>
  );
}
