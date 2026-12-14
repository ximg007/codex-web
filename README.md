# Codex Web

A deep, upgrade-resilient browser frontend & **Super-Agent Control Plane Gateway (`codex-gateway`)** for [OpenAI Codex CLI](https://github.com/openai/codex) (and interchangeable ACP stdio agent engines).

Built with React 19, TypeScript, Vite 6, Tailwind CSS v4, and zero-native-dependency Node.js (`node:sqlite` WAL) under a **"Deeper, Not Bigger"** philosophy: **zero fork of Codex**, **upgrade-immune sidecar control plane**, and strict verification against generated `codex app-server` v2 protocol contracts.

> 中文简介：面向本地 `codex app-server` 的深度 Web 前端与**抗升级控制面网关（`codex-gateway`）**。前端完整支持多模态附件、右键菜单、主/子 Fork 折叠树、持久化队列与 Steer、MCP 结构化表单、上下文溢出恢复与 Evolution Inbox；后端独立搭载 SQLite WAL 事件流重放、托管守护进程直连、`verify:contract` 升级门禁、确定性策略护栏、预算硬熔断、Cron/FS/Webhook 自主触发器、标准本地 MCP 扩展缝、闭环 Episode 进化与多引擎（ACP stdio）解耦。

## Key Features

### 1. Rich Chat, Attachments & Context Menus
- **Native FS Attachments (Zero HTTP Upload Server)** — Unified file/image picker, drag-and-drop onto composer or full chat pane, and clipboard paste. Stages files via `fs/createDirectory`, `fs/writeFile`, and race-safe `fs/remove` cleanup into `$CODEX_HOME/uploads/<threadId>/` (20 MB limit, never pollutes your git working tree). Images send multimodal `{ type: "image" }`; non-images send `{ type: "mention" }`.
- **Cursor-Style Edit & Resend / Fork & Resend (P10.1)** — Click **编辑** (or right-click **编辑并重发**) on any sent user message to edit the prompt inline while keeping or trimming original attachments (`@file`, `$skill`, images). Choose **保存并重跑** (auto-interrupts active turn if running, calls `thread/revert`, re-hydrates retained history, and starts a new turn immediately; warns clearly that local file edits are not reverted) or **分支重跑** (preserves the original conversation, forks before that turn, and executes the revised prompt on the new branch). External `thread/reverted` notifications stay synchronized across tabs.
- **Dual-Tier Voice Input (P10.2)** — Real-time browser Web Speech dictation (`zh-CN` / `en-US`, cursor-aware insertion, live interim preview, `Alt+V` shortcut) paired with a local offline `MediaRecorder` → `POST /api/gateway/transcribe` fallback backed by auto-detected local `whisper` / `whisper-cli` / `mlx_whisper` (`GET /api/gateway/stt`, 10 MB cap, shell-free `execFile`, automatic temp-dir cleanup, and automatic fallback prompt when browser online speech hits network errors).
- **Turn-Level Git Tree Checkpoints & Undoable File Rollback (P11)** — `codex-gateway` automatically captures a zero-pollution workspace tree snapshot (isolated `GIT_INDEX_FILE` + `git write-tree`, never touching `.git/index`, `HEAD`, `refs/stash`, or gitignored files) before every `turn/start` into SQLite (`turn_checkpoints`). When editing & resending a message, opt in to **同时恢复工作区文件到此轮之前** with live diff preview (`GET /api/gateway/checkpoints/:id/preview`), automatic `pre_restore` safety backup, and one-click **撤销文件恢复** (`POST /api/gateway/checkpoints/:id/restore`).
- **Context Precision Pruning & Message Pinning (P12)** — Pin any key user/assistant message via hover or right-click (**钉选**). The Inspector Context tab breaks down estimated tokens across User, Assistant, Command Output, File Diff, Tool/MCP, and Reasoning with click-to-jump Top 5 heaviest items, plus one-click **精简新会话** to launch a clean thread pre-seeded with only your Goal and pinned decisions (stripping noisy tool dumps).
- **Closed-Loop Telemetry & Evolution A/B Replay (P13)** — `GET /api/gateway/telemetry` aggregates live cache hit rate, run success rate, tool retry rate, approval decline rate, and top friction hotspots directly from `gateway.db`. `EvolutionDistiller.evaluateCandidate` computes baseline vs. treatment A/B friction reduction (`abComparison`) and automatically flags overly broad `allow` policy rules (`overly_broad_allow_rule`), rendered directly inside the **Evolution Inbox** in `/tools`.
- **Contextual Right-Click Menus** — Portal-rendered, viewport-clamped, keyboard-navigable menus across **Message bubbles** (copy/quote selection, copy Markdown, reuse in composer, branch/fork, revert), **Sidebar sessions** (open, inline rename, fork, pin/move to section, copy ID, archive, delete), and **Chat canvas** (new chat, attach, compact, inspector, export). Hold `Shift + Right-click` to access the native browser menu.
- **Inline Unsandboxed Shell (`!cmd`) & In-Thread Search** — Prefix commands with `!` when idle to run host shell commands via `thread/shellCommand` with a prominent `UNSANDBOXED SHELL` badge. Search across all messages, commands, diffs, reasoning, and MCP calls via `Shift+Cmd/Ctrl+F` or `/find` with match counter and jump highlighting.

### 2. Session Tree, Sections & Safe Deletion
- **Main Thread + Collapsible Child Fork Tree** — Hydrates parent-child `forkedFromId` relationships via lightweight `thread/read(includeTurns: false)` and collapses child forks under their main root thread (`▸ N` toggle, auto-expanded when a child fork is active).
- **Server-Owned Thread Sections & Unread Badges** — Syncs `threadSection/*` and `thread/section/move` for sidebar grouping (`Pinned` + custom folders) and listens to `thread/readState/changed` for cross-client unread activity indicators.
- **Safe Deletion & Lock Handling** — Automatically calls `thread/unsubscribe` before deletion and on thread switches; detects child-fork trees to offer strict **children → parent** cascade deletion (`Delete tree (N)`), surfaces explicit server errors (including `active writer` locks), and provides one-click **Archive** fallback.

### 3. Deep Protocol & Cognitive Loop
- **In-Flight Queue & Steer Lifecycle** — During active turns, submit immediate steers (`Enter` → `turn/steer`) or queue follow-up prompts (`Cmd/Ctrl+Enter` / Queue button). Supports inline edit, cancel, promote-to-steer with failure rollback, and automatic flush on clean `turn/completed` (pauses safely on turn error or pending approvals).
- **MCP Elicitation Native Forms & Approvals** — Renders `mcpServer/elicitation/request` natively for both `form` / `openai/form` / `openaiForm` schemas (string/format, number/integer, boolean, single/multi-select enums, required validation) and safe `url` mode, alongside structured cards for command, file-patch, permissions, and `requestUserInput` prompts.
- **Context Pressure, Overflow Recovery & Goal Pinning** — Non-blocking `MemoryPressureBanner` at `>= 80%` (`>= 90%` critical) and DeepSeek-harness-inspired `ContextOverflowBanner` for `CONTEXT_WINDOW_EXCEEDED` errors with one-click **Compact** and **Fork**. Server-persisted thread objectives & token budgets via `thread/goal/get|set|clear` (with explicit `origin: "user"` provenance).
- **Next-Step Predictions & Deep Inspector** — Surfaces `thread/prediction/updated` suggestions as a compact pill above the composer. The right-side Inspector drawer displays Token Telemetry, Pinned Goal progress, on-demand `getConversationSummary`, unified Turn Diff + on-demand `gitDiffToRemote`, and tool/agent Activity.

### 4. Security, Performance & Resilience
- **Loopback CSWSH & Path Traversal Defense** — Production server (`server.mjs` + `server-security.mjs`) enforces strict same-port loopback `Origin` verification on `/ws` upgrades, traversal-safe static asset resolution, bounded pre-open WS buffers, live `/healthz` checks, and graceful `SIGINT`/`SIGTERM` shutdown.
- **Wire-Level Noise Suppression & Wake Recovery** — Negotiates `InitializeCapabilities` (`experimentalApi: true` + `optOutNotificationMethods`) to suppress unused high-volume notifications at the server, probes half-open sockets on tab sleep/wake (`visibilitychange`) and `online` events, and reconciles active thread state via `thread/read` + `thread/goal/get` after reconnects.
- **Long-Thread Performance** — `React.memo`-isolated timeline items (`ThreadTimelineItem`), 256 KB tail-bounded live command output buffers, `thread/turns/list` upward history pagination, and route-level `React.lazy` splitting for `/sessions`, `/tools`, and `/config`.

### 5. Upgrade-Resilient Control Plane (`codex-gateway`, P6–P9)
- **Managed Daemon Attachment & Upgrade Contract Gate (P6)** — Automatically attaches via `ws+unix://` to the running managed `codex app-server daemon` (preventing CLI vs daemon version splits) with an authenticated `--ws-auth capability-token` fallback. Persists all control-plane state outside `$CODEX_HOME` in `~/.local/share/codex-web/gateway.db` (SQLite WAL): monotonic `seq` event replay (`/gw?afterSeq=N`), multi-tab `/ws` multiplexing, atomic single-winner approval mutex, durable server-side queue auto-drain (runs even with 0 browsers open), `CapabilityManifest` degradation, and `npm run verify:contract`.
- **Policy Guardrail, Budget Circuit Breaker, Autonomous Triggers & Local MCP (P7)** — Deterministic `PolicyEngine` auto-denies destructive shell commands & read-only writes in headless runs and supports user allow/deny rules; `BudgetGuard` hard-interrupts runs exceeding `maxTotalTokens`, `maxWallClockMs`, or `maxTurns`; `TriggerEngine` runs 5-field Cron, `fs.watch`, and HMAC-SHA256 signed webhooks headlessly; embedded Streamable HTTP MCP server (`POST /mcp`, `codex-web-control`) exposes 5 upgrade-immune control tools to the agent.
- **Closed-Loop Evolution Engine & Evolution Inbox (P8)** — `EpisodeExtractor` automatically captures evidence-bounded run telemetry (tools, retries, approvals, compaction, diff files, friction tags, explicit `evidenceGaps`) into SQLite + FTS5; `EvolutionDistiller` generates gated `draft` candidates (`SKILL.md`, `PolicyEngine` rules, durable memory notes) with offline replay evaluation and path-sandboxed explicit approval via the **Evolution Inbox** in `/tools`.
- **Multi-Surface Channels & Multi-Engine Port (P9)** — `ChannelHub` pushes approval/completion alerts to macOS, signed webhooks, Telegram, or Feishu with single-use signed remote approval callbacks (syncing `serverRequest/resolved` across all Web tabs) and `sessionKey`-bound inbound routing. `AcpStdioAdapter` (`CODEX_GATEWAY_ENGINE=acp-stdio`) proves full engine-agnostic decoupling via `AgentEnginePort`.

## Prerequisites

- Node.js 22.13+ / 24+ (uses built-in `node:sqlite` WAL + FTS5 with zero native addons)
- [Codex CLI](https://github.com/openai/codex) installed and available in your `PATH` (or running managed `codex app-server daemon`)

## Quick Start

```bash
# 1. Start codex-gateway (attached to managed daemon) and Vite dev server
./start.sh

# 2. Open http://localhost:5180 in your browser
```

`start.sh` will:
- Install dependencies if `node_modules` is missing
- Start `codex-gateway` on `http://127.0.0.1:8099` (connecting to the managed `codex app-server daemon` over `ws+unix://`)
- Start the Vite dev server on `http://127.0.0.1:5180` (proxying `/ws`, `/gw`, `/api`, `/healthz`)

## Development

```bash
npm install

# Terminal 1: start codex-gateway
PORT=8099 ALLOWED_ORIGIN_PORTS=8099,5180 npm run gateway

# Terminal 2: start the Vite dev server
npm run dev
```

The dev server proxies WebSocket connections at `/ws` to the app-server.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Cmd/Ctrl + K` | Focus chat composer |
| `Shift + Cmd/Ctrl + N` | Start a new chat |
| `Shift + Cmd/Ctrl + F` | Toggle in-thread search |
| `Cmd/Ctrl + ,` | Open Config page |
| `Enter` (while turn active) | Send `turn/steer` immediately |
| `Cmd/Ctrl + Enter` (while turn active) | Enqueue follow-up prompt |
| `Shift + Right-click` | Show native browser context menu |

## Build for Production

```bash
npm run build
```

This runs TypeScript checking (`tsc -b`) and Vite production build into `dist/`.

## Production Server

```bash
npm run build
npm start
```

`npm start` runs `node server.mjs`, which:
- Connects `codex-gateway` to the running managed `codex app-server daemon` over `ws+unix://` (or falls back to an authenticated `--ws-auth capability-token` child process)
- Opens `~/.local/share/codex-web/gateway.db` in SQLite WAL mode
- Serves the built SPA from `dist/` with path-traversal protection
- Exposes `/ws`, `/gw?afterSeq=N`, `/api/gateway/*`, `/mcp`, and `/healthz` with strict loopback `Origin` verification

## Default Model & Environment Variables

New conversations default to **`gemini-web/gemini-4-hydrogen`** (Magpie's Gemini Web Hydrogen model) across both the web UI and headless gateway thread creation (`thread/start`, triggers, and inbound channels).

The default model and the Magpie model sync are set in **配置 → Magpie 模型同步**: an on/off switch, the gateway address (blank = auto-detect), the sync interval (minutes, 0 = manual only, default 30), the new-thread default model, 立即同步, 恢复默认 and a 50-entry change log. Settings are validated, stored in `gateway.db` (`gateway_settings`) and apply at once without a rebuild. When sync is off or Magpie is unreachable, the UI falls back to the bundled `magpie-models.generated.ts` snapshot (`npm run models:sync`).

| Environment Variable | Default | Purpose |
| --- | --- | --- |
| `CODEX_WEB_DEFAULT_MODEL` | `gemini-web/gemini-4-hydrogen` | Seeds the 配置 → Magpie 模型同步 default model on first boot only; the UI setting wins afterwards |
| `VITE_DEFAULT_MODEL` | `gemini-web/gemini-4-hydrogen` | Build-time fallback for the web UI until the gateway setting has loaded |
| `CODEX_AUTOCOMPLETE_MODEL` | `vertex-ai/deepseek-v4.1-flash-1017-maas,...` | Comma-separated fallback list for Tab prompt autocomplete |
| `CODEX_INTENT_MODEL` | `vertex-ai/deepseek-v4.1-flash-1017-maas,...` | Comma-separated fallback list for config intent parsing |
| `MAGPIE_GATEWAY_URL` | auto from `~/.config/magpie/gateway.json` | Gateway base URL for `npm run models:sync`; also seeds the sync gateway address on first boot |

## Testing & Protocol Sync

```bash
# Verify protocol contract compatibility after running `codex update`
npm run verify:contract

# Run unit, component, security, chaos/durability, evolution, and live wire tests
npm test

# Regenerate TypeScript protocol types from your installed codex CLI
npm run protocol:sync
```

Tests are written with [Vitest](https://vitest.dev/) and [React Testing Library](https://testing-library.com/docs/react-testing-library/intro/), including live wire-contract verification against `codex app-server`.

## Project Structure

```
codex-web/
├── src/
│   ├── App.tsx                       # App shell, sidebar, lazy route splitting
│   ├── components/
│   │   ├── ChatComposer.tsx          # Composer, attachments, slash commands, !cmd shell
│   │   ├── ChatControlStrips.tsx     # Pressure/overflow banners, goal pin, queue, search, predictions
│   │   ├── ChatItems.tsx             # Messages, commands, diffs, approvals, tool cards
│   │   ├── ContextMenu.tsx           # Accessible portal context menu
│   │   ├── EvolutionInbox.tsx        # P8 gated SKILL.md/Policy/Memory review & FTS5 episode search
│   │   ├── InspectorDrawer.tsx       # Telemetry, Goal, Summary, Turn/Remote Diff, Activity
│   │   ├── McpElicitationCard.tsx    # Native MCP form & URL elicitation renderer
│   │   ├── SidebarSessions.tsx       # Server sections, main/child fork tree, safe delete
│   │   └── ThreadTimelineItem.tsx    # Memoized timeline item dispatcher
│   ├── contexts/
│   │   └── CodexContext.tsx          # Connection lifecycle, sections, unread state, wake probes
│   ├── hooks/
│   │   ├── useThreadAttachments.ts   # Native FS attachment upload & drag-drop
│   │   ├── useThreadContextMenu.tsx  # Message & canvas right-click actions
│   │   ├── useThreadLifecycle.ts     # Resume/start, pagination, reconnect reconciliation
│   │   └── useThreadQueue.ts         # In-flight prompt queue, steer promotion & rollback
│   ├── lib/
│   │   ├── codex-client.ts           # JSON-RPC 2.0 WebSocket client & capability negotiation
│   │   ├── thread-reducer.ts         # Pure thread state machine & bounded stream buffers
│   │   ├── thread-tree.ts            # Main/child fork tree builder & post-order delete helper
│   │   ├── thread-search.ts          # Full-item in-thread search index
│   │   ├── attachments.ts            # Upload path sanitization & base64 encoding
│   │   └── protocol/generated/       # Auto-generated codex app-server v2 types
│   └── pages/
│       ├── ChatPage.tsx              # Main chat workspace
│       ├── SessionsPage.tsx          # Full session browser & management
│       ├── ToolsPage.tsx             # Skills & MCP server management
│       └── ConfigPage.tsx            # Config viewer/editor
├── server/
│   ├── types.d.mts                   # AgentEnginePort, CapabilityManifest, WAL record types
│   ├── store.mjs                     # Zero-dep node:sqlite WAL + FTS5 migrations & queries
│   ├── daemon-resolver.mjs           # Managed daemon ws+unix:// discovery + version unification
│   ├── contract-spec.mjs             # Required/optional protocol contracts & degradation rules
│   ├── codex-v2-adapter.mjs          # Persistent auto-reconnecting Codex v2 AgentEnginePort
│   ├── acp-engine-adapter.mjs        # P9 second AgentEnginePort over ACP JSON-RPC stdio
│   ├── engine-factory.mjs            # CODEX_GATEWAY_ENGINE=codex-v2 | acp-stdio selector
│   ├── policy-engine.mjs             # P7 deterministic approval guardrail rules
│   ├── budget-guard.mjs              # P7 hard token / turn / wall-clock circuit breaker
│   ├── trigger-engine.mjs            # P7 Cron / fs.watch / HMAC-SHA256 webhook runner
│   ├── mcp-control-server.mjs        # P7 embedded Streamable HTTP MCP server (POST /mcp)
│   ├── evolution-engine.mjs          # P8 EpisodeExtractor + gated EvolutionDistiller
│   ├── channel-hub.mjs               # P9 multi-surface alerts, remote approvals, sessionKey router
│   ├── gateway.mjs                   # CodexGateway control plane orchestrator
│   └── verify-contract.mjs           # `npm run verify:contract` upgrade survival CLI
├── server.mjs                        # Production SPA server + codex-gateway entrypoint
├── server-security.mjs               # Loopback Origin & static path safety helpers
├── start.sh                          # Local dev launcher
├── docs/plans/                       # Architecture RFCs (P0–P9)
└── vite.config.ts                    # Vite + Tailwind v4 build config
```

## Architecture Notes

- The frontend speaks the Codex app-server v2 JSON-RPC protocol (`thread/*`, `turn/*`, `fs/*`, `threadSection/*`, `thread/goal/*`, `mcpServer/*`, `gitDiffToRemote`, `getConversationSummary`, etc.) over WebSockets.
- The WebSocket URL is inferred from `window.location`:
  - Dev: `ws://localhost:5180/ws` (proxied to `ws://127.0.0.1:8099`)
  - Production: `wss://<host>/ws` or `ws://<host>/ws`
- Rather than scraping a PTY with xterm.js, the UI renders structured protocol items directly for crisp diffs, approvals, forms, search, and zero layout shift.

## License

MIT
