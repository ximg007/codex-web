import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CodexClient, type ConnectionState } from "@/lib/codex-client";
import {
  mergeRecentThreads,
  patchThreadInList,
  upsertThreadInList,
} from "@/lib/recent-threads";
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

interface CodexContextValue {
  client: CodexClient;
  connectionState: ConnectionState;
  initialized: boolean;
  serverInfo: InitializeResponse | null;
  config: Record<string, unknown> | null;
  rawConfigResponse: ConfigReadResponse | null;
  models: Model[];
  skills: SkillMetadata[];
  mcpServers: McpServerStatus[];
  rateLimits: GetAccountRateLimitsResponse | null;
  recentThreads: Thread[];
  threadSections: ThreadSection[];
  activeThreadId: string | null;
  setActiveThreadId: (threadId: string | null) => void;
  threadsLoading: boolean;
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
  touchRecentThread: (
    threadId: string,
    patch: Partial<Pick<Thread, "name" | "preview" | "updatedAt" | "status" | "section">>,
  ) => void;
}

const CodexContext = createContext<CodexContextValue | null>(null);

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
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const refreshDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localThreadsRef = useRef<Map<string, Thread>>(new Map());
  const threadSectionsRef = useRef<ThreadSection[]>([]);
  threadSectionsRef.current = threadSections;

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
      const resp = await client.listThreads(20, null, {
        archived: false,
        sortKey: "updated_at",
      });
      const merged = mergeRecentThreads(resp?.data ?? [], localThreadsRef.current, 12);
      setRecentThreads(merged);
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
      }
      setRecentThreads((prev) =>
        prev.map((t) => (t.id === threadId ? { ...t, section: targetSection } : t)),
      );
    },
    [client],
  );

  const upsertRecentThread = useCallback((thread: Thread) => {
    if (!thread?.id) return;
    const existing = localThreadsRef.current.get(thread.id);
    localThreadsRef.current.set(thread.id, {
      ...existing,
      ...thread,
      name: thread.name || existing?.name || null,
      preview: thread.preview || existing?.preview || "",
      updatedAt: Math.max(thread.updatedAt, existing?.updatedAt ?? 0),
    });
    setRecentThreads((prev) => upsertThreadInList(prev, thread, 12));
  }, []);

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
          setRecentThreads((prev) => prev.filter((item) => item.id !== targetId));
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

  return (
    <CodexContext.Provider
      value={{
        client,
        connectionState,
        initialized,
        serverInfo,
        config,
        rawConfigResponse,
        models,
        skills,
        mcpServers,
        rateLimits,
        recentThreads,
        threadSections,
        activeThreadId,
        setActiveThreadId,
        threadsLoading,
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
        touchRecentThread,
      }}
    >
      {children}
    </CodexContext.Provider>
  );
}

export function useCodex(): CodexContextValue {
  const ctx = useContext(CodexContext);
  if (!ctx) throw new Error("useCodex must be used within CodexProvider");
  return ctx;
}

// Re-export for convenience
export type { ThreadItem };
