# Codex Web

A deep, lightweight browser frontend for [OpenAI Codex CLI](https://github.com/openai/codex), communicating directly with local `codex app-server` over JSON-RPC 2.0 WebSockets.

Built with React 19, TypeScript, Vite 6, and Tailwind CSS v4 under a **"Deeper, Not Bigger"** philosophy: **zero extra upload servers**, **zero PTY scraping**, and strict alignment with generated `codex app-server` v2 protocol contracts.

> 中文简介：面向本地 `codex app-server` 的轻量、深度 Web 客户端。直接复用 v2 JSON-RPC 协议能力，无需额外上传后端或浏览器内 PTY，完整支持多模态附件、右键菜单、主/子 Fork 折叠树、运行中队列与 Steer、MCP 结构化表单、上下文溢出恢复、本地安全防护与断线自愈。

## Key Features

### 1. Rich Chat, Attachments & Context Menus
- **Native FS Attachments (Zero HTTP Upload Server)** — Unified file/image picker, drag-and-drop onto composer or full chat pane, and clipboard paste. Stages files via `fs/createDirectory`, `fs/writeFile`, and race-safe `fs/remove` cleanup into `$CODEX_HOME/uploads/<threadId>/` (20 MB limit, never pollutes your git working tree). Images send multimodal `{ type: "image" }`; non-images send `{ type: "mention" }`.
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

## Prerequisites

- Node.js 20+
- [Codex CLI](https://github.com/openai/codex) installed and available in your `PATH`

## Quick Start

```bash
# 1. Start the Codex app-server and Vite dev server
./start.sh

# 2. Open http://localhost:5180 in your browser
```

`start.sh` will:
- Install dependencies if `node_modules` is missing
- Start `codex app-server --listen ws://127.0.0.1:8099`
- Start the Vite dev server on `http://localhost:5180`

## Development

```bash
npm install

# Terminal 1: start the Codex app-server
codex app-server --listen ws://127.0.0.1:8099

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
- Spawns `codex app-server` on `127.0.0.1:8099`
- Serves the built SPA from `dist/` with path-traversal protection
- Proxies `/ws` WebSocket connections with strict loopback `Origin` verification
- Exposes `/healthz` reflecting live app-server status

## Testing & Protocol Sync

```bash
# Run unit, component, security, stress, and live codex app-server wire tests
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
├── server.mjs                        # Production SPA server + hardened WS proxy
├── server-security.mjs               # Loopback Origin & static path safety helpers
├── start.sh                          # Local dev launcher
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
