import { memo } from "react";
import { Eye, EyeOff, Layers } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  nextProcessVisibilityMode,
  PROCESS_VISIBILITY_OPTIONS,
  type ProcessVisibilityMode,
} from "@/lib/process-visibility";

const MODE_ICONS: Record<ProcessVisibilityMode, typeof Eye> = {
  clean: EyeOff,
  compact: Layers,
  full: Eye,
};

export interface ProcessVisibilityControlProps {
  mode: ProcessVisibilityMode;
  processCount: number;
  onChange: (nextMode: ProcessVisibilityMode) => void;
}

export const ProcessVisibilityControl = memo(function ProcessVisibilityControl({
  mode,
  processCount,
  onChange,
}: ProcessVisibilityControlProps) {
  const activeOption =
    PROCESS_VISIBILITY_OPTIONS.find((option) => option.id === mode) ??
    PROCESS_VISIBILITY_OPTIONS[1];
  const ActiveIcon = MODE_ICONS[mode];
  const countSuffix = processCount > 0 ? `（当前会话 ${processCount} 项过程）` : "";

  return (
    <>
      <div
        role="group"
        aria-label="思考与过程展示模式"
        className="hidden md:inline-flex items-center rounded-md border border-border-subtle bg-bg-surface p-0.5 text-[11px]"
      >
        {PROCESS_VISIBILITY_OPTIONS.map((option) => {
          const Icon = MODE_ICONS[option.id];
          const selected = option.id === mode;
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={selected}
              onClick={() => onChange(option.id)}
              title={`${option.label}：${option.description}${countSuffix}（快捷键 Shift+Cmd/Ctrl+E）`}
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
                selected
                  ? "bg-accent/15 font-medium text-accent"
                  : "text-text-tertiary hover:text-text-primary",
              )}
            >
              <Icon className="h-3 w-3 shrink-0" />
              <span>{option.shortLabel}</span>
              {selected && processCount > 0 && option.id !== "full" && (
                <span className="rounded bg-accent/15 px-1 font-mono text-[10px] leading-tight text-accent">
                  {processCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={() => onChange(nextProcessVisibilityMode(mode))}
        aria-label={`切换过程展示模式，当前：${activeOption.label}`}
        title={`${activeOption.label}：${activeOption.description}${countSuffix}。点击切换模式（Shift+Cmd/Ctrl+E）`}
        className={cn(
          "flex md:hidden items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors",
          mode !== "full"
            ? "border-accent/50 bg-accent/15 text-accent"
            : "border-border-subtle bg-bg-surface text-text-secondary hover:border-border-default hover:text-text-primary",
        )}
      >
        <ActiveIcon className="h-3 w-3 shrink-0" />
        <span>{activeOption.shortLabel}</span>
        {processCount > 0 && mode !== "full" && (
          <span className="font-mono text-[10px]">{processCount}</span>
        )}
      </button>
    </>
  );
});
