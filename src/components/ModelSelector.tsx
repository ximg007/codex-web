import { useMemo, useState } from "react";
import { Brain, Check, ChevronDown, ChevronRight, Cpu, Search, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  customModelInfo,
  filterModels,
  getKnownModels,
  getModelEffortOptions,
  getModelInfo,
  providerOfModelId,
  supportsReasoning,
  type ModelInfo,
} from "@/lib/models";
import { fastServiceTier, isFastTierId, LOGICAL_FAST_TIER } from "@/lib/service-tier";
import { useModelCatalogVersion } from "@/lib/magpie-sync";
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

function formatEffortSummary(efforts: readonly string[]): string {
  return efforts.map((level) => formatEffortLabel(level)).join("/");
}

/**
 * Map a live app-server entry onto the catalog shape so both sources share one
 * provider tree. Server efforts win; the synced Magpie catalog fills gaps.
 */
function serverModelInfo(entry: Model): ModelInfo {
  const id = entry.model || entry.id;
  const catalog = getModelInfo(id);
  const serverEfforts = (entry.supportedReasoningEfforts ?? []).map((option) => String(option.reasoningEffort));
  const reasoningEfforts = serverEfforts.length > 0 ? serverEfforts : [...(catalog?.reasoningEfforts ?? [])];
  const hasServerTierFields =
    entry.serviceTiers !== undefined || entry.additionalSpeedTiers !== undefined;
  const resolvedFastTier =
    fastServiceTier(entry) ?? (hasServerTierFields ? null : (catalog?.fastTier ?? null));
  return {
    id,
    label: entry.displayName || catalog?.label || id,
    provider: providerOfModelId(id),
    supportsReasoning: reasoningEfforts.length > 0 || Boolean(catalog?.supportsReasoning),
    reasoningEfforts,
    fastTier: resolvedFastTier,
    contextWindow: catalog?.contextWindow ?? null,
    description: entry.description || undefined,
    isDefault: Boolean(entry.isDefault),
  };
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
  const [activeProvider, setActiveProvider] = useState<string | null>(null);

  const hasServerCatalog = serverModels.length > 0;

  const activeServerModel = useMemo(
    () => serverModels.find((entry) => entry.model === value.model || entry.id === value.model),
    [serverModels, value.model],
  );

  // Live app-server entries win for the models they list; models that only the
  // synced Magpie catalog knows (just added upstream, app-server list not yet
  // refreshed) are appended so a sync shows up in the picker right away.
  const catalogVersion = useModelCatalogVersion();
  const catalog = useMemo<ModelInfo[]>(() => {
    void catalogVersion;
    const synced = getKnownModels();
    if (!hasServerCatalog) return synced;
    const fromServer = serverModels.map(serverModelInfo);
    const seen = new Set(fromServer.map((model) => model.id));
    return [...fromServer, ...synced.filter((model) => !seen.has(model.id))];
  }, [hasServerCatalog, serverModels, catalogVersion]);

  // Provider -> models tree, without models that have no reasoning levels.
  const pickable = useMemo(() => filterModels(catalog), [catalog]);
  const pickableCount = useMemo(() => pickable.reduce((sum, group) => sum + group.models.length, 0), [pickable]);
  const tree = useMemo(() => (query.trim() ? filterModels(catalog, query) : pickable), [catalog, pickable, query]);

  const currentProvider = useMemo(
    () => tree.find((group) => group.models.some((model) => model.id === value.model))?.id ?? null,
    [tree, value.model],
  );
  const shownGroup =
    tree.find((group) => group.id === activeProvider) ??
    tree.find((group) => group.id === currentProvider) ??
    tree[0];

  const selectedLabel = activeServerModel
    ? activeServerModel.displayName || activeServerModel.model
    : (getModelInfo(value.model) ?? customModelInfo(value.model, value.modelProvider)).label;

  const effortOptions = useMemo(() => {
    const fromServer = activeServerModel?.supportedReasoningEfforts ?? [];
    return fromServer.length > 0 ? fromServer : getModelEffortOptions(value.model);
  }, [activeServerModel, value.model]);

  const fastTier = useMemo(
    () =>
      activeServerModel ? fastServiceTier(activeServerModel) : (getModelInfo(value.model)?.fastTier ?? null),
    [activeServerModel, value.model],
  );
  const fastEnabled = isFastTierId(serviceTier);
  const activeEffort = effort || activeServerModel?.defaultReasoningEffort || null;
  const activeEffortSummary = useMemo(
    () => formatEffortSummary(effortOptions.map((option) => String(option.reasoningEffort))),
    [effortOptions],
  );

  const closeMenu = () => {
    setOpen(false);
    setQuery("");
    setCustomInput("");
    setActiveProvider(null);
  };

  const handleSelect = (modelId: string) => {
    onChange({ model: modelId, modelProvider: value.modelProvider });
    const matched = serverModels.find((entry) => entry.model === modelId || entry.id === modelId);
    if (onEffortChange) {
      if (matched) {
        onEffortChange(matched.defaultReasoningEffort || null);
      } else if (effort && !getModelEffortOptions(modelId).some((option) => option.reasoningEffort === effort)) {
        onEffortChange(null);
      }
    }
    closeMenu();
  };

  const handleCustomAdd = () => {
    const trimmed = customInput.trim();
    if (!trimmed) return;
    onChange({ model: trimmed, modelProvider: "custom" });
    closeMenu();
  };

  return (
    <div className="flex items-center gap-1.5">
      <div className="relative">
        <button
          type="button"
          onClick={() => !disabled && (open ? closeMenu() : setOpen(true))}
          disabled={disabled}
          className={cn(
            "flex items-center gap-1.5 rounded-md border border-border-subtle bg-bg-surface px-2 py-1 text-xs text-text-secondary hover:border-border-default hover:text-text-primary transition-colors",
            disabled && "opacity-50 cursor-not-allowed",
          )}
        >
          <Cpu className="h-3 w-3" />
          <span className="max-w-[130px] truncate">{selectedLabel || "默认模型"}</span>
          {!hasServerCatalog && value.model && !supportsReasoning(value.model) && (
            <span className="rounded bg-text-tertiary/10 px-1 text-[10px] text-text-tertiary">不支持推理</span>
          )}
          <ChevronDown className="h-3 w-3" />
        </button>

        {open && (
          <>
            <div className="fixed inset-0 z-40" onClick={closeMenu} />
            <div className="absolute right-0 top-full z-50 mt-1 w-[34rem] max-w-[calc(100vw-1rem)] rounded-lg border border-border-default bg-bg-surface shadow-xl">
              <div className="border-b border-border-subtle p-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-text-tertiary" />
                  <input
                    type="text"
                    autoFocus
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setActiveProvider(null);
                    }}
                    placeholder={`搜索 ${pickableCount} 个模型...`}
                    className="w-full rounded border border-border-subtle bg-bg-base py-1 pl-7 pr-2 text-xs text-text-primary placeholder:text-text-tertiary focus:border-accent/50 focus:outline-none"
                  />
                </div>
              </div>

              {value.model && (
                <div className="border-b border-border-subtle py-1">
                  <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-text-tertiary">
                    当前模型
                  </div>
                  <button
                    type="button"
                    onClick={closeMenu}
                    className="flex w-full items-center justify-between gap-2 bg-accent/10 px-2.5 py-1.5 text-left text-xs text-accent"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{selectedLabel}</div>
                      {activeServerModel?.description ? (
                        <div className="truncate text-[10px] text-accent/80">{activeServerModel.description}</div>
                      ) : (
                        <div className="truncate font-mono text-[10px] text-accent/80">{value.model}</div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {fastTier && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-accent/15 px-1 py-0.5 text-[10px] text-accent">
                          <Zap className="h-2.5 w-2.5" />
                          {fastEnabled ? "Fast 已开" : "Fast"}
                        </span>
                      )}
                      {(activeEffort || activeEffortSummary) && (
                        <span
                          title={activeEffortSummary ? `支持推理强度: ${activeEffortSummary}` : undefined}
                          className="inline-flex items-center gap-0.5 rounded bg-accent/15 px-1 py-0.5 text-[10px] text-accent"
                        >
                          <Brain className="h-2.5 w-2.5" />
                          推理·{activeEffort ? formatEffortLabel(activeEffort) : activeEffortSummary}
                        </span>
                      )}
                      <span className="flex shrink-0 items-center gap-1 rounded bg-accent/20 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                        <Check className="h-3 w-3" />
                        使用中
                      </span>
                    </div>
                  </button>
                </div>
              )}

              {tree.length === 0 ? (
                <div className="px-2.5 py-3 text-xs text-text-tertiary">没有匹配的模型</div>
              ) : (
                <div className="flex h-72">
                  <div className="flex w-44 shrink-0 flex-col border-r border-border-subtle">
                    <div
                      data-testid="provider-level-header"
                      className="flex items-center justify-between border-b border-border-subtle px-2.5 py-1 text-[10px] font-medium text-text-tertiary"
                    >
                      <span>一级·供应商</span>
                      <span className="font-mono">{tree.length}</span>
                    </div>
                    <div
                      role="tablist"
                      aria-orientation="vertical"
                      aria-label="供应商"
                      className="flex-1 overflow-y-auto py-1"
                    >
                      {tree.map((group) => {
                        const active = group.id === shownGroup?.id;
                        return (
                          <button
                            key={group.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => setActiveProvider(group.id)}
                            onMouseEnter={() => setActiveProvider(group.id)}
                            className={cn(
                              "flex w-full items-center justify-between gap-1 px-2.5 py-1.5 text-left text-xs hover:bg-bg-elevated",
                              active ? "bg-bg-elevated text-text-primary" : "text-text-secondary",
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              {group.id === currentProvider && (
                                <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                              )}
                              <span className="truncate">{group.label}</span>
                            </span>
                            <span className="flex shrink-0 items-center gap-0.5 font-mono text-[10px] text-text-tertiary">
                              {group.models.length}
                              <ChevronRight className="h-3 w-3" />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex min-w-0 flex-1 flex-col">
                    <div
                      data-testid="model-level-header"
                      className="flex items-center justify-between gap-2 border-b border-border-subtle px-2.5 py-1 text-[10px] font-medium text-text-tertiary"
                    >
                      <span className="truncate">二级·{shownGroup?.label}</span>
                      <span className="shrink-0 font-mono">{shownGroup?.models.length ?? 0} 个模型</span>
                    </div>
                    <div role="tabpanel" aria-label={shownGroup?.label} className="min-w-0 flex-1 overflow-y-auto py-1">
                      {shownGroup?.models.map((model) => {
                        const isCurrent = model.id === value.model;
                        const effortSummary = formatEffortSummary(model.reasoningEfforts);
                        return (
                          <button
                            key={model.id}
                            type="button"
                            onClick={() => handleSelect(model.id)}
                            className={cn(
                              "flex w-full flex-col gap-0.5 px-2.5 py-1.5 text-left text-xs hover:bg-bg-elevated",
                              isCurrent ? "text-accent" : "text-text-secondary",
                            )}
                          >
                            <div className="flex w-full items-center justify-between gap-2">
                              <span className="min-w-0 truncate font-medium">{model.label}</span>
                              <span className="flex shrink-0 items-center gap-1">
                                {model.fastTier && (
                                  <span
                                    title={model.fastTier.description || "支持 Fast 模式"}
                                    className="inline-flex items-center gap-0.5 rounded bg-accent/10 px-1 py-0.5 text-[10px] text-accent"
                                  >
                                    <Zap className="h-2.5 w-2.5" />
                                    Fast
                                  </span>
                                )}
                                {model.isDefault && (
                                  <span className="rounded bg-accent/10 px-1 py-0.5 text-[10px] text-accent">默认</span>
                                )}
                                {isCurrent && <Check className="h-3 w-3" />}
                              </span>
                            </div>
                            <div className="flex w-full items-center justify-between gap-2">
                              <span className="min-w-0 truncate font-mono text-[10px] text-text-tertiary">
                                {model.id}
                              </span>
                              {effortSummary && (
                                <span
                                  title={`推理强度: ${effortSummary}`}
                                  className="inline-flex shrink-0 items-center gap-0.5 rounded bg-accent/10 px-1 py-0.5 text-[10px] text-accent"
                                >
                                  <Brain className="h-2.5 w-2.5" />
                                  推理·{effortSummary}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              <div className="border-t border-border-subtle px-2 py-1">
                <div className="text-[10px] font-medium uppercase tracking-wider text-text-tertiary">自定义</div>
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
