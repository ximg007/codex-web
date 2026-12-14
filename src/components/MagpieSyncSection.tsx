import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, Cpu, Loader2, RefreshCw, RotateCcw, Save } from "lucide-react";
import {
  fetchMagpieSync,
  runMagpieSync,
  updateMagpieSync,
  type MagpieSyncConfig,
  type MagpieSyncLogEntry,
  type MagpieSyncState,
} from "@/lib/gateway-api";
import { applyMagpieSyncState, useModelCatalogVersion } from "@/lib/magpie-sync";
import { getKnownModels, getKnownProviders } from "@/lib/models";
import { cn } from "@/lib/utils";

interface Draft {
  enabled: boolean;
  gatewayUrl: string;
  intervalMinutes: string;
  defaultModel: string;
}

const FIELD_LABELS: Record<string, string> = {
  enabled: "同步开关",
  gatewayUrl: "网关地址",
  intervalMinutes: "同步间隔",
  defaultModel: "默认模型",
};

const ACTOR_LABELS: Record<string, string> = { ui: "界面", manual: "手动", auto: "自动" };

const INPUT_CLASS =
  "w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary focus:border-accent/50 focus:outline-none disabled:opacity-50";

function toDraft(config: MagpieSyncConfig): Draft {
  return {
    enabled: config.enabled,
    gatewayUrl: config.gatewayUrl,
    intervalMinutes: String(config.intervalMinutes),
    defaultModel: config.defaultModel,
  };
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function formatTime(ms: number | null | undefined): string {
  if (!ms) return "—";
  const date = new Date(ms);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatValue(field: string, value: unknown): string {
  if (field === "enabled") return value ? "开" : "关";
  if (field === "gatewayUrl") return (value as string) || "自动检测";
  if (field === "intervalMinutes") return value === 0 ? "仅手动" : `${String(value)} 分钟`;
  return String(value);
}

/** The model new threads use instead of the default while the catalog does not list it, else null. */
function standInModel(state: {
  config: { defaultModel: string };
  status: { effectiveDefaultModel?: string };
}): string | null {
  const effective = state.status.effectiveDefaultModel;
  return effective && effective !== state.config.defaultModel ? effective : null;
}

export function describeLogEntry(entry: MagpieSyncLogEntry): string {
  const actor = ACTOR_LABELS[entry.actor ?? ""] ?? "";
  if (entry.kind === "migrate") {
    return entry.from === "env" ? "首次启用：已从环境变量迁移旧配置" : "已升级旧版配置格式";
  }
  if (entry.kind === "config") {
    const changes = (entry.changes ?? []).map(
      (change) =>
        `${FIELD_LABELS[change.field] ?? change.field}：${formatValue(change.field, change.from)} → ${formatValue(change.field, change.to)}`,
    );
    return `${actor}修改 ${changes.join("；")}`;
  }
  if (entry.kind === "side_task") {
    return `Tab 补全 / 配置意图的默认模型连续两次同步不在目录中：${(entry.missing ?? []).join("、")}；已自动改用目录中的快速模型`;
  }
  if (entry.error) return `${actor}同步失败：${entry.error}`;
  if (entry.initial) return `${actor}同步：${entry.modelCount ?? 0} 个模型`;
  const added = entry.added ?? [];
  const removed = entry.removed ?? [];
  return [
    `${actor}同步：${entry.modelCount ?? 0} 个模型 · +${added.length} −${removed.length}`,
    added.length > 0 ? `新增 ${added.join("、")}` : "",
    removed.length > 0 ? `移除 ${removed.join("、")}` : "",
  ]
    .filter(Boolean)
    .join("；");
}

/** 配置 → Magpie 模型同步: switch, address, interval, default model, sync now, change log. */
export default function MagpieSyncSection() {
  const [state, setState] = useState<MagpieSyncState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "sync" | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const catalogVersion = useModelCatalogVersion();

  const accept = useCallback((next: MagpieSyncState) => {
    applyMagpieSyncState(next);
    setState(next);
    setDraft(toDraft(next.config));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchMagpieSync(controller.signal)
      .then(accept)
      .catch((e) => {
        if (e instanceof Error && e.name === "AbortError") return;
        setLoadError(errorText(e));
      });
    return () => controller.abort();
  }, [accept]);

  const modelGroups = useMemo(() => {
    void catalogVersion;
    const labels = new Map(getKnownProviders().map((provider) => [provider.id, provider.label]));
    const buckets = new Map<string, { id: string; label: string }[]>();
    for (const model of getKnownModels()) {
      const bucket = buckets.get(model.provider) ?? [];
      bucket.push({ id: model.id, label: model.label });
      buckets.set(model.provider, bucket);
    }
    return [...buckets].map(([id, models]) => ({ id, label: labels.get(id) ?? id, models }));
  }, [catalogVersion]);

  if (!state || !draft) {
    return (
      <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
        <SectionTitle />
        {loadError ? (
          <div className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            获取同步配置失败：{loadError}
          </div>
        ) : (
          <div className="flex items-center gap-2 py-2 text-xs text-text-secondary">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在获取同步配置...
          </div>
        )}
      </section>
    );
  }

  const saved = toDraft(state.config);
  const dirty = (Object.keys(saved) as (keyof Draft)[]).some((key) => saved[key] !== draft[key]);
  const defaultInCatalog = modelGroups.some((group) => group.models.some((model) => model.id === draft.defaultModel));
  const { status, catalog } = state;
  const statusText = !state.config.enabled
    ? `已关闭 · 使用内置模型目录（${getKnownModels().length} 个）`
    : status.syncing
      ? "正在同步..."
      : status.lastSyncAt
        ? `上次同步 ${formatTime(status.lastSyncAt)} · ${status.modelCount} 个模型 · +${catalog?.added.length ?? 0} −${catalog?.removed.length ?? 0}`
        : "尚未同步";

  const save = async () => {
    const interval = draft.intervalMinutes.trim() === "" ? Number.NaN : Number(draft.intervalMinutes);
    setBusy("save");
    setNotice(null);
    try {
      const next = await updateMagpieSync({
        enabled: draft.enabled,
        gatewayUrl: draft.gatewayUrl,
        intervalMinutes: interval,
        defaultModel: draft.defaultModel,
      });
      accept(next);
      setNotice(
        next.config.enabled && next.status.lastError
          ? { ok: false, message: `已保存，但同步失败：${next.status.lastError}` }
          : { ok: true, message: "已保存，立即生效" },
      );
    } catch (e) {
      setNotice({ ok: false, message: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const syncNow = async () => {
    setBusy("sync");
    setNotice(null);
    try {
      const next = await runMagpieSync();
      accept(next);
      setNotice(
        next.status.lastError
          ? { ok: false, message: `同步失败：${next.status.lastError}` }
          : { ok: true, message: `已同步 ${next.status.modelCount} 个模型` },
      );
    } catch (e) {
      setNotice({ ok: false, message: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });

  return (
    <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle />
        <span className="rounded-full border border-border-default bg-bg-elevated px-2 py-0.5 font-mono text-[11px] text-text-secondary">
          {statusText}
        </span>
      </div>

      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-xs font-medium text-text-primary">从 Magpie 同步模型列表</div>
          <div className="text-[11px] text-text-tertiary">关闭后使用内置目录，默认模型照常生效</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.enabled}
          aria-label="从 Magpie 同步模型列表"
          onClick={() => set({ enabled: !draft.enabled })}
          className={cn(
            "relative h-5 w-9 shrink-0 rounded-full transition-colors",
            draft.enabled ? "bg-accent" : "bg-border-default",
          )}
        >
          <span
            className={cn(
              "absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all",
              draft.enabled ? "left-[18px]" : "left-0.5",
            )}
          />
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1" htmlFor="magpie-sync-gateway">
          <span className="text-[11px] text-text-secondary">网关地址</span>
          <input
            id="magpie-sync-gateway"
            type="text"
            value={draft.gatewayUrl}
            disabled={!draft.enabled}
            onChange={(e) => set({ gatewayUrl: e.target.value })}
            placeholder={`留空自动检测${state.gatewayUrl ? `：${state.gatewayUrl}` : "（未检测到 Magpie）"}`}
            className={INPUT_CLASS}
          />
        </label>
        <label className="space-y-1" htmlFor="magpie-sync-interval">
          <span className="text-[11px] text-text-secondary">同步间隔（分钟，0 = 仅手动）</span>
          <input
            id="magpie-sync-interval"
            type="number"
            min={0}
            max={1440}
            step={1}
            value={draft.intervalMinutes}
            disabled={!draft.enabled}
            onChange={(e) => set({ intervalMinutes: e.target.value })}
            className={INPUT_CLASS}
          />
        </label>
        <label className="space-y-1 sm:col-span-2" htmlFor="magpie-sync-default-model">
          <span className="text-[11px] text-text-secondary">新对话默认模型</span>
          <select
            id="magpie-sync-default-model"
            aria-label="默认模型"
            value={draft.defaultModel}
            onChange={(e) => set({ defaultModel: e.target.value })}
            className={INPUT_CLASS}
          >
            {!defaultInCatalog && <option value={draft.defaultModel}>{draft.defaultModel}（不在目录中）</option>}
            {modelGroups.map((group) => (
              <optgroup key={group.id} label={group.label}>
                {group.models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label} · {model.id}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      </div>

      {status.defaultModelMissing && (
        <div className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] text-warning">
          默认模型 {state.config.defaultModel} 已连续两次同步不在 Magpie 目录中，建议改选一个。
          {standInModel(state) && `新对话目前临时改用 ${standInModel(state)}。`}
        </div>
      )}
      {!status.defaultModelMissing && standInModel(state) && (
        <div className="text-[11px] text-text-tertiary">
          默认模型 {state.config.defaultModel} 本次同步暂未出现在目录中，新对话临时改用 {standInModel(state)}
          ；它回到目录后自动恢复。
        </div>
      )}
      {state.config.enabled && status.lastError && !notice && (
        <div className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-[11px] text-danger">
          上次同步失败：{status.lastError}（已保留上次的模型目录）
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {dirty && <span className="mr-auto text-[11px] text-warning">有未保存的修改</span>}
        <button
          type="button"
          onClick={() => setDraft(toDraft(state.defaults))}
          disabled={busy !== null}
          className="flex items-center gap-1.5 rounded-md border border-border-default px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-elevated disabled:opacity-40"
        >
          <RotateCcw className="h-3 w-3" />
          恢复默认
        </button>
        <button
          type="button"
          onClick={syncNow}
          disabled={busy !== null || !state.config.enabled}
          className="flex items-center gap-1.5 rounded-md border border-border-default px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-elevated disabled:opacity-40"
        >
          <RefreshCw className={cn("h-3 w-3", busy === "sync" && "animate-spin")} />
          立即同步
        </button>
        <button
          type="button"
          onClick={save}
          disabled={busy !== null || !dirty}
          className="flex items-center gap-1.5 rounded-md bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30 disabled:opacity-40"
        >
          {busy === "save" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
          保存
        </button>
      </div>

      {notice && (
        <div
          className={cn(
            "flex items-center gap-1.5 rounded-md px-3 py-2 text-xs",
            notice.ok
              ? "border border-success/30 bg-success/10 text-success"
              : "border border-danger/30 bg-danger/10 text-danger",
          )}
        >
          {notice.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertCircle className="h-3.5 w-3.5" />}
          <span className="min-w-0 break-words">{notice.message}</span>
        </div>
      )}

      {state.log.length > 0 && (
        <details className="text-[11px] text-text-secondary">
          <summary className="cursor-pointer select-none text-text-tertiary">变更记录（{state.log.length}）</summary>
          <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
            {state.log.map((entry, index) => (
              <li key={`${entry.at}-${index}`} className="flex gap-2">
                <span className="shrink-0 font-mono text-text-tertiary">{formatTime(entry.at)}</span>
                <span
                  className={cn(
                    "min-w-0 break-words",
                    entry.error && "text-danger",
                    entry.kind === "side_task" && "text-warning",
                  )}
                >
                  {describeLogEntry(entry)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function SectionTitle() {
  return (
    <div className="flex items-center gap-2">
      <Cpu className="h-3.5 w-3.5 text-accent" />
      <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">Magpie 模型同步</h2>
    </div>
  );
}
