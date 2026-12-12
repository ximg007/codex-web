import { useCallback, useEffect, useState } from "react";
import {
  Sparkles,
  RefreshCw,
  Check,
  X,
  ShieldCheck,
  Search,
  ChevronRight,
  FileCode2,
  Scale,
  BookOpen,
  AlertCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";

export interface EvolutionCandidate {
  candidateId: string;
  kind: "skill" | "policy" | "memory";
  sourceEpisodeIds: string[];
  targetPath: string;
  diffOrContent: string;
  evalScore: {
    evaluatedEpisodes?: number;
    matchedEpisodes?: number;
    estimatedApprovalsSaved?: number;
    estimatedRetriesAddressed?: number;
    recommendation?: string;
  } | null;
  status: "draft" | "verified" | "applied" | "rejected";
  createdAt: number;
}

export interface EpisodeRecord {
  episodeId: string;
  runId: string;
  threadId: string;
  cwd: string | null;
  intentSummary: string;
  toolCount: number;
  retryCount: number;
  approvalCount: number;
  compacted: boolean;
  diffFilesCount: number;
  outcome: string;
  frictionTags: string[];
  evidenceGaps: string[];
  createdAt: number;
}

const KIND_META: Record<string, { label: string; icon: typeof Sparkles; tone: string }> = {
  skill: { label: "SKILL.md", icon: FileCode2, tone: "text-accent bg-accent/15" },
  policy: { label: "Policy Rule", icon: Scale, tone: "text-info bg-info/15" },
  memory: { label: "Memory Note", icon: BookOpen, tone: "text-warning bg-warning/15" },
};

const STATUS_TONE: Record<string, string> = {
  draft: "bg-warning/15 text-warning",
  verified: "bg-info/15 text-info",
  applied: "bg-accent/15 text-accent",
  rejected: "bg-bg-elevated text-text-tertiary",
};

export function EvolutionInbox() {
  const [candidates, setCandidates] = useState<EvolutionCandidate[]>([]);
  const [episodes, setEpisodes] = useState<EpisodeRecord[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [distilling, setDistilling] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [gatewayUnavailable, setGatewayUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadData = useCallback(async (searchText = "") => {
    setLoading(true);
    setError(null);
    try {
      const [candResp, epResp] = await Promise.all([
        fetch("/api/gateway/candidates"),
        fetch(`/api/gateway/episodes?q=${encodeURIComponent(searchText)}&limit=15`),
      ]);
      if (!candResp.ok || !epResp.ok) {
        setGatewayUnavailable(true);
        return;
      }
      const candJson = await candResp.json();
      const epJson = await epResp.json();
      setGatewayUnavailable(false);
      setCandidates(Array.isArray(candJson.candidates) ? candJson.candidates : []);
      setEpisodes(Array.isArray(epJson.episodes) ? epJson.episodes : []);
    } catch {
      setGatewayUnavailable(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData("");
  }, [loadData]);

  const handleDistill = async () => {
    setDistilling(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch("/api/gateway/evolution/distill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ minEpisodes: 2 }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || "Distillation failed");
      const count = Array.isArray(json.created) ? json.created.length : 0;
      setNotice(
        count > 0
          ? `Distilled ${count} new candidate${count === 1 ? "" : "s"} from ${json.scannedEpisodes ?? 0} episodes.`
          : `Scanned ${json.scannedEpisodes ?? 0} episodes; no new candidates met evidence threshold.`,
      );
      await loadData(query);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDistilling(false);
    }
  };

  const handleCandidateAction = async (
    candidateId: string,
    action: "verify" | "apply" | "reject",
  ) => {
    setBusyId(candidateId);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch(`/api/gateway/candidates/${encodeURIComponent(candidateId)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `Failed to ${action} candidate`);
      if (action === "apply") {
        setNotice(
          json.writtenPath
            ? `Applied and written to ${json.writtenPath}`
            : "Applied policy rule to codex-gateway.",
        );
      } else if (action === "verify") {
        setNotice("Offline replay evaluation completed.");
      } else {
        setNotice("Candidate rejected (no disk changes made).");
      }
      await loadData(query);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="space-y-3 rounded-lg border border-border-default bg-bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-medium text-text-primary">Evolution Inbox</h2>
          <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-text-tertiary">
            {candidates.filter((c) => c.status === "draft" || c.status === "verified").length} pending
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleDistill()}
            disabled={distilling || gatewayUnavailable}
            className="flex items-center gap-1.5 rounded-md bg-accent/20 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/30 disabled:opacity-50"
          >
            <Sparkles className="h-3 w-3" />
            {distilling ? "Distilling..." : "Distill insights"}
          </button>
          <button
            type="button"
            onClick={() => void loadData(query)}
            disabled={loading}
            className="flex items-center gap-1 rounded-md border border-border-subtle bg-bg-elevated px-2 py-1 text-xs text-text-secondary hover:text-text-primary disabled:opacity-50"
            title="Refresh evolution data"
          >
            <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
          </button>
        </div>
      </div>

      {gatewayUnavailable && (
        <div className="rounded-md border border-border-subtle bg-bg-base/60 px-3 py-2 text-xs text-text-tertiary">
          Evolution Inbox requires <span className="font-mono text-text-secondary">codex-gateway</span>. Start via{" "}
          <span className="font-mono text-text-secondary">npm start</span> or{" "}
          <span className="font-mono text-text-secondary">./start.sh</span>.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="rounded-md border border-accent/30 bg-accent/10 px-3 py-2 text-xs text-accent">
          {notice}
        </div>
      )}

      {!gatewayUnavailable && (
        <>
          {/* Gated candidates list */}
          <div className="space-y-2">
            <div className="text-[11px] font-medium uppercase tracking-wide text-text-tertiary">
              Gated Candidates ({candidates.length})
            </div>
            {candidates.length === 0 ? (
              <div className="rounded-md border border-dashed border-border-subtle px-3 py-4 text-center text-xs text-text-tertiary">
                No evolution candidates yet. Complete runs and click “Distill insights” to surface evidence-backed rules or skills.
              </div>
            ) : (
              <div className="space-y-2">
                {candidates.map((cand) => {
                  const meta = KIND_META[cand.kind] ?? KIND_META.skill;
                  const Icon = meta.icon;
                  const isExpanded = expandedId === cand.candidateId;
                  const isActionable = cand.status === "draft" || cand.status === "verified";
                  return (
                    <div
                      key={cand.candidateId}
                      className="rounded-md border border-border-subtle bg-bg-base/50 p-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : cand.candidateId)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <ChevronRight
                            className={cn(
                              "h-3.5 w-3.5 shrink-0 text-text-tertiary transition-transform",
                              isExpanded && "rotate-90",
                            )}
                          />
                          <span className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium", meta.tone)}>
                            <Icon className="h-3 w-3" />
                            {meta.label}
                          </span>
                          <span className="truncate font-mono text-xs text-text-primary">
                            {cand.targetPath}
                          </span>
                        </button>
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[10px] font-medium uppercase",
                            STATUS_TONE[cand.status] ?? STATUS_TONE.draft,
                          )}
                        >
                          {cand.status}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pl-5 text-[11px] text-text-tertiary">
                        <div className="flex flex-wrap items-center gap-3">
                          <span>Evidence: {cand.sourceEpisodeIds.length} episode(s)</span>
                          {cand.evalScore?.estimatedApprovalsSaved ? (
                            <span className="text-info">
                              ~{cand.evalScore.estimatedApprovalsSaved} approvals saved
                            </span>
                          ) : null}
                          {cand.evalScore?.estimatedRetriesAddressed ? (
                            <span className="text-warning">
                              {cand.evalScore.estimatedRetriesAddressed} retries addressed
                            </span>
                          ) : null}
                          {cand.evalScore?.recommendation && (
                            <span className="font-mono text-text-secondary">
                              eval={cand.evalScore.recommendation}
                            </span>
                          )}
                        </div>

                        {isActionable && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busyId === cand.candidateId}
                              onClick={() => void handleCandidateAction(cand.candidateId, "verify")}
                              className="inline-flex items-center gap-1 rounded border border-border-subtle bg-bg-elevated px-2 py-0.5 text-[11px] text-text-secondary hover:text-text-primary disabled:opacity-50"
                            >
                              <ShieldCheck className="h-3 w-3" />
                              Verify
                            </button>
                            <button
                              type="button"
                              disabled={busyId === cand.candidateId}
                              onClick={() => void handleCandidateAction(cand.candidateId, "apply")}
                              className="inline-flex items-center gap-1 rounded bg-accent/20 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/30 disabled:opacity-50"
                            >
                              <Check className="h-3 w-3" />
                              Apply
                            </button>
                            <button
                              type="button"
                              disabled={busyId === cand.candidateId}
                              onClick={() => void handleCandidateAction(cand.candidateId, "reject")}
                              className="inline-flex items-center gap-1 rounded bg-danger/15 px-2 py-0.5 text-[11px] text-danger hover:bg-danger/25 disabled:opacity-50"
                            >
                              <X className="h-3 w-3" />
                              Reject
                            </button>
                          </div>
                        )}
                      </div>

                      {isExpanded && (
                        <pre className="mt-2 max-h-60 overflow-auto rounded border border-border-subtle bg-bg-surface p-2.5 font-mono text-[11px] text-text-secondary whitespace-pre-wrap">
                          {cand.diffOrContent}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Observed Episodes FTS5 Search */}
          <div className="space-y-2 border-t border-border-subtle pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-medium uppercase tracking-wide text-text-tertiary">
                Observed Episodes ({episodes.length})
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadData(query);
                }}
                className="flex items-center gap-1"
              >
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-text-tertiary" />
                  <input
                    type="text"
                    aria-label="Search episodes"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="FTS5 search episodes..."
                    className="w-48 rounded border border-border-subtle bg-bg-base py-1 pl-7 pr-2 text-xs text-text-primary placeholder:text-text-tertiary focus:border-accent/60 focus:outline-none"
                  />
                </div>
              </form>
            </div>

            {episodes.length === 0 ? (
              <div className="text-xs text-text-tertiary">No recorded episodes match this filter.</div>
            ) : (
              <div className="divide-y divide-border-subtle rounded-md border border-border-subtle bg-bg-base/40">
                {episodes.map((ep) => (
                  <div key={ep.episodeId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-text-primary">{ep.intentSummary}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-text-tertiary">
                        <span className="font-mono">{ep.outcome}</span>
                        <span>tools={ep.toolCount}</span>
                        <span>retries={ep.retryCount}</span>
                        <span>approvals={ep.approvalCount}</span>
                        {ep.frictionTags.map((tag) => (
                          <span key={tag} className="rounded bg-warning/15 px-1.5 py-0.5 text-warning">
                            {tag}
                          </span>
                        ))}
                        {ep.evidenceGaps.length > 0 && (
                          <span className="text-text-tertiary/70">
                            gaps: {ep.evidenceGaps.join(", ")}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
