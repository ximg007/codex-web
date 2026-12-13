import { useMemo, useState } from "react";
import { Brain, Check, ChevronDown, Cpu, Search, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  customModelInfo,
  getKnownModels,
  getModelEffortOptions,
  getModelInfo,
  getProviderLabel,
  supportsReasoning,
  type ModelInfo,
} from "@/lib/models";
import { fastServiceTier, isFastTierId, LOGICAL_FAST_TIER } from "@/lib/service-tier";
import type { Model } from "@/lib/types";
import type { ThreadModel } from "@/hooks/useThreadModel";

interface ModelSelectorProps {
  value: ThreadModel;
  onChange: (model: ThreadModel) => void;
  serverModels?: Model[];
  effort?: string | null;
  onEffortChange?: (effort: string | null) => void;
  serviceTier?: string | null;
  onServiceTierChange?: (serviceTier: string | null) => void;
  disabled?: boolean;
}

const EFFORT_LABELS: Record<string, string> = {
  none: "无",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
  ultra: "超高",
  auto: "自动",
};

function formatEffortLabel(value: string | null | undefined): string {
  if (!value) return "自动";
  return EFFORT_LABELS[value] ?? value;
}

export default function ModelSelector({
  value,
  onChange,
  serverModels = [],
  effort = null,
  onEffortChange,
  serviceTier = null,
  onServiceTierChange,
  disabled,
}: ModelSelectorProps) {
  const [open, setOpen] = useState(false);
  const [effortOpen, setEffortOpen] = useState(false);
  const [customInput, setCustomInput] = useState("");
  const [query, setQuery] = useState("");

  const knownModels = useMemo(() => getKnownModels(), []);
  const hasServerCatalog = serverModels.length > 0;

  const isCurrentServerModel = (entry: Model) =>
    Boolean(value.model) && (entry.model === value.model || entry.id === value.model);

  const activeServerModel = useMemo(
    () => serverModels.find((entry) => entry.model === value.model || entry.id === value.model),
    [serverModels, value.model],
  );

  const selectedInfo = useMemo(() => {
    if (activeServerModel) {
      return {
        id: activeServerModel.model,
        label: activeServerModel.displayName || activeServerModel.model,
        provider: value.modelProvider,
        supportsReasoning: activeServerModel.supportedReasoningEfforts.length > 0,
      };
    }
    return getModelInfo(value.model) ?? customModelInfo(value.model, value.modelProvider);
  }, [activeServerModel, value]);

  // The live app-server catalog wins. The synced Magpie catalog covers the
  // offline case and models that the server list does not return.
  const effortOptions = useMemo(() => {
    if (activeServerModel) return activeServerModel.supportedReasoningEfforts ?? [];
    return getModelEffortOptions(value.model);
  }, [activeServerModel, value.model]);

  const fastTier = useMemo(
    () =>
      activeServerModel ? fastServiceTier(activeServerModel) : (getModelInfo(value.model)?.fastTier ?? null),
    [activeServerModel, value.model],
  );
  const fastEnabled = isFastTierId(serviceTier);

  const handleSelect = (modelId: string, provider: string) => {
    onChange({ model: modelId, modelProvider: provider });
    const matched = serverModels.find((entry) => entry.model === modelId || entry.id === modelId);
    if (onEffortChange) {
      if (matched) {
        onEffortChange(matched.defaultReasoningEffort || null);
      } else if (effort && !getModelEffortOptions(modelId).some((option) => option.reasoningEffort === effort)) {
        onEffortChange(null);
      }
    }
    setOpen(false);
    setCustomInput("");
    setQuery("");
  };

  const handleCustomAdd = () => {
    const trimmed = customInput.trim();
    if (!trimmed) return;
    onChange({ model: trimmed, modelProvider: "custom" });
    setOpen(false);
    setCustomInput("");
    setQuery("");
  };

  const filteredServerModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? serverModels.filter(
          (entry) =>
            entry.model.toLowerCase().includes(q) ||
            (entry.displayName || "").toLowerCase().includes(q) ||
            (entry.description || "").toLowerCase().includes(q),
        )
      : serverModels;
    return list.filter((entry) => !isCurrentServerModel(entry));
  }, [serverModels, query, value.model]);

  // Group the synced Magpie catalog by provider prefix.
  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, ModelInfo[]>();
    for (const m of knownModels) {
      if (q && !m.id.toLowerCase().includes(q) && !m.label.toLowerCase().includes(q)) continue;
      if (!map.has(m.provider)) map.set(m.provider, []);
      map.get(m.provider)!.push(m);
    }
    return Array.from(map.entries()).map(([provider, models]) => ({
      provider,
      label: getProviderLabel(provider),
      models,
    }));
  }, [knownModels, query]);

  return (
    <div className="flex items-center gap-1.5">
      <div className="relative">
      <button
        type="button"
        onClick={() => !disabled && setOpen((v) => !v)}
        disabled={disabled}
        className={cn(
          "flex items-center gap-1.5 rounded-md border border-border-subtle bg-bg-surface px-2 py-1 text-xs text-text-secondary hover:border-border-default hover:text-text-primary transition-colors",
          disabled && "opacity-50 cursor-not-allowed",
        )}
      >
        <Cpu className="h-3 w-3" />
        <span className="max-w-[130px] truncate">{selectedInfo.label || "默认模型"}</span>
        {!hasServerCatalog && value.model && !supportsReasoning(value.model) && (
          <span className="rounded bg-text-tertiary/10 px-1 text-[10px] text-text-tertiary">
            不支持推理
          </span>
        )}
        <ChevronDown className="h-3 w-3" />
      </button>

      {open && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => {
              setOpen(false);
              setQuery("");
            }}
          />
          <div className="absolute right-0 top-full z-50 mt-1 w-80 rounded-lg border border-border-default bg-bg-surface shadow-xl">
            {(hasServerCatalog || knownModels.length > 0) && (
              <div className="border-b border-border-subtle p-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-text-tertiary" />
                  <input
                    type="text"
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={`搜索 ${hasServerCatalog ? serverModels.length : knownModels.length} 个模型...`}
                    className="w-full rounded border border-border-subtle bg-bg-base py-1 pl-7 pr-2 text-xs text-text-primary placeholder:text-text-tertiary focus:border-accent/50 focus:outline-none"
                  />
                </div>
              </div>
            )}
            <div className="max-h-72 overflow-y-auto py-1">
              {value.model && (
                <div className="mb-1 border-b border-border-subtle pb-1">
                  <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-text-tertiary">
                    当前模型
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setQuery("");
                    }}
                    className="flex w-full items-center justify-between gap-2 bg-accent/10 px-2.5 py-1.5 text-left text-xs text-accent"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{selectedInfo.label}</div>
                      {activeServerModel?.description ? (
                        <div className="truncate text-[10px] text-accent/80">
                          {activeServerModel.description}
                        </div>
                      ) : (
                        <div className="truncate font-mono text-[10px] text-accent/80">
                          {value.model}
                        </div>
                      )}
                    </div>
                    <span className="flex shrink-0 items-center gap-1 rounded bg-accent/20 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                      <Check className="h-3 w-3" />
                      使用中
                    </span>
                  </button>
                </div>
              )}
              {hasServerCatalog ? (
                <div>
                  <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-text-tertiary">
                    可用模型 ({filteredServerModels.length})
                  </div>
                  {filteredServerModels.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => handleSelect(entry.model, value.modelProvider)}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-bg-elevated",
                        isCurrentServerModel(entry)
                          ? "text-accent"
                          : "text-text-secondary",
                      )}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium">{entry.displayName || entry.model}</div>
                        {entry.description && (
                          <div className="truncate text-[10px] text-text-tertiary">
                            {entry.description}
                          </div>
                        )}
                      </div>
                      <span className="flex shrink-0 items-center gap-1">
                        {fastServiceTier(entry) && (
                          <span className="rounded bg-accent/10 px-1 py-0.5 text-[10px] text-accent">Fast</span>
                        )}
                        {entry.isDefault && (
                          <span className="shrink-0 rounded bg-accent/10 px-1 py-0.5 text-[10px] text-accent">
                            默认
                          </span>
                        )}
                      </span>
                    </button>
                  ))}
                  {filteredServerModels.length === 0 && (
                    <div className="px-2.5 py-2 text-xs text-text-tertiary">
                      没有其他匹配的模型
                    </div>
                  )}
                </div>
              ) : (
                grouped.map((group) => (
                  <div key={group.provider}>
                    <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-text-tertiary">
                      {group.label}
                    </div>
                    {group.models.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => handleSelect(m.id, value.modelProvider)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs hover:bg-bg-elevated",
                          value.model === m.id
                            ? "text-accent"
                            : "text-text-secondary",
                        )}
                      >
                        <span className="truncate">{m.label}</span>
                        <span className="flex shrink-0 items-center gap-1">
                          {m.fastTier && (
                            <span className="rounded bg-accent/10 px-1 py-0.5 text-[10px] text-accent">Fast</span>
                          )}
                          {m.supportsReasoning && (
                            <span className="rounded bg-accent/10 px-1 text-[10px] text-accent">
                              支持推理
                            </span>
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                ))
              )}
              {!hasServerCatalog && grouped.length === 0 && (
                <div className="px-2.5 py-2 text-xs text-text-tertiary">没有匹配的模型</div>
              )}

              <div className="border-t border-border-subtle px-2 py-1">
                <div className="text-[10px] font-medium uppercase tracking-wider text-text-tertiary">
                  自定义
                </div>
                <div className="mt-1 flex gap-1">
                  <input
                    type="text"
                    value={customInput}
                    onChange={(e) => setCustomInput(e.target.value)}
                    placeholder="输入模型 ID"
                    className="flex-1 rounded border border-border-subtle bg-bg-base px-1.5 py-1 text-xs text-text-primary focus:border-accent/50 focus:outline-none"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleCustomAdd();
                    }}
                  />
                  <button
                    type="button"
                    onClick={handleCustomAdd}
                    className="rounded bg-accent/20 px-2 py-1 text-xs text-accent hover:bg-accent/30"
                  >
                    使用
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
      </div>

      {fastTier && onServiceTierChange && (
        <button
          type="button"
          aria-pressed={fastEnabled}
          aria-label={fastEnabled ? "Fast 模式已开启" : "Fast 模式已关闭"}
          title={fastTier.description || "Fast 模式"}
          disabled={disabled}
          onClick={() => onServiceTierChange(fastEnabled ? null : LOGICAL_FAST_TIER)}
          className={cn(
            "flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors",
            fastEnabled
              ? "border-accent/50 bg-accent/15 text-accent"
              : "border-border-subtle bg-bg-surface text-text-secondary hover:border-border-default hover:text-text-primary",
            disabled && "cursor-not-allowed opacity-50",
          )}
        >
          <Zap className="h-3 w-3" />
          <span>Fast</span>
        </button>
      )}

      {effortOptions.length > 0 && onEffortChange && (
        <div className="relative">
          <button
            type="button"
            onClick={() => !disabled && setEffortOpen((prev) => !prev)}
            disabled={disabled}
            className={cn(
              "flex items-center gap-1 rounded-md border border-border-subtle bg-bg-surface px-2 py-1 text-xs text-text-secondary hover:border-border-default hover:text-text-primary transition-colors",
              disabled && "opacity-50 cursor-not-allowed",
            )}
            title="推理强度"
          >
            <Brain className="h-3 w-3 text-accent" />
            <span>{formatEffortLabel(effort || activeServerModel?.defaultReasoningEffort)}</span>
            <ChevronDown className="h-3 w-3" />
          </button>
          {effortOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setEffortOpen(false)} />
              <div className="absolute right-0 top-full z-50 mt-1 w-48 rounded-lg border border-border-default bg-bg-surface py-1 shadow-xl">
                {effortOptions.map((option) => (
                  <button
                    key={option.reasoningEffort}
                    type="button"
                    onClick={() => {
                      onEffortChange(option.reasoningEffort);
                      setEffortOpen(false);
                    }}
                    className={cn(
                      "flex w-full flex-col px-2.5 py-1.5 text-left text-xs hover:bg-bg-elevated",
                      effort === option.reasoningEffort ? "text-accent" : "text-text-secondary",
                    )}
                  >
                    <span className="font-medium">{formatEffortLabel(option.reasoningEffort)}</span>
                    {option.description && (
                      <span className="text-[10px] text-text-tertiary">{option.description}</span>
                    )}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
