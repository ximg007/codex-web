import { useCallback, useEffect, useState } from "react";
import {
  Brain,
  Sparkles,
  Search,
  RefreshCw,
  FileText,
  Send,
  ShieldAlert,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Globe,
} from "lucide-react";
import { useCodexActiveThread } from "@/contexts/CodexContext";
import { EvolutionInbox } from "@/components/EvolutionInbox";
import {
  fetchMemoryStatus,
  fetchMemoryRecent,
  searchMemoryWiki,
  readMemoryPage,
  runMemoryLint,
  injectMemoryPage,
  type MemoryHit,
  type MemoryPageContent,
  type MemoryStatusResponse,
} from "@/lib/gateway-api";
import { cn } from "@/lib/utils";

type MemoryTab = "wiki" | "evolution";

export default function MemoryPage() {
  const { activeThreadId } = useCodexActiveThread();
  const [activeTab, setActiveTab] = useState<MemoryTab>("wiki");
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);

  // Wiki state
  const [status, setStatus] = useState<MemoryStatusResponse | null>(null);
  const [query, setQuery] = useState("");
  const [globalScope, setGlobalScope] = useState(false);
  const [hits, setHits] = useState<MemoryHit[]>([]);
  const [selectedHit, setSelectedHit] = useState<MemoryHit | null>(null);
  const [pageContent, setPageContent] = useState<MemoryPageContent | null>(null);
  const [readingPage, setReadingPage] = useState(false);
  const [injecting, setInjecting] = useState(false);
  const [lintReport, setLintReport] = useState<Record<string, unknown> | null>(null);
  const [linting, setLinting] = useState(false);

  const loadWiki = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const [st, listRes] = await Promise.all([
          fetchMemoryStatus(signal),
          query.trim()
            ? searchMemoryWiki(query.trim(), globalScope, 20, signal)
            : fetchMemoryRecent(20, undefined, signal),
        ]);
        setStatus(st);
        setHits(listRes.hits || []);
      } catch (err) {
        if (signal?.aborted) return;
        setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [query, globalScope],
  );

  useEffect(() => {
    if (activeTab !== "wiki") return;
    const controller = new AbortController();
    void loadWiki(controller.signal);
    return () => controller.abort();
  }, [activeTab, loadWiki]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    void loadWiki();
  };

  const handleOpenPage = async (hit: MemoryHit) => {
    setSelectedHit(hit);
    setReadingPage(true);
    setNotice(null);
    try {
      const res = await readMemoryPage(hit.path, hit.workspace, hit.project);
      setPageContent(res.page);
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setReadingPage(false);
    }
  };

  const handleInject = async () => {
    if (!selectedHit) return;
    if (!activeThreadId) {
      setNotice({ ok: false, message: "当前没有活跃会话，请先在「对话」菜单打开或新建一个会话后再注入。" });
      return;
    }
    setInjecting(true);
    setNotice(null);
    try {
      const res = await injectMemoryPage({
        threadId: activeThreadId,
        path: selectedHit.path,
        workspace: selectedHit.workspace,
        project: selectedHit.project,
      });
      setNotice({
        ok: true,
        message: `已将「${res.title}」（${res.chars} 字符）精准注入当前会话上下文，切回「对话」即可直接基于该记忆提问。`,
      });
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setInjecting(false);
    }
  };

  const handleRunLint = async () => {
    setLinting(true);
    setNotice(null);
    try {
      const res = await runMemoryLint();
      if (!res.available) {
        setNotice({ ok: false, message: res.error || "ai-memory 服务离线" });
      } else {
        setLintReport(res.report || {});
        setNotice({ ok: true, message: "已完成知识库规则体检（只读零模型消耗）。" });
      }
    } catch (err) {
      setNotice({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setLinting(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-4 pl-12 lg:pl-4">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-sm font-medium text-text-primary">记忆与进化</h1>
          {status && (
            <span
              className={cn(
                "hidden rounded px-2 py-0.5 font-mono text-[10px] sm:inline",
                status.available ? "bg-accent-dim text-accent" : "bg-warning/15 text-warning",
              )}
            >
              {status.available ? "ai-memory 在线" : "ai-memory 离线"}
            </span>
          )}
        </div>
        {activeTab === "wiki" && (
          <button
            type="button"
            onClick={() => void loadWiki()}
            className="flex shrink-0 items-center gap-1.5 rounded-md bg-bg-elevated px-2.5 py-1.5 text-xs text-text-secondary hover:text-text-primary"
          >
            <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
            刷新
          </button>
        )}
      </div>

      {/* Tabs */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border-subtle bg-bg-surface/50 px-4 py-2">
        <button
          type="button"
          onClick={() => {
            setNotice(null);
            setActiveTab("wiki");
          }}
          className={cn(
            "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors",
            activeTab === "wiki"
              ? "bg-accent-dim font-medium text-accent"
              : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
          )}
        >
          <Brain className="h-3.5 w-3.5" />
          跨工具记忆 Wiki
        </button>
        <button
          type="button"
          onClick={() => {
            setNotice(null);
            setActiveTab("evolution");
          }}
          className={cn(
            "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors",
            activeTab === "evolution"
              ? "bg-accent-dim font-medium text-accent"
              : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary",
          )}
        >
          <Sparkles className="h-3.5 w-3.5" />
          自进化收件箱
        </button>
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-5xl space-y-4">
          {notice && (
            <div
              className={cn(
                "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs",
                notice.ok
                  ? "border-accent/40 bg-accent-dim text-accent"
                  : "border-danger/40 bg-danger/10 text-danger",
              )}
            >
              {notice.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
              <span className="break-words">{notice.message}</span>
            </div>
          )}

          {activeTab === "wiki" && (
            <div className="space-y-4">
              {/* Search & Controls */}
              <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-xs font-medium text-text-primary">
                      共享长期记忆中心（Codex · Claude Code · Cursor 共用）
                    </h2>
                    <p className="mt-0.5 text-[11px] text-text-secondary">
                      直接检索本机 ai-memory 知识库，选中任意页面可一键注入当前对话上下文，无需复制粘贴。
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={linting || status?.available === false}
                    onClick={() => void handleRunLint()}
                    className="flex items-center gap-1.5 rounded-md bg-bg-elevated px-2.5 py-1.5 text-xs text-text-secondary hover:text-text-primary disabled:opacity-50"
                  >
                    {linting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldAlert className="h-3.5 w-3.5" />}
                    知识库健康体检
                  </button>
                </div>

                <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary" />
                    <input
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="输入关键词检索历史决策、踩坑记录或架构笔记..."
                      className="w-full rounded-md border border-border-default bg-bg-base py-1.5 pl-8 pr-3 text-xs text-text-primary"
                    />
                  </div>
                  <label className="flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={globalScope}
                      onChange={(e) => setGlobalScope(e.target.checked)}
                    />
                    <Globe className="h-3.5 w-3.5" />
                    跨全部项目搜索
                  </label>
                  <button
                    type="submit"
                    className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-bg-base hover:opacity-90"
                  >
                    检索
                  </button>
                </form>

                {status && !status.available && (
                  <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-warning">
                    当前未能连接到本机 ai-memory（127.0.0.1:49374）：{status.error || "服务未启动"}。不影响对话与自进化收件箱正常使用。
                  </div>
                )}

                {lintReport && (
                  <div className="rounded-md border border-border-default bg-bg-base p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-text-primary">知识库体检摘要</span>
                      <button
                        type="button"
                        onClick={() => setLintReport(null)}
                        className="text-text-tertiary hover:text-text-primary"
                      >
                        收起
                      </button>
                    </div>
                    <pre className="max-h-40 overflow-auto font-mono text-[11px] text-text-secondary">
                      {JSON.stringify(lintReport, null, 2)}
                    </pre>
                  </div>
                )}
              </section>

              {/* Split List + Preview */}
              <div className="grid gap-4 lg:grid-cols-5">
                <section className="rounded-lg border border-border-subtle bg-bg-surface p-3 space-y-2 lg:col-span-2">
                  <div className="text-[11px] font-medium text-text-tertiary">
                    {query.trim() ? `搜索结果 (${hits.length})` : `最近更新记忆 (${hits.length})`}
                  </div>
                  {hits.length === 0 ? (
                    <p className="py-6 text-center text-xs text-text-tertiary">暂无匹配的记忆页面。</p>
                  ) : (
                    <div className="max-h-[460px] space-y-1.5 overflow-y-auto">
                      {hits.map((hit) => {
                        const active = selectedHit?.path === hit.path;
                        return (
                          <button
                            key={`${hit.workspace || ""}:${hit.project || ""}:${hit.path}`}
                            type="button"
                            onClick={() => void handleOpenPage(hit)}
                            className={cn(
                              "w-full rounded-md border p-2.5 text-left transition-colors",
                              active
                                ? "border-accent bg-accent-dim"
                                : "border-border-subtle bg-bg-base hover:bg-bg-elevated",
                            )}
                          >
                            <div className="flex items-center gap-1.5 text-xs font-medium text-text-primary">
                              <FileText className="h-3.5 w-3.5 shrink-0 text-accent" />
                              <span className="truncate">{hit.title || hit.path}</span>
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[10px] text-text-tertiary">
                              {hit.project ? `${hit.project} · ` : ""}{hit.path}
                            </div>
                            {hit.snippet && (
                              <p className="mt-1 line-clamp-2 text-[11px] text-text-secondary">
                                {hit.snippet.replace(/<[^>]+>/g, "")}
                              </p>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section className="rounded-lg border border-border-subtle bg-bg-surface p-4 space-y-3 lg:col-span-3">
                  {!selectedHit ? (
                    <div className="flex h-64 flex-col items-center justify-center gap-2 text-center text-xs text-text-tertiary">
                      <Brain className="h-8 w-8 opacity-40" />
                      <p>点击左侧任意一条历史记忆，即可预览全文并一键注入到当前对话。</p>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-3">
                        <div className="min-w-0">
                          <h3 className="text-sm font-medium text-text-primary">
                            {pageContent?.title || selectedHit.title || selectedHit.path}
                          </h3>
                          <div className="mt-0.5 font-mono text-[11px] text-text-tertiary break-all">
                            {selectedHit.path}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={injecting || readingPage}
                          onClick={() => void handleInject()}
                          className="flex shrink-0 items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-bg-base hover:opacity-90 disabled:opacity-50"
                        >
                          {injecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                          一键注入当前对话
                        </button>
                      </div>
                      {readingPage ? (
                        <div className="flex items-center gap-2 py-10 justify-center text-xs text-text-tertiary">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          正在读取页面内容...
                        </div>
                      ) : (
                        <pre className="max-h-[400px] overflow-auto whitespace-pre-wrap rounded-md bg-bg-base p-3 font-mono text-xs leading-relaxed text-text-secondary">
                          {pageContent?.body || "（该页面暂无正文）"}
                        </pre>
                      )}
                    </>
                  )}
                </section>
              </div>
            </div>
          )}

          {activeTab === "evolution" && <EvolutionInbox />}
        </div>
      </div>
    </div>
  );
}
