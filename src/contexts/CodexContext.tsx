/* eslint-disable react-refresh/only-export-components -- Provider 与配套 hooks 按惯例放在同一模块；多个测试整体 mock 本模块，拆分收益小、风险大 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CodexClient, type ConnectionState } from "@/lib/codex-client";
import { subscribeModelCatalog } from "@/lib/models";
import { loadMagpieSync } from "@/lib/magpie-sync";
import {
  mergeRecentThreads,
  patchThreadInList,
  upsertThreadInList,
} from "@/lib/recent-threads";
import {
  fetchLoadedThreadIds,
  readStoredEmptyDrafts,
  writeStoredEmptyDrafts,
} from "@/lib/empty-draft-threads";
import type {
  ConfigReadResponse,
  GetAccountRateLimitsResponse,
  InitializeResponse,
  McpServerStatus,
  Model,
  RateLimitSnapshot,
  SkillMetadata,
  Thread,
  ThreadItem,
  ThreadSection,
  ThreadStatus,
} from "@/lib/types";

export interface CodexActionsContextValue {
  client: CodexClient;
  setActiveThreadId: (threadId: string | null) => void;
  markThreadRead: (threadId: string) => void;
  refreshConfig: () => Promise<void>;
  refreshModels: () => Promise<void>;
  refreshSkills: (cwds?: string[], forceReload?: boolean) => Promise<void>;
  refreshMcpServers: (threadId?: string | null) => Promise<void>;
  refreshRateLimits: () => Promise<void>;
  toggleSkill: (skill: SkillMetadata, enabled: boolean) => Promise<void>;
  reloadMcpServers: () => Promise<void>;
  refreshRecentThreads: () => Promise<void>;
  refreshThreadSections: () => Promise<void>;
  createThreadSection: (name: string) => Promise<ThreadSection | null>;
  deleteThreadSection: (sectionId: string) => Promise<void>;
  moveThreadToSection: (threadId: string, sectionId: string | null) => Promise<void>;
  upsertRecentThread: (thread: Thread) => void;
  replaceRecentThread: (staleThreadId: string, thread: Thread) => void;
  touchRecentThread: (
    threadId: string,
    patch: Partial<Pick<Thread, "name" | "preview" | "updatedAt" | "status" | "section">>,
  ) => void;
}

export interface CodexRuntimeContextValue {
  connectionState: ConnectionState;
  initialized: boolean;
  reconnectEpoch: number;
  serverInfo: InitializeResponse | null;
  config: Record<string, unknown> | null;
  rawConfigResponse: ConfigReadResponse | null;
  models: Model[];
  skills: SkillMetadata[];
  mcpServers: McpServerStatus[];
}

export interface CodexRateLimitsContextValue {
  rateLimits: GetAccountRateLimitsResponse | null;
}

export interface CodexThreadsContextValue {
  recentThreads: Thread[];
  threadSections: ThreadSection[];
  unreadThreadIds: Set<string>;
  threadsLoading: boolean;
}

export interface CodexActiveThreadContextValue {
  activeThreadId: string | null;
}

export type CodexContextValue = CodexActionsContextValue &
  CodexRuntimeContextValue &
  CodexRateLimitsContextValue &
  CodexThreadsContextValue &
  CodexActiveThreadContextValue;

const CodexActionsContext = createContext<CodexActionsContextValue | null>(null);
const CodexRuntimeContext = createContext<CodexRuntimeContextValue | null>(null);
const CodexRateLimitsContext = createContext<CodexRateLimitsContextValue | null>(null);
const CodexThreadsContext = createContext<CodexThreadsContextValue | null>(null);
const CodexActiveThreadContext = createContext<CodexActiveThreadContextValue | null>(null);
const ACTIVE_THREAD_STORAGE_KEY = "codex-web-active-thread-id";

function readStoredActiveThreadId(): string | null {
  try {
    const stored = sessionStorage.getItem(ACTIVE_THREAD_STORAGE_KEY);
    return stored && stored.trim() ? stored : null;
  } catch {
    return null;
  }
}

function writeStoredActiveThreadId(threadId: string | null): void {
  try {
    if (threadId) {
      sessionStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, threadId);
    } else {
      sessionStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
    }
  } catch {
    // sessionStorage unavailable
  }
}

export function CodexProvider({ children }: { children: ReactNode }) {
  const clientRef = useRef<CodexClient | null>(null);
  if (!clientRef.current) {
    const wsUrl =
      window.location.protocol === "https:"
        ? `wss://${window.location.host}/ws`
        : `ws://${window.location.host}/ws`;
    clientRef.current = new CodexClient(wsUrl);
  }
  const client = clientRef.current;

  const [connectionState, setConnectionState] = useState<ConnectionState>(
    client.connectionState,
  );
  const [initialized, setInitialized] = useState(false);
  const [serverInfo, setServerInfo] = useState<InitializeResponse | null>(null);
  const [config, setConfig] = useState<Record<string, unknown> | null>(null);
  const [rawConfigResponse, setRawConfigResponse] = useState<ConfigReadResponse | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [skills, setSkills] = useState<SkillMetadata[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerStatus[]>([]);
  const [rateLimits, setRateLimits] = useState<GetAccountRateLimitsResponse | null>(null);
  const [recentThreads, setRecentThreads] = useState<Thread[]>([]);
  const [threadSections, setThreadSections] = useState<ThreadSection[]>([]);
  const [unreadThreadIds, setUnreadThreadIds] = useState<Set<string>>(() => new Set());
  const [reconnectEpoch, setReconnectEpoch] = useState(0);
  const [activeThreadId, setActiveThreadIdState] = useState<string | null>(() =>
    readStoredActiveThreadId(),
  );
  const [threadsLoading, setThreadsLoading] = useState(false);
  const refreshDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 空白草稿不在 thread/list 里：从 sessionStorage 恢复，再由 refreshRecentThreads 按引擎内存校验。
  const [initialLocalThreads] = useState<Map<string, Thread>>(
    () => new Map(readStoredEmptyDrafts().map((entry) => [entry.id, entry])),
  );
  const localThreadsRef = useRef<Map<string, Thread>>(initialLocalThreads);
  const forkParentCacheRef = useRef<Map<string, string | null>>(new Map());
  const forkProbeInFlightRef = useRef<Set<string>>(new Set());
  const threadSectionsRef = useRef<ThreadSection[]>([]);
  threadSectionsRef.current = threadSections;
  const activeThreadIdRef = useRef<string | null>(null);
  activeThreadIdRef.current = activeThreadId;
  const initializedOnceRef = useRef(false);

  const markThreadRead = useCallback((threadId: string) => {
    if (!threadId) return;
    setUnreadThreadIds((prev) => {
      if (!prev.has(threadId)) return prev;
      const next = new Set(prev);
      next.delete(threadId);
      return next;
    });
  }, []);

  const setActiveThreadId = useCallback(
    (threadId: string | null) => {
      setActiveThreadIdState(threadId);
      writeStoredActiveThreadId(threadId);
      if (threadId) {
        markThreadRead(threadId);
      }
    },
    [markThreadRead],
  );

  const refreshConfig = useCallback(async () => {
    try {
      const resp = await client.readConfig();
      setRawConfigResponse(resp);
      const nested = resp?.config as Record<string, unknown> | undefined;
      setConfig(nested ?? ((resp as unknown) as Record<string, unknown>) ?? null);
    } catch {
      // Ignore config read errors
    }
  }, [client]);

  const refreshModels = useCallback(async () => {
    try {
      const resp = await client.listModels(false);
      setModels(Array.isArray(resp?.data) ? resp.data : []);
    } catch {
      // Fall back to local registry when model/list is unavailable
    }
  }, [client]);

  const refreshSkills = useCallback(
    async (cwds?: string[], forceReload = false) => {
      try {
        const resp = await client.listSkills(cwds, forceReload);
        const seen = new Map<string, SkillMetadata>();
        for (const entry of resp?.data ?? []) {
          for (const skill of entry.skills ?? []) {
            if (!seen.has(skill.path)) {
              seen.set(skill.path, skill);
            }
          }
        }
        setSkills(Array.from(seen.values()));
      } catch {
        // Ignore when server does not support skills/list
      }
    },
    [client],
  );

  const refreshMcpServers = useCallback(
    async (threadId?: string | null) => {
      try {
        const resp = await client.listMcpServers(threadId);
        setMcpServers(Array.isArray(resp?.data) ? resp.data : []);
      } catch {
        // Ignore when server does not support mcpServerStatus/list
      }
    },
    [client],
  );

  const refreshRateLimits = useCallback(async () => {
    try {
      const resp = await client.readAccountRateLimits();
      setRateLimits(resp ?? null);
    } catch {
      // Ignore when rate limit endpoint is unavailable
    }
  }, [client]);

  const toggleSkill = useCallback(
    async (skill: SkillMetadata, enabled: boolean) => {
      await client.writeSkillConfig({ path: skill.path, name: skill.name, enabled });
      setSkills((prev) =>
        prev.map((entry) => (entry.path === skill.path ? { ...entry, enabled } : entry)),
      );
    },
    [client],
  );

  const reloadMcpServers = useCallback(async () => {
    await client.reloadMcpServers();
    await refreshMcpServers();
  }, [client, refreshMcpServers]);

  const refreshRecentThreads = useCallback(async () => {
    setThreadsLoading(true);
    try {
      const [resp, loadedIds] = await Promise.all([
        client.listThreads(30, null, {
          archived: false,
          sortKey: "updated_at",
        }),
        fetchLoadedThreadIds(client),
      ]);
      const serverData = resp?.data ?? [];
      const serverIds = new Set(serverData.map((entry) => entry.id));
      for (const [tid, entry] of localThreadsRef.current.entries()) {
        if (
          !serverIds.has(tid) &&
          tid !== activeThreadIdRef.current &&
          !entry.name?.trim() &&
          !entry.preview?.trim() &&
          // 仍加载在引擎内存里的空白草稿是可写的，保留；引擎重启等原因不在了才清掉
          !loadedIds?.has(tid)
        ) {
          localThreadsRef.current.delete(tid);
        }
      }
      const merged = mergeRecentThreads(serverData, localThreadsRef.current, 30).map((entry) => {
        if (entry.forkedFromId) {
          forkParentCacheRef.current.set(entry.id, entry.forkedFromId);
          return entry;
        }
        const cachedParent = forkParentCacheRef.current.get(entry.id);
        return cachedParent !== undefined ? { ...entry, forkedFromId: cachedParent } : entry;
      });
      writeStoredEmptyDrafts(localThreadsRef.current.values());
      setRecentThreads(merged);

      // `thread/list` returns `forkedFromId: null` on persisted threads; hydrate once via lightweight `thread/read(includeTurns: false)`
      const toProbe = merged.filter(
        (entry) =>
          entry.forkedFromId === null &&
          !forkParentCacheRef.current.has(entry.id) &&
          !forkProbeInFlightRef.current.has(entry.id) &&
          serverIds.has(entry.id),
      );
      if (toProbe.length > 0) {
        for (const entry of toProbe) {
          forkProbeInFlightRef.current.add(entry.id);
        }
        void Promise.allSettled(
          toProbe.map(async (entry) => {
            try {
              const detail = await client.readThread(entry.id, false);
              const parentId = detail?.thread?.forkedFromId ?? null;
              forkParentCacheRef.current.set(entry.id, parentId);
              return { id: entry.id, forkedFromId: parentId };
            } finally {
              forkProbeInFlightRef.current.delete(entry.id);
            }
          }),
        ).then((results) => {
          const updates = new Map<string, string | null>();
          for (const res of results) {
            if (res.status === "fulfilled" && res.value.forkedFromId) {
              updates.set(res.value.id, res.value.forkedFromId);
            }
          }
          if (updates.size > 0) {
            setRecentThreads((prev) =>
              prev.map((item) =>
                updates.has(item.id)
                  ? { ...item, forkedFromId: updates.get(item.id) ?? null }
                  : item,
              ),
            );
          }
        });
      }
    } catch {
      // Ignore transient sidebar fetch errors
    } finally {
      setThreadsLoading(false);
    }
  }, [client]);

  const refreshThreadSections = useCallback(async () => {
    try {
      const resp = await client.listThreadSections(50, null);
      setThreadSections(Array.isArray(resp?.data) ? resp.data : []);
    } catch {
      // Ignore when server does not support threadSection/list
    }
  }, [client]);

  const createThreadSection = useCallback(
    async (name: string): Promise<ThreadSection | null> => {
      const trimmed = name.trim();
      if (!trimmed) return null;
      const resp = await client.createThreadSection(trimmed);
      const created = resp?.section ?? null;
      if (created) {
        setThreadSections((prev) =>
          prev.some((s) => s.id === created.id) ? prev : [...prev, created],
        );
      }
      return created;
    },
    [client],
  );

  const deleteThreadSection = useCallback(
    async (sectionId: string) => {
      await client.deleteThreadSection(sectionId);
      setThreadSections((prev) => prev.filter((s) => s.id !== sectionId));
      setRecentThreads((prev) =>
        prev.map((t) => (t.section?.id === sectionId ? { ...t, section: null } : t)),
      );
      for (const [tid, entry] of localThreadsRef.current.entries()) {
        if (entry.section?.id === sectionId) {
          localThreadsRef.current.set(tid, { ...entry, section: null });
        }
      }
    },
    [client],
  );

  const moveThreadToSection = useCallback(
    async (threadId: string, sectionId: string | null) => {
      await client.moveThreadToSection(threadId, sectionId);
      const targetSection = sectionId
        ? threadSectionsRef.current.find((s) => s.id === sectionId) ?? null
        : null;
      const existingLocal = localThreadsRef.current.get(threadId);
      if (existingLocal) {
        localThreadsRef.current.set(threadId, { ...existingLocal, section: targetSection });
        writeStoredEmptyDrafts(localThreadsRef.current.values());
      }
      setRecentThreads((prev) =>
        prev.map((t) => (t.id === threadId ? { ...t, section: targetSection } : t)),
      );
    },
    [client],
  );

  const upsertRecentThread = useCallback((thread: Thread) => {
    if (!thread?.id) return;
    if (thread.forkedFromId) {
      forkParentCacheRef.current.set(thread.id, thread.forkedFromId);
    }
    const existing = localThreadsRef.current.get(thread.id);
    localThreadsRef.current.set(thread.id, {
      ...existing,
      ...thread,
      name: thread.name || existing?.name || null,
      preview: thread.preview || existing?.preview || "",
      forkedFromId: thread.forkedFromId ?? existing?.forkedFromId ?? null,
      updatedAt: Math.max(thread.updatedAt, existing?.updatedAt ?? 0),
    });
    writeStoredEmptyDrafts(localThreadsRef.current.values());
    setRecentThreads((prev) => upsertThreadInList(prev, thread, 30));
  }, []);

  const replaceRecentThread = useCallback(
    (staleThreadId: string, thread: Thread) => {
      if (!thread?.id) return;
      if (staleThreadId && staleThreadId !== thread.id) {
        localThreadsRef.current.delete(staleThreadId);
        setRecentThreads((prev) => prev.filter((item) => item.id !== staleThreadId));
      }
      upsertRecentThread(thread);
    },
    [upsertRecentThread],
  );

  const touchRecentThread = useCallback(
    (
      threadId: string,
      patch: Partial<Pick<Thread, "name" | "preview" | "updatedAt" | "status" | "section">>,
    ) => {
      const existingLocal = localThreadsRef.current.get(threadId);
      if (existingLocal) {
        localThreadsRef.current.set(threadId, {
          ...existingLocal,
          ...patch,
          preview: existingLocal.preview || patch.preview || "",
          updatedAt: Math.max(existingLocal.updatedAt, patch.updatedAt ?? existingLocal.updatedAt),
        });
        writeStoredEmptyDrafts(localThreadsRef.current.values());
      }
      setRecentThreads((prev) => patchThreadInList(prev, threadId, patch));
    },
    [],
  );

  const scheduleThreadRefresh = useCallback(() => {
    if (refreshDebounceRef.current) return;
    refreshDebounceRef.current = setTimeout(() => {
      refreshDebounceRef.current = null;
      refreshRecentThreads();
    }, 350);
  }, [refreshRecentThreads]);

  useEffect(() => {
    const unsubStatus = client.onStatus(setConnectionState);
    const unsubInit = client.onInitialized((info, isReady) => {
      setServerInfo(info);
      setInitialized(isReady);
      if (isReady) {
        if (initializedOnceRef.current) {
          setReconnectEpoch((epoch) => epoch + 1);
        } else {
          initializedOnceRef.current = true;
        }
        refreshConfig();
        refreshModels();
        refreshSkills();
        refreshMcpServers();
        refreshRateLimits();
        refreshRecentThreads();
        refreshThreadSections();
      }
    });

    const unsubNotif = client.onNotification((method, params) => {
      const payload = (params ?? {}) as Record<string, unknown>;
      if (method === "thread/started") {
        const startedThread = payload.thread as Thread | undefined;
        if (startedThread?.id) {
          upsertRecentThread(startedThread);
        } else {
          scheduleThreadRefresh();
        }
      } else if (method === "thread/name/updated") {
        const targetId = typeof payload.threadId === "string" ? payload.threadId : null;
        const nextName = typeof payload.threadName === "string" ? payload.threadName : null;
        if (targetId && nextName !== null) {
          touchRecentThread(targetId, { name: nextName });
        }
      } else if (method === "thread/readState/changed") {
        const targetId = typeof payload.threadId === "string" ? payload.threadId : null;
        const readState = payload.readState as { firstUnread?: unknown } | undefined;
        if (targetId && readState) {
          const hasUnread = readState.firstUnread !== null && readState.firstUnread !== undefined;
          setUnreadThreadIds((prev) => {
            if (hasUnread && targetId !== activeThreadIdRef.current) {
              if (prev.has(targetId)) return prev;
              const next = new Set(prev);
              next.add(targetId);
              return next;
            }
            if (!prev.has(targetId)) return prev;
            const next = new Set(prev);
            next.delete(targetId);
            return next;
          });
        }
      } else if (method === "thread/section/changed") {
        const targetId = typeof payload.threadId === "string" ? payload.threadId : null;
        const nextSectionId = typeof payload.sectionId === "string" ? payload.sectionId : null;
        if (targetId) {
          const matched = nextSectionId
            ? threadSectionsRef.current.find((s) => s.id === nextSectionId) ?? null
            : null;
          touchRecentThread(targetId, { section: matched });
          if (nextSectionId && !matched) {
            refreshThreadSections();
          }
        }
      } else if (method === "thread/status/changed") {
        const targetId = typeof payload.threadId === "string" ? payload.threadId : null;
        const nextStatus = payload.status as ThreadStatus | undefined;
        if (targetId && nextStatus) {
          touchRecentThread(targetId, {
            status: nextStatus,
            updatedAt: Math.floor(Date.now() / 1000),
          });
        }
      } else if (method === "item/started") {
        const targetId = typeof payload.threadId === "string" ? payload.threadId : null;
        const item = payload.item as ThreadItem | undefined;
        if (targetId && item?.type === "userMessage") {
          const preview = item.content
            .filter((part) => part.type === "text")
            .map((part) => (part as { text: string }).text)
            .join(" ")
            .trim();
          if (preview) {
            touchRecentThread(targetId, {
              preview,
              updatedAt: Math.floor(Date.now() / 1000),
            });
          }
        }
      } else if (method === "thread/deleted" || method === "thread/archived") {
        const targetId = typeof payload.threadId === "string" ? payload.threadId : null;
        if (targetId) {
          localThreadsRef.current.delete(targetId);
          writeStoredEmptyDrafts(localThreadsRef.current.values());
          setRecentThreads((prev) => prev.filter((item) => item.id !== targetId));
          if (activeThreadIdRef.current === targetId) {
            setActiveThreadIdState(null);
            writeStoredActiveThreadId(null);
          }
        }
      } else if (method === "thread/unarchived" || method === "turn/completed") {
        scheduleThreadRefresh();
      } else if (method === "account/rateLimits/updated") {
        const updated = payload.rateLimits as RateLimitSnapshot | undefined;
        if (updated) {
          setRateLimits((prev) =>
            prev
              ? { ...prev, rateLimits: updated }
              : {
                  ordinaryUsageAllowed: null,
                  rateLimits: updated,
                  rateLimitsByLimitId: null,
                  rateLimitResetCredits: null,
                  accountId: null,
                  rateLimitUpsell: null,
                },
          );
        }
      } else if (method === "mcpServer/status/updated") {
        refreshMcpServers();
      }
    });

    // Start connection (and automatic initialize handshake)
    client.connect().catch(() => {
      // Connection errors are handled by status listeners and reconnect logic.
    });

    return () => {
      unsubStatus();
      unsubInit();
      unsubNotif();
      if (refreshDebounceRef.current) {
        clearTimeout(refreshDebounceRef.current);
        refreshDebounceRef.current = null;
      }
    };
  }, [
    client,
    refreshConfig,
    refreshModels,
    refreshSkills,
    refreshMcpServers,
    refreshRateLimits,
    refreshRecentThreads,
    refreshThreadSections,
    scheduleThreadRefresh,
    touchRecentThread,
    upsertRecentThread,
  ]);

  useEffect(() => {
    let hiddenAtMs: number | null = null;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        hiddenAtMs = Date.now();
        return;
      }
      if (hiddenAtMs !== null && Date.now() - hiddenAtMs >= 30_000) {
        void client.verifyAliveOrReconnect();
        void loadMagpieSync();
      }
      hiddenAtMs = null;
    };
    const onOnline = () => {
      void client.verifyAliveOrReconnect();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
    };
  }, [client]);

  // 配置 → Magpie 模型同步 (manual or the gateway's interval) swaps the runtime
  // catalog; re-read model/list so the composer picker drops stale entries.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribeModelCatalog(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void refreshModels();
      }, 300);
    });
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") void loadMagpieSync();
    }, 60_000);
    return () => {
      unsub();
      clearInterval(poll);
      if (timer) clearTimeout(timer);
    };
  }, [refreshModels]);

  const actionsValue = useMemo<CodexActionsContextValue>(
    () => ({
      client,
      setActiveThreadId,
      markThreadRead,
      refreshConfig,
      refreshModels,
      refreshSkills,
      refreshMcpServers,
      refreshRateLimits,
      toggleSkill,
      reloadMcpServers,
      refreshRecentThreads,
      refreshThreadSections,
      createThreadSection,
      deleteThreadSection,
      moveThreadToSection,
      upsertRecentThread,
      replaceRecentThread,
      touchRecentThread,
    }),
    [
      client,
      setActiveThreadId,
      markThreadRead,
      refreshConfig,
      refreshModels,
      refreshSkills,
      refreshMcpServers,
      refreshRateLimits,
      toggleSkill,
      reloadMcpServers,
      refreshRecentThreads,
      refreshThreadSections,
      createThreadSection,
      deleteThreadSection,
      moveThreadToSection,
      upsertRecentThread,
      replaceRecentThread,
      touchRecentThread,
    ],
  );

  const runtimeValue = useMemo<CodexRuntimeContextValue>(
    () => ({
      connectionState,
      initialized,
      reconnectEpoch,
      serverInfo,
      config,
      rawConfigResponse,
      models,
      skills,
      mcpServers,
    }),
    [
      connectionState,
      initialized,
      reconnectEpoch,
      serverInfo,
      config,
      rawConfigResponse,
      models,
      skills,
      mcpServers,
    ],
  );

  const rateLimitsValue = useMemo<CodexRateLimitsContextValue>(
    () => ({ rateLimits }),
    [rateLimits],
  );

  const threadsValue = useMemo<CodexThreadsContextValue>(
    () => ({
      recentThreads,
      threadSections,
      unreadThreadIds,
      threadsLoading,
    }),
    [recentThreads, threadSections, unreadThreadIds, threadsLoading],
  );

  const activeThreadValue = useMemo<CodexActiveThreadContextValue>(
    () => ({ activeThreadId }),
    [activeThreadId],
  );

  return (
    <CodexActionsContext.Provider value={actionsValue}>
      <CodexRuntimeContext.Provider value={runtimeValue}>
        <CodexRateLimitsContext.Provider value={rateLimitsValue}>
          <CodexThreadsContext.Provider value={threadsValue}>
            <CodexActiveThreadContext.Provider value={activeThreadValue}>
              {children}
            </CodexActiveThreadContext.Provider>
          </CodexThreadsContext.Provider>
        </CodexRateLimitsContext.Provider>
      </CodexRuntimeContext.Provider>
    </CodexActionsContext.Provider>
  );
}

export function useCodexActions(): CodexActionsContextValue {
  const ctx = useContext(CodexActionsContext);
  if (!ctx) throw new Error("useCodexActions must be used within CodexProvider");
  return ctx;
}

export function useCodexRuntime(): CodexRuntimeContextValue {
  const ctx = useContext(CodexRuntimeContext);
  if (!ctx) throw new Error("useCodexRuntime must be used within CodexProvider");
  return ctx;
}

export function useCodexRateLimits(): CodexRateLimitsContextValue {
  const ctx = useContext(CodexRateLimitsContext);
  if (!ctx) throw new Error("useCodexRateLimits must be used within CodexProvider");
  return ctx;
}

export function useCodexThreads(): CodexThreadsContextValue {
  const ctx = useContext(CodexThreadsContext);
  if (!ctx) throw new Error("useCodexThreads must be used within CodexProvider");
  return ctx;
}

export function useCodexActiveThread(): CodexActiveThreadContextValue {
  const ctx = useContext(CodexActiveThreadContext);
  if (!ctx) throw new Error("useCodexActiveThread must be used within CodexProvider");
  return ctx;
}

export function useCodex(): CodexContextValue {
  const actions = useCodexActions();
  const runtime = useCodexRuntime();
  const rateLimits = useCodexRateLimits();
  const threads = useCodexThreads();
  const activeThread = useCodexActiveThread();
  return useMemo(
    () => ({
      ...actions,
      ...runtime,
      ...rateLimits,
      ...threads,
      ...activeThread,
    }),
    [actions, runtime, rateLimits, threads, activeThread],
  );
}

// Re-export for convenience
export type { ThreadItem };
