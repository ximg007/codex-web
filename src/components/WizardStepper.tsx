import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export interface WizardStepItem {
  step: 1 | 2 | 3;
  title: string;
  hint: string;
}

export function WizardStepper({
  steps,
  currentStep,
  onSelectStep,
}: {
  steps: WizardStepItem[];
  currentStep: 1 | 2 | 3;
  onSelectStep?: (step: 1 | 2 | 3) => void;
}) {
  return (
    <div className="grid grid-cols-3 gap-2" role="tablist" aria-label="向导步骤">
      {steps.map((item) => {
        const active = item.step === currentStep;
        const done = item.step < currentStep;
        return (
          <button
            key={item.step}
            type="button"
            onClick={() => onSelectStep?.(item.step)}
            className={cn(
              "flex items-center gap-2 rounded-md border px-2.5 py-2 text-left transition-colors",
              active
                ? "border-accent bg-accent-dim text-text-primary"
                : done
                  ? "border-accent/40 bg-bg-base text-text-secondary hover:bg-bg-elevated"
                  : "border-border-subtle bg-bg-base/60 text-text-tertiary hover:text-text-secondary",
            )}
          >
            <span
              className={cn(
                "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-medium",
                active
                  ? "bg-accent text-bg-base"
                  : done
                    ? "bg-accent/20 text-accent"
                    : "bg-bg-elevated text-text-tertiary",
              )}
            >
              {done ? <Check className="h-3 w-3" /> : item.step}
            </span>
            <div className="min-w-0">
              <div className="truncate text-xs font-medium">{item.title}</div>
              <div className="hidden truncate text-[10px] opacity-75 sm:block">{item.hint}</div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
