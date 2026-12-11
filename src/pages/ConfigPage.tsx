import { useCallback, useEffect, useState } from "react";
import { Loader2, Settings, Save, CheckCircle2, AlertCircle, Cpu, RefreshCw } from "lucide-react";
import { useCodex } from "@/contexts/CodexContext";
import { cn } from "@/lib/utils";

export default function ConfigPage() {
  const { client, initialized, serverInfo, models, refreshConfig, refreshModels } = useCodex();
  const [configData, setConfigData] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [keyPath, setKeyPath] = useState("model_reasoning_effort");
  const [rawValue, setRawValue] = useState("\"medium\"");
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ ok: boolean; message: string } | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const cfg = await client.readConfig();
      setConfigData(cfg);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (!initialized) return;
    loadConfig();
  }, [initialized, loadConfig]);

  const handleWriteKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedKey = keyPath.trim();
    if (!trimmedKey) {
      setSaveStatus({ ok: false, message: "Key path cannot be empty (root overwrite is disabled for safety)." });
      return;
    }
    setSaving(true);
    setSaveStatus(null);
    try {
      const parsedValue = JSON.parse(rawValue);
      await client.writeConfigValue(trimmedKey, parsedValue, "replace");
      await Promise.all([loadConfig(), refreshConfig()]);
      setSaveStatus({ ok: true, message: `Updated "${trimmedKey}" successfully` });
    } catch (e) {
      if (e instanceof SyntaxError) {
        setSaveStatus({ ok: false, message: `Value must be valid JSON (e.g. "high", true, null): ${e.message}` });
      } else {
        setSaveStatus({ ok: false, message: String(e) });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 items-center justify-between border-b border-border-subtle px-4 pl-12 lg:pl-4">
        <h1 className="text-sm font-medium text-text-primary">Configuration</h1>
        <button
          onClick={() => {
            loadConfig();
            refreshModels();
          }}
          className="flex items-center gap-1.5 rounded-md bg-bg-elevated px-2.5 py-1.5 text-xs text-text-secondary hover:text-text-primary"
        >
          <RefreshCw className="h-3 w-3" /> Refresh
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-3xl space-y-4">
          <div className="rounded-lg border border-border-subtle bg-bg-surface p-4">
            <h2 className="mb-3 text-xs font-medium uppercase tracking-wide text-text-tertiary">
              Server
            </h2>
            <dl className="space-y-2">
              <div className="flex justify-between text-sm">
                <dt className="text-text-secondary">User Agent</dt>
                <dd className="font-mono text-text-primary">{serverInfo?.userAgent ?? "—"}</dd>
              </div>
              <div className="flex justify-between text-sm">
                <dt className="text-text-secondary">Platform</dt>
                <dd className="font-mono text-text-primary">
                  {serverInfo ? `${serverInfo.platformOs} / ${serverInfo.platformFamily}` : "—"}
                </dd>
              </div>
              <div className="flex justify-between text-sm">
                <dt className="text-text-secondary">Codex Home</dt>
                <dd className="truncate font-mono text-text-primary">{serverInfo?.codexHome ?? "—"}</dd>
              </div>
              <div className="flex justify-between text-sm">
                <dt className="text-text-secondary">Available Models</dt>
                <dd className="flex items-center gap-1 font-mono text-text-primary">
                  <Cpu className="h-3.5 w-3.5 text-accent" />
                  {models.length}
                </dd>
              </div>
            </dl>
          </div>

          <form
            onSubmit={handleWriteKey}
            className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3"
          >
            <div className="flex items-center gap-2">
              <Settings className="h-3.5 w-3.5 text-accent" />
              <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                Update Scoped Config Key
              </h2>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={keyPath}
                onChange={(e) => setKeyPath(e.target.value)}
                placeholder="e.g. model_reasoning_effort"
                className="rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary focus:border-accent/50 focus:outline-none"
              />
              <input
                type="text"
                value={rawValue}
                onChange={(e) => setRawValue(e.target.value)}
                placeholder='JSON value, e.g. "high" or null'
                className="rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary focus:border-accent/50 focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-text-tertiary">
                Writes a single key via <code className="font-mono">config/value/write</code> without overwriting unrelated settings.
              </span>
              <button
                type="submit"
                disabled={saving}
                className="flex shrink-0 items-center gap-1.5 rounded-md bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30 disabled:opacity-40"
              >
                {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                Apply
              </button>
            </div>
            {saveStatus && (
              <div
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-2 text-xs",
                  saveStatus.ok
                    ? "border border-success/30 bg-success/10 text-success"
                    : "border border-danger/30 bg-danger/10 text-danger",
                )}
              >
                {saveStatus.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5" />
                )}
                {saveStatus.message}
              </div>
            )}
          </form>

          <div className="rounded-lg border border-border-subtle bg-bg-surface p-4">
            <div className="mb-3 flex items-center gap-2">
              <Settings className="h-3.5 w-3.5 text-text-tertiary" />
              <h2 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                Resolved Configuration (Read-Only)
              </h2>
            </div>

            {loading && (
              <div className="flex items-center gap-2 py-8 text-sm text-text-secondary">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading config...
              </div>
            )}

            {error && (
              <div className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
                {error}
              </div>
            )}

            {!loading && !error && !!configData && (
              <pre className="max-h-[420px] overflow-auto rounded-md bg-bg-base p-3 font-mono text-xs text-text-secondary">
                {JSON.stringify(configData, null, 2)}
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
