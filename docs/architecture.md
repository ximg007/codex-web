# Codex Web 架构设计

日期：2026-12-13。依据来自当前代码，不是 README 目录树的复述。

Codex Web 是贴在本机 Codex CLI 上的浏览器前端，加上一个不 fork Codex 的控制面网关 `codex-gateway`。它不刮 PTY，也不实现 Agent。对话、工具和审批仍由 `codex app-server`（或可替换的 ACP stdio 引擎）执行；网关负责持久化、多标签复用、无人值守和升级隔离。

## 1. 运行拓扑

生产与开发是两套进程安排，控制面代码只有一份。

- 开发：`start.sh` 启动 `node server.mjs`（默认 `127.0.0.1:8099`）和 Vite（`127.0.0.1:5180`）。Vite 把 `/ws`、`/gw`、`/api`、`/healthz` 反向代理到网关，不直连 app-server。代理会拆掉 WebSocket 的 `Origin`。
- 生产：`node server.mjs` 同时提供网关、两条 WebSocket 和 `dist/` 静态资源。默认监听 `127.0.0.1:5180`，只绑回环，没有 TLS。
- 上游：`CodexV2Adapter` 优先用 `ws+unix://` 挂到已在跑的托管 `codex app-server daemon`。没有 daemon 时，才拉起带 `capability-token` 的本地子进程（默认 `127.0.0.1:18099`）。`CODEX_GATEWAY_ENGINE=acp-stdio` 时改走子进程 stdio，不经 daemon 解析。

```mermaid
flowchart LR
  Browser["React SPA"]
  Vite["Vite :5180<br/>仅开发代理"]
  GW["server.mjs<br/>codex-gateway"]
  DB[("gateway.db<br/>SQLite WAL")]
  V2["CodexV2Adapter"]
  ACP["AcpStdioAdapter"]
  Daemon["codex app-server<br/>ws+unix 或 token 子进程"]
  Side["Magpie / Whisper / ai-memory<br/>Telegram / 飞书 / webhook"]

  Browser -->|"/ws JSON-RPC<br/>/api/gateway"| Vite
  Vite --> GW
  Browser -.->|"生产直连"| GW
  GW --> DB
  GW --> V2
  GW --> ACP
  V2 --> Daemon
  ACP -->|"stdio JSON-RPC"| Daemon
  GW --> Side
```

`server.mjs` 只做四件事：回环 Host/Origin 校验、静态文件、升级路由、构造 `GatewayStore` 与 `CodexGateway`。业务全部在 `CodexGateway.handleHttpRequest`、`attachWsClient`、`attachGwClient`。

| 入口 | 语义 |
| --- | --- |
| `/ws` | 浏览器与网关之间的 JSON-RPC。对话协议原样透传，并多路复用上游的一条连接。 |
| `/gw?afterSeq=` | 带单调 `seq` 的事件流。可按 `threadId` 过滤，连上即回放。当前前端不使用它。 |
| `/api/gateway/*` | 控制面 HTTP：策略、预算、触发器、渠道、检查点、进化、记忆、语音、补全。 |
| `POST /mcp` | 内嵌 Streamable HTTP MCP，工具名 `codex-web-control`。 |
| `GET /healthz` | 上游非 ready 时返回 503。 |

变更性的 `/api/gateway` 与 `/mcp` 要求回环 Origin。WebSocket 升级要求回环 Host 和 Origin；空 Origin 放行。

## 2. 模块职责与依赖

依赖方向是向下的：页面不直接打开 SQLite，控制面服务也不直接打开 daemon。只有 `AgentEnginePort` 的实现知道上游是 Unix socket 还是 stdio。

```mermaid
flowchart TB
  subgraph ui [浏览器]
    App["App / CodexProvider"]
    Chat["ChatPage + reducer + hooks"]
    Pages["Automation / Memory / Ops / Tools / Config"]
    Client["CodexClient /ws"]
    Http["gateway-api.ts"]
  end

  subgraph gw [网关进程]
    Entry["server.mjs"]
    Gate["CodexGateway"]
    Store["GatewayStore"]
    Eng["engine-factory"]
    Guard["Policy / Budget / ModelQuota / Ops"]
    Auto["Trigger / Channel / MCP"]
    Learn["Episode / Distiller / Checkpoint"]
    Assist["STT / Prompt / Intent / AiMemory / Telemetry"]
  end

  App --> Chat
  App --> Pages
  Chat --> Client
  Chat --> Http
  Pages --> Http
  Pages --> Client
  Client --> Entry
  Http --> Entry
  Entry --> Gate
  Gate --> Store
  Gate --> Eng
  Gate --> Guard
  Gate --> Auto
  Gate --> Learn
  Gate --> Assist
  Guard --> Store
  Auto --> Eng
  Learn --> Store
```

### 网关

| 模块 | 职责 | 不做什么 |
| --- | --- | --- |
| `CodexGateway` | 编排入口、Run 记账、事件扇出、审批互斥 | 不解析 daemon 套接字，不直接 import 适配器 |
| `GatewayStore` | WAL 事件、run、队列、审批、策略、触发器、渠道、检查点、设置 | 不发网络请求 |
| `CodexV2Adapter` | 持久 WebSocket、`initialize`、断线重连、schema 探测 | 不做策略和预算 |
| `AcpStdioAdapter` | 把 thread/turn 映射成 ACP `session/*` | 不自动重连，能力表是静态子集 |
| `PolicyEngine` | 审批到达前的确定性 allow / deny / ask | 不调模型 |
| `BudgetGuard` | run 的 token、轮次、墙钟熔断，超限 `turn/interrupt` | 不读 Magpie 用量 |
| `ModelQuotaGuard` | 免费模型额度，读 Magpie `usage.jsonl` | 交互、队列和触发器开跑前都经 `prepareTurn` 检查；没有已解析模型时跳过 |
| `TriggerEngine` | cron、`fs.watch`、HMAC webhook，零浏览器也能跑 | 开轮走 `admitTurn`；不抓检查点。写入时把 `fs_watch`/`watchPath` 规范成 `fs`/`path` |
| `ChannelHub` | macOS、webhook、Telegram、飞书；单次回调令牌做远程审批 | 完成通知只覆盖带 `triggerId` 的 run |
| `McpControlServer` | 五个控制工具：状态、调度、搜索 episode、提案、通知 | 提案直接入库，不经 Distiller |
| `EpisodeExtractor` / `EvolutionDistiller` | 轮次结束抽证据；人工调用才蒸馏、评估、写盘 | 不自动改策略或技能 |
| `CheckpointService` | 独立 Git index 的 `write-tree`，不碰用户 index/HEAD | 非 git 目录跳过 |
| `SttService` | Magpie 转写优先，失败再 whisper 系 CLI | 不进对话上下文 |
| `PromptSuggestService` | 本地 history/episode 匹配；停顿后才调 Magpie 续写 | 不改 turn |
| `ConfigIntentService` | 自然语言解析成 policy/trigger/channel JSON | 不落库。向导仍提交 `fs_watch`，`createTrigger` 在入库前规范成 SQLite 接受的 `fs` |
| `AiMemoryBridge` | 只访问回环 ai-memory MCP（默认 `:49374`） | 不写网关自己的 episode 表 |
| `OpsService` | 默认预算、策略演练、渠道测试 | 不自己拦截 turn |

`updateEngineConfig({ applyNow: true })` 会换掉 `engine`，并把 `budgetGuard.engine` 与 `triggerEngine.engine` 指向新实例，然后重绑监听。

### 前端

`main.tsx` 只挂路由器。`App` 包 `CodexProvider`。对话页始终挂载，其余页面 `React.lazy`：`/sessions`、`/automation`、`/memory`、`/ops`、`/tools`、`/config`。`/` 与 `/chat` 都是对话。

状态分三层：

- `CodexContext`：唯一的 `CodexClient`、连接、配置、模型、技能、MCP、限额、最近会话、分区、当前线程 id。
- `ChatPage` 的 `thread-reducer`：当前线程的条目、流式文本、轮次、队列、审批卡、目标、上下文溢出。纯函数，不发请求。
- 页面本地 UI：检查器、搜索、编辑、钉选、语音、补全。交互式发送把 `approvalPolicy` 写死为 `never`，沙箱写死为 `danger-full-access`。

Fast 档只存在浏览器。`service-tier.ts` 按模型是否有 `fast`/`priority` 决定开关，`turn/start` 带 `serviceTier`。网关不翻译成供应商的 `service_tier`、`speed` 或 beta 头。

## 3. 上游接入

`gateway.start()` 的顺序是：绑定引擎监听，`engine.start()`，再 `triggerEngine.start()`。网关启动失败只打日志，进程仍监听；codex-v2 会按约 1.6 倍退避重连，上限 15 秒，每次重新解析 daemon。

```mermaid
sequenceDiagram
  participant S as server.mjs
  participant G as CodexGateway
  participant A as CodexV2Adapter
  participant R as daemon-resolver
  participant D as app-server

  S->>G: start()
  G->>A: start()
  A->>R: resolveUpstreamTarget()
  alt 托管 daemon socket 存在
    R-->>A: ws+unix://
  else 回退
    A->>D: spawn app-server --ws-auth capability-token
  end
  A->>D: initialize
  A->>D: initialized
  A->>A: 探测 schema，生成 CapabilityManifest
  G->>G: triggerEngine.start()
```

浏览器每次连上 `/ws` 也会发 `initialize`。网关若已经完成上游握手，直接回缓存的 `getInitResult()`，不再向 daemon 发一次。客户端随后的 `initialized` 通知只用来重放当前未决审批。

ACP 映射是：`thread/start` → `session/new`，`thread/resume` → `session/load`，`turn/start` → `session/prompt`，`turn/interrupt` → `session/cancel`。`session/update` 收敛成 `turn/started`、消息 delta 和 `turn/completed`。权限请求收敛成命令审批，从而仍走同一套 PolicyEngine。

## 4. 关键调用链

### 4.1 交互式发送

空闲时 Enter 走 `turn/start`。轮次进行中 Enter 走 `turn/steer`；失败且像 turn 不匹配时，前端退回 `turn/start`。Ctrl/Cmd+Enter 只入队。队列在网关可用时持久化，由网关在 `turn/completed` 后派发，浏览器关掉也会继续。

```mermaid
sequenceDiagram
  participant U as ChatPage
  participant C as CodexClient
  participant G as CodexGateway
  participant Q as ModelQuotaGuard
  participant K as CheckpointService
  participant B as BudgetGuard
  participant E as Engine
  participant DB as SQLite

  U->>C: startTurn / steerTurn / enqueue
  C->>G: /ws JSON-RPC
  alt turn/start
    G->>Q: checkBeforeTurn
    Q-->>G: 超额则 -32001，不建 run
    G->>K: capture pre_turn
    G->>DB: createRun
    G->>B: armRun（有默认预算时）
    G->>E: turn/start
    E-->>G: turn id
    G->>DB: 绑定 checkpoint 与 turn
  else turn/steer 且上游支持
    G->>E: turn/steer
  else queue
    G->>DB: enqueueSubmission
    G->>G: 无活跃 run 则立刻 drain
  end
  E-->>G: turn/started，item delta，turn/completed
  G->>C: 原样通知扇出到全部 /ws
  G->>DB: appendEvent（delta 类噪声不落库）
  G->>G: turn/completed 后抽 episode，再 drain 队列
```

附件不走 HTTP 上传。图片作为 `{type:"image"}` 放进 turn 输入；其他文件经 `/ws` 的 `fs/createDirectory` 与 `fs/writeFile` 写入 `$CODEX_HOME/uploads/<threadId>/`，再以 mention 发送。`!cmd` 走 `thread/shellCommand`，不开 turn。

编辑重发：必要时 `turn/interrupt`，可选恢复检查点，再 `thread/revert`，重读历史，然后新的 `turn/start`。分支重跑：`thread/fork`（没有上一轮则 `thread/start`），再在新线程发送。压缩是 `thread/compact/start`。检查器的远程 diff 和摘要分别是 `gitDiffToRemote`、`getConversationSummary`。

### 4.2 审批

交互式会话因为审批策略是 `never`，常规路径不会弹出审批。无头触发器使用 `approvalPolicy: "on-request"`，审批仍会到达网关。多个标签、HTTP 和远程渠道共用一次原子解析。

```mermaid
sequenceDiagram
  participant E as Engine
  participant G as CodexGateway
  participant P as PolicyEngine
  participant DB as SQLite
  participant W as 全部 /ws 标签
  participant H as ChannelHub

  E->>G: server request
  G->>P: evaluate(method, params, run, trigger)
  G->>DB: recordPendingApproval
  alt allow 或 deny
    G->>G: resolveApproval(policy:ruleId)
    G->>E: respondToServerRequest
    G->>W: serverRequest/resolved
  else ask
    G->>W: 原始 JSON-RPC 请求
    G->>H: notifyApprovalRequired
    H-->>G: 单次 callbackToken
    W->>G: 响应帧，或 HTTP resolve，或回调
    G->>DB: resolveApprovalAtomic，只有一个胜者
    G->>E: respondToServerRequest
    G->>W: serverRequest/resolved
  end
```

用户规则按优先级匹配 scope、method、cwd 前缀和命令正则。未命中时，无头运行再套内置拒绝：破坏性 shell，以及只读 sandbox 下的写文件和权限审批。其余为 `ask`。

### 4.3 无人值守、熔断与进化

```mermaid
sequenceDiagram
  participant T as TriggerEngine
  participant E as Engine
  participant B as BudgetGuard
  participant G as CodexGateway
  participant X as EpisodeExtractor
  participant D as EvolutionDistiller
  participant H as ChannelHub

  Note over T: cron tick / fs.watch / 已验签 webhook
  T->>E: thread/resume 或 thread/start
  T->>B: armRun（trigger 自己的预算）
  T->>E: turn/start
  E-->>G: tokenUsage / turn/completed
  alt 超出 token、轮次或墙钟
    B->>E: turn/interrupt
    B->>G: onBreach
    G->>X: extractForRun
  else 正常结束
    G->>X: extractForRun
    G->>H: notifyRunCompleted（仅 trigger run）
    G->>G: drainQueueForThread
  end
  Note over D: 人显式 distill / verify / apply
  D->>D: 草稿仍是 draft，apply 才写策略或文件
```

渠道入站先验 `X-Codex-Signature`，再按 `sessionKey` 找或建线程（sandbox 为 `workspace-write`，与触发器默认的 `read-only` 不同），然后走普通队列。这条队列 drain 会做额度预检、默认预算和检查点。`fireTrigger` 经 `admitTurn` 做额度预检和触发器预算，仍不抓检查点。

模型额度与 run 预算并列。交互式 `turn/start` 和队列 drain 在开跑前检查；超限直接拒绝。跑动中的 token 通知可能再触发 `turn/interrupt`，事件种类仍是 `gateway/budgetExceeded`。

### 4.4 辅助能力（不进轮次）

语音、补全、配置意图、记忆查询和遥测都是请求驱动，不挂在 `turn/start` 上。

```mermaid
flowchart LR
  Voice["useVoiceInput"] -->|"默认"| BrowserSR["浏览器 SpeechRecognition"]
  Voice -->|"备选 POST /transcribe"| STT["SttService"]
  STT --> Magpie["Magpie gemini-3.5-transcribe"]
  STT --> Whisper["whisper / mlx_whisper / whisper-cli"]

  Suggest["usePromptAutocomplete"] -->|"本地匹配"| Local["会话与 history.jsonl"]
  Suggest -->|"停顿后 POST /prompt-complete"| Complete["PromptSuggestService"]
  Complete --> Magpie2["Magpie DeepSeek V4.1 Flash 续写"]

  Intent["向导"] -->|"POST /config-intent"| CIS["ConfigIntentService"]
  CIS --> Magpie3["Magpie，失败则规则解析"]
  CIS -.->|"调用方自己再保存"| Store[("policy / triggers / channels")]

  Mem["MemoryPage"] --> Bridge["AiMemoryBridge"]
  Bridge --> AIM["127.0.0.1:49374 MCP"]
  Mem -->|"inject"| Engine["thread/inject_items"]
```

记忆注入是例外：先读 ai-memory 页面，再 `engine.request("thread/inject_items")`。

## 5. 持久化

库文件默认在 `~/.local/share/codex-web/gateway.db`，不进 `$CODEX_HOME`。表：

| 表 | 用途 |
| --- | --- |
| `events` | 单调 `seq` 的 WAL。默认只留最近 10000 条。 |
| `runs` | 一次执行：线程、turn、trigger、预算、用量、终态。 |
| `queued_submissions` | 持久队列，幂等键去重。 |
| `pending_approvals` | 待审批。`BEGIN IMMEDIATE` 保证只解析一次。 |
| `policy_rules` | 用户 allow / deny / ask。 |
| `triggers` | cron、fs、webhook。 |
| `channels` / `channel_routes` | 外部渠道与 sessionKey 到线程的绑定。 |
| `episodes` + `episodes_fts` | 轮次证据与全文搜索。 |
| `evolution_candidates` | 技能、策略、记忆草稿。 |
| `turn_checkpoints` | Git tree SHA，不是工作区副本。 |
| `thread_context` | thread 到 cwd。 |
| `gateway_settings` | 引擎配置、默认预算、模型额度。额度没有独立表。 |

流式 delta、hook 和 MCP 启动状态只扇出给 `/ws`，不写 `events`。`/ws` 重连不回放 WAL；对话状态靠重新 `thread/resume` 加 `thread/turns/list` 对账。`/gw` 才按 `afterSeq` 回放。

## 6. 升级隔离

网关不修改 Codex 安装。协议漂移由 `server/contract-spec.mjs` 的必需方法、可选方法和降级规则表达。`npm run verify:contract` 拿当前 CLI 的 schema 做比对。缺 `turn/steer` 时，控制面把 steer 降成队列，等 `turn/completed` 再发。缺分页 turn 时，`thread/resume` 与 `thread/read` 会在网关侧用 `thread/turns/list` 把历史拼回。

前端类型在 `src/lib/protocol/generated/`，由已安装的 Codex 生成，不手写。

新建会话默认模型默认为 `gemini-web/gemini-4-hydrogen`，由「配置 → Magpie 模型同步」管理（`MagpieSyncService`，存 `gateway_settings`：`magpie_sync_config` / `magpie_sync_catalog` / `magpie_sync_log`）。首次启动时用 `CODEX_WEB_DEFAULT_MODEL`、`MAGPIE_GATEWAY_URL` 迁移出初始配置，之后以界面为准。保存即生效：网关 `thread/start`、触发器与渠道入站在未传 `model` 时回填新默认模型，同步定时器按新间隔重排；前端经 `GET /api/gateway/magpie-sync` 加载运行时模型目录与默认模型（`applyRuntimeCatalog`），同步关闭或失败时回退到内置的 `magpie-models.generated.ts`。`/v1/models` 的解析规则在 `server/magpie-catalog.mjs`，`npm run models:sync` 与运行时同步共用。`/api/gateway/status` 仍暴露 `defaultNewThreadModel`。

## 7. 与 README 不一致的地方

这些是当前代码的行为，README 还停在更早的描述。

- 开发代理的对端是网关，不是 app-server。
- 服务只监听回环，没有内置 `wss`。
- Origin 允许列表由 `ALLOWED_ORIGIN_PORTS` 决定，不是单一端口；空 Origin 放行。
- 目录树漏了 STT、检查点、补全、遥测、Ops、配置意图、ai-memory 和模型额度。
- 不带 `PORT` 跑 `npm run gateway` 会占用 5180，与 Vite 冲突。`start.sh` 才把网关放在 8099。
- ACP 不是与 codex-v2 等价的自动重连内核。
