# Codex Web

A browser-based frontend for [OpenAI Codex CLI](https://github.com/openai/codex), inspired by the [Hermes](https://github.com/farion1231/hermes) agent dashboard. Connects to the local Codex app-server via JSON-RPC over WebSocket.

## Features

- **Chat interface** — Start new sessions or resume existing ones, with streaming assistant responses, command approvals, and file-change summaries.
- **Session management** — List, resume, rename, and delete sessions.
- **Config editor** — View and edit Codex configuration through the app-server protocol.
- **Hermes-inspired UI** — Dark theme, collapsible sidebar, connection status strip, mobile overlay.
- **Resilient connection** — Connection timeouts, automatic reconnection with backoff, and clear error states.
- **Keyboard shortcuts** — `Ctrl/Cmd+K` focus chat, `Ctrl/Cmd+Shift+N` new session, `Ctrl/Cmd+,` config page.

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

## Build for Production

```bash
npm run build
```

This runs TypeScript checking and Vite production build. Output is written to `dist/`.

## Production Server

```bash
npm run build
npm start
```

`npm start` runs `node server.mjs`, which:
- Spawns the Codex app-server
- Serves the built SPA from `dist/`
- Proxies WebSocket connections to the app-server

## Testing

```bash
npm test
```

Tests are written with [Vitest](https://vitest.dev/) and [React Testing Library](https://testing-library.com/docs/react-testing-library/intro/).

## Project Structure

```
codex-web/
├── src/
│   ├── App.tsx                 # Sidebar shell and routing
│   ├── main.tsx                # React entry point
│   ├── index.css               # Tailwind v4 theme and animations
│   ├── components/
│   │   ├── ChatItems.tsx       # Message, command, file-change, approval UI
│   │   └── ErrorBoundary.tsx   # Per-page error isolation
│   ├── contexts/
│   │   └── CodexContext.tsx    # WebSocket client provider
│   ├── lib/
│   │   ├── codex-client.ts     # JSON-RPC WebSocket client
│   │   ├── types.ts            # Protocol types
│   │   └── utils.ts            # cn, formatTime, formatDuration
│   └── pages/
│       ├── ChatPage.tsx        # Main chat interface
│       ├── SessionsPage.tsx    # Session list and management
│       └── ConfigPage.tsx      # Config viewer/editor
├── server.mjs                  # Production server + WS proxy
├── start.sh                    # Development convenience script
├── vite.config.ts              # Vite + Tailwind v4 config
└── vitest.config.ts            # Test config
```

## Architecture Notes

- The frontend speaks the Codex app-server JSON-RPC protocol (`thread/start`, `turn/start`, `config/read`, etc.) over a WebSocket connection.
- The WebSocket URL is inferred from `window.location`:
  - Dev: `ws://localhost:5180/ws` (proxied to `ws://127.0.0.1:8099`)
  - Production: `wss://<host>/ws` or `ws://<host>/ws`
- Codex app-server does not expose a PTY endpoint, so this UI uses structured message items rather than a terminal emulator like Hermes's xterm.js integration.

## License

MIT
