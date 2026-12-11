# Codex Web Deep Upgrade Design (Deeper, Not Bigger)

Date: 2026-12-11
Target: `/Users/adisonlau/codex-web`
Runtime Baseline: `codex-cli 0.177.1` (`codex app-server generate-ts`, 721 v2 protocol types)

## 1. Primary-Source Audit: What Is Actually Broken or Drifted

Audit against live `codex app-server generate-ts` output (generated on this machine, 2026-12-11):

### P0 Protocol Drift & Silent Failures
1. **Approval handshake is broken (`src/pages/ChatPage.tsx`)**:
   - Current UI sends `{ decision: "approve" | "deny" }`.
   - Real v2 schema (`CommandExecutionApprovalDecision`, `FileChangeApprovalDecision`) requires `"accept" | "acceptForSession" | { acceptWithExecpolicyAmendment } | { applyNetworkPolicyAmendment } | "decline" | "cancel"`.
   - Missing server-request types: `item/tool/requestUserInput` (`ToolRequestUserInputParams`), `item/permissions/requestApproval` (`PermissionsRequestApprovalParams`), `mcpServer/elicitation/request`.
   - Missing `serverRequest/resolved` notification handling (stale cards remain stuck when resolved elsewhere or timed out).
2. **`FileUpdateChange` schema mismatch & missing diff (`src/lib/types.ts`, `src/components/ChatItems.tsx`)**:
   - Current UI expects `{ path, changeKind: string }`.
   - Real v2 schema is `{ path, kind: PatchChangeKind, diff: string }` where `PatchChangeKind = { type: "add" } | { type: "delete" } | { type: "update", move_path: string | null }`.
   - Both per-item `diff` and turn-level `turn/diff/updated` unified diffs are dropped.
3. **Thread resume is read-only (`src/pages/ChatPage.tsx`, `src/lib/codex-client.ts`)**:
   - Opening a historical session calls `thread/read` without `thread/resume`, so the thread is not loaded/attached in `app-server` for follow-up turns.
4. **Hardcoded obsolete model catalog (`src/lib/models.ts`)**:
   - Static list with heuristic `supportsReasoning()` instead of querying `model/list` (which provides `supportedReasoningEfforts`, `defaultReasoningEffort`, `inputModalities`, `serviceTiers`, `isDefault`) and overriding `model` / `effort` / `approvalPolicy` / `sandboxPolicy` / `cwd` via `turn/start`.

### P1 Streaming, State Ownership & Observability Gaps
5. **Dropped live deltas & thread items**:
   - Missing streaming deltas: `item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`, `item/commandExecution/outputDelta`, `item/plan/delta`, `item/fileChange/patchUpdated`.
   - Missing turn/thread telemetry: `turn/plan/updated`, `turn/diff/updated`, `thread/tokenUsage/updated` (`modelContextWindow`, `cachedInputTokens`, `reasoningOutputTokens`), `thread/compacted`, `warning` / `error`.
   - Silently dropped `ThreadItem` variants (`return null`): `mcpToolCall`, `dynamicToolCall`, `webSearch`, `collabAgentToolCall`, `subAgentActivity`, `contextCompaction`, `imageView`, `imageGeneration`, `enteredReviewMode`, `exitedReviewMode`.
6. **No in-flight steering (`turn/steer`)**:
   - While a turn is running, user can only hard-interrupt (`turn/interrupt`) instead of steering with `turn/steer` (`expectedTurnId` optimistic guard).
7. **State ownership & render bottleneck**:
   - No request-generation / thread-scope fencing (switching threads mid-request can overwrite state).
   - `SidebarSessions.tsx` polls `listThreads(10)` every 30s instead of reacting to `thread/started`, `thread/name/updated`, `thread/status/changed`, `thread/deleted`, `thread/archived`.
   - `MarkdownRenderer.tsx` re-parses the entire streaming string with `ReactMarkdown + rehypeHighlight` on every single token delta without render-duration throttling.
   - `App.tsx` omits `"reconnecting"` from `STATUS_MAP` (displays red `Disconnected`).

## 2. Primary-Source Benchmarks (GitHub, Dec 2026)

| Source Repo | Concrete Mechanism Extracted | What We Deliberately Reject (Not Bigger) |
|---|---|---|
| `openclaw/openclaw` (`ui/AGENTS.md`, `ui/src/pages/chat/*`) | 1) Server owns truth; renderer caches carry `(connection, threadId, generation)` fencing. 2) Stream reconciliation & causal boundaries (`stream-reconciliation.ts`, `chat-tool-activity-coalesce.ts`, `chat-queue-steer-lifecycle.test.ts`). 3) Generated protocol validators (`protocol-validators.generated.test.ts`). 4) Zero-CLS & main-thread render budget measured with `PerformanceObserver('layout-shift')`. | Do not rewrite to Solid 2, do not add workboards/channels/cron/i18n translation pipelines. |
| `NousResearch/hermes-agent` (`web/AGENTS.md`, `StructuredReasoning.tsx`, `MemoryPressureBanner.tsx`) | 1) Structured reasoning segments (Prose / Action / Result) instead of flat bullet dumps. 2) Surface runtime pressure & silent failures with stateful recovery banners (context window pressure, auth/rate-limit/compaction notices). 3) High-density session cockpit around the real runtime. | Do not replace structured JSON-RPC chat with a raw xterm PTY wrapper (Codex has a typed v2 JSON-RPC protocol that gives richer UI than PTY scraping). |
| `deepseek-ai/chat-demo` (`useThrottleMarkdownRender.ts`) & `deepseek-ai/deepseek-harness` (`apps/web/stress-tests/reasoning-chunks.stress.ts`, `vitest.web.perf.config.ts`) | 1) Adaptive render-duration throttling: `nextAllowed = now + min(2000, lastRenderMs * 2)` during streaming, instant flush on completion. 2) Separate durable session projection from live stream events. 3) High-cardinality reasoning/delta stress tests (`reasoning-chunks.stress.ts`) + perf test lane. | Do not introduce Cordis plugin runtime or Electron desktop packaging. |

## 3. Brainstorm: 3 Architectural Routes (Tradeoffs)

- **Option A — Cosmetic UI Refresh (Rejected)**:
  - Restyle CSS, add dark/light theme switcher and animations, keep current `types.ts` and `ChatPage.tsx`.
  - Fatal flaw: Approval buttons stay broken, resume stays broken, live reasoning/output/diff stay invisible. "Pretty shell over broken wiring."
- **Option B — Platform Rewrite ("Bigger", Rejected)**:
  - Migrate to Solid 2 or Cordis plugin architecture, add multi-agent canvas, built-in xterm terminal, file explorer IDE, plugin marketplace.
  - Fatal flaw: Violates "deeper, not bigger" and Simplicity First; 10x code volume with worse reliability.
- **Option C — Protocol-Truthful, Stream-Native Deep Core (Recommended)**:
  - Keep the lean React 19 + Vite + Tailwind + Vitest stack (~20 files).
  - Replace hand-written drifting types with a **generated protocol contract** from `codex app-server generate-ts` (scoped clean wrapper + schema contract tests).
  - Build a **pure, testable Thread Stream Reducer** (`src/lib/thread-store.ts`) owning request generation, item identity, streaming deltas (message/reasoning/command/plan/diff), approval lifecycle (`serverRequest/resolved`), and token/context telemetry.
  - Upgrade the **Chat & Inspector Experience** with DeepSeek-style adaptive Markdown throttling, Hermes-style structured live reasoning & resource/context pressure bar, native unified diff viewer, `turn/steer`, interactive `requestUserInput` & full approval actions, and live `model/list` + effort/sandbox/approval controls.

## 4. Phased Implementation Plan (Superpowers / TDD)

### Phase 1: Protocol Truth & Pure Stream Reducer (Foundation)
1. Add npm script `protocol:sync` running `codex app-server generate-ts` into `src/lib/protocol/generated/` (or selective generated core types) and eliminate mismatched hand-written types.
2. Fix `CodexClient`:
   - Add `resumeThread`, `listModels`, `steerTurn`, `forkThread`, `compactThread`, `archiveThread`, `listThreadTurns`, `readAccountRateLimits`.
   - Support full `TurnStartParams` (`model`, `effort`, `approvalPolicy`, `sandboxPolicy`, `cwd`).
   - Fix `ApprovalDecision` response payloads and track `serverRequest/resolved`.
   - Fix `STATUS_MAP` (`reconnecting`) and reconnect re-hydration (`thread/resume`).
3. Create pure `src/lib/thread-reducer.ts` (zero React coupling):
   - Request-generation guard against thread-switch race conditions.
   - Deterministic reducer for `item/started`, `item/completed`, `item/agentMessage/delta`, `item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`, `item/commandExecution/outputDelta`, `item/plan/delta`, `turn/plan/updated`, `turn/diff/updated`, `thread/tokenUsage/updated`, `thread/compacted`, `serverRequest/resolved`.
4. **Verify**: Unit tests + recorded real `app-server` JSON-RPC wire fixtures + `tsc -b` + `vitest run`.

### Phase 2: Deep Streaming UX, Approvals & Zero Silent Drops
1. **Adaptive Streaming Markdown (`src/hooks/useThrottleMarkdownRender.ts` + `MarkdownRenderer.tsx`)**:
   - Port DeepSeek's render-duration throttle + streaming unclosed-fence safeguard; memoize completed messages so streaming never re-renders history.
2. **Hermes-Style Structured Live Reasoning & Tool Coalescing (`src/components/ChatItems.tsx`)**:
   - Live streaming reasoning card with elapsed timer, collapsible summary/content, auto-collapse on final answer.
   - Live streaming command output tail with parsed `commandActions` summary.
   - Real unified diff renderer for `fileChange` (`PatchChangeKind` + `diff`) and turn-level diff drawer/panel.
   - First-class cards for `mcpToolCall`, `webSearch`, `collabAgentToolCall` / `subAgentActivity`, `contextCompaction`, `imageView`, `enteredReviewMode`/`exitedReviewMode`, plus a safe fallback inspector for any future unknown item type (zero `return null` silent drops).
3. **Full Approval & User-Input Cards**:
   - `CommandExecutionRequestApproval`: Accept once, Accept for session, Accept with execpolicy amendment (when proposed), Decline, Cancel + reason/cwd/network context.
   - `FileChangeRequestApproval` & `PermissionsRequestApproval` & `ToolRequestUserInput` (interactive options + custom input).
4. **In-Flight Steering (`turn/steer`) & Live Model/Effort Bar**:
   - Drive `ModelSelector` from live `model/list` + `supportedReasoningEfforts` picker + compact `ContextWindowMeter` (`tokenUsage / modelContextWindow`, cached tokens, manual compact trigger).
   - While `turnActive`, input box supports **Steer** (`Enter` or button) alongside **Stop** (`Esc`/button).
5. **Verify**: Component tests + live `codex app-server` integration smoke test in headless Chromium / DevTools.

### Phase 3: Event-Driven Sessions, Hardening & External Benchmarks
1. Replace 30s sidebar polling with event-driven session store (`thread/started`, `thread/name/updated`, `thread/status/changed`, `thread/deleted`, `thread/archived`) + `fork` / `archive` actions.
2. Harden `ConfigPage` (read-only structured diagnostics + safe keyPath writes instead of destructive root `keyPath: ""` overwrite).
3. **External Proof Suite**:
   - Wire-contract test against live `codex app-server --listen ws://127.0.0.1:<ephemeral>` (`initialize`, `model/list`, `thread/start`, `thread/resume`, `thread/list`).
   - High-cardinality streaming stress benchmark (1,000+ reasoning/message/command deltas; assert main-thread frame time & no runaway re-renders).
   - Playwright / Chrome DevTools real-browser verification at 400px, 820px, 1280px viewports asserting `CLS < 0.01`, zero console errors, zero uncaught exceptions.
