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
import type {
  ConfigReadResponse,
  InitializeResponse,
  Model,
  Thread,
  ThreadItem,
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
  recentThreads: Thread[];
  threadsLoading: boolean;
  refreshConfig: () => Promise<void>;
  refreshModels: () => Promise<void>;
  refreshRecentThreads: () => Promise<void>;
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
  const [recentThreads, setRecentThreads] = useState<Thread[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const refreshDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  const refreshRecentThreads = useCallback(async () => {
    setThreadsLoading(true);
    try {
      const resp = await client.listThreads(15, null, { archived: false });
      const sorted = [...(resp?.data ?? [])].sort((a, b) => b.updatedAt - a.updatedAt);
      setRecentThreads(sorted.slice(0, 12));
    } catch {
      // Ignore transient sidebar fetch errors
    } finally {
      setThreadsLoading(false);
    }
  }, [client]);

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
        refreshRecentThreads();
      }
    });

    const unsubNotif = client.onNotification((method, params) => {
      const payload = (params ?? {}) as Record<string, unknown>;
      if (method === "thread/started") {
        const startedThread = payload.thread as Thread | undefined;
        if (startedThread?.id) {
          setRecentThreads((prev) => {
            const filtered = prev.filter((item) => item.id !== startedThread.id);
            return [startedThread, ...filtered].slice(0, 12);
          });
        } else {
          scheduleThreadRefresh();
        }
      } else if (method === "thread/name/updated") {
        const targetId = typeof payload.threadId === "string" ? payload.threadId : null;
        const nextName = typeof payload.threadName === "string" ? payload.threadName : null;
        if (targetId && nextName !== null) {
          setRecentThreads((prev) =>
            prev.map((item) => (item.id === targetId ? { ...item, name: nextName } : item)),
          );
        }
      } else if (method === "thread/status/changed") {
        const targetId = typeof payload.threadId === "string" ? payload.threadId : null;
        const nextStatus = payload.status as ThreadStatus | undefined;
        if (targetId && nextStatus) {
          setRecentThreads((prev) =>
            prev.map((item) =>
              item.id === targetId
                ? { ...item, status: nextStatus, updatedAt: Math.floor(Date.now() / 1000) }
                : item,
            ),
          );
        }
      } else if (method === "thread/deleted" || method === "thread/archived") {
        const targetId = typeof payload.threadId === "string" ? payload.threadId : null;
        if (targetId) {
          setRecentThreads((prev) => prev.filter((item) => item.id !== targetId));
        }
      } else if (method === "thread/unarchived" || method === "turn/completed") {
        scheduleThreadRefresh();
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
  }, [client, refreshConfig, refreshModels, refreshRecentThreads, scheduleThreadRefresh]);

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
        recentThreads,
        threadsLoading,
        refreshConfig,
        refreshModels,
        refreshRecentThreads,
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
