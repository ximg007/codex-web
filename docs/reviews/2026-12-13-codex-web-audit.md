# Codex Web 审计决策记录

日期：2026-12-13
范围：`/Users/adisonlau/codex-web` 工作区相对 `origin/main`（`8668547`）的未提交代码，外加这次复现后的修复。
方法：不把 `docs/` 里的摘要当证据。缺陷必须能用协议类型、失败测试或可观察状态证明。外部完成标准是仓库 CI 的 `npm run check`（`tsc` + `vitest`）。

## 已复现并修复

| ID | 决定 | 证据 |
| --- | --- | --- |
| AUD-1 | 额度拒绝发生在 `prepareTurn` 时，队列项已经是 `dispatching`，异常又在 `claim` 之后、内层 `catch` 之前抛出。项会永远停在 `dispatching`，后续 drain 只认 `pending`。改为记 `failed` 并发出 `gateway/queueFailed`。 | `src/lib/model-quota-guard.test.ts` |
| AUD-2 | `TokenUsageBreakdown` 里 `cachedInputTokens`、`reasoningOutputTokens` 是输入/输出的子集。同一仓库的 `src/lib/cache-telemetry.ts` 用命中率 `cached / input` 表达这一点。额度守卫把它们再加一次，会提前打断还没到账的回合。协议快照不再相加。Magpie `usage.jsonl` 的 `in` 与 `cache_read` 是分开的计数，仍按原测试相加。 | 协议 `src/lib/protocol/generated/v2/TokenUsageBreakdown.ts`；`src/lib/model-quota-guard.test.ts` |
| AUD-3 | `entryMatchesRule` 把同一 provider 下任意 `:free` 模型算进 Astra 规则。只保留“没有 model 字段”或 model/alias 命中。 | 同上测试 |
| AUD-4 | 严格 GB18030 能解码 Big5「測試編碼…」而不抛错，结果是错字。检测不能把“解码成功”当成“编码正确”。同时比较 GB18030 与 Big5 的汉字密度；统计检测器只有在置信度足够且不比其他候选更稀疏时才覆盖。剪贴板的异步路径在非 UTF 结果上先加载检测器。 | `src/lib/text-encoding.test.ts`。对照样本：同一字节 GB18030 解码为「代刚絪絏…」，Big5 解码为原文。 |
| AUD-5 | 每次 Fast 请求都 `console.log` 模型名。这不是功能，生产路径去掉。 | `server/gateway.mjs` 的 `applyLogicalFastTier` |

## 讨论后不改代码

这些点没有一个能单靠现有协议或测试判定为缺陷。按本次任务，只记录，不顺手改。

| ID | 问题 | 为什么先不改 |
| --- | --- | --- |
| REV-1 | 目录里没有的模型，逻辑档位 `fast` 会落到 `priority`。 | `server/fast-mode-map.test.mjs` 把这个回退写成了规格。它可能把未知模型升到付费档，但改掉就是改规格。 |
| REV-2 | Anthropic fast 模式的 `anthropic-beta` header 被编进索引，请求却只改 `serviceTier`。 | 当前引擎出口是 JSON-RPC 的 `serviceTier`，没有 header 字段。要不要另开传输契约，需要协议所有者确认。 |
| REV-3 | 同一条已拒绝命令的重复拦截不看 `cwd`。 | 安全上更严，也可能误伤不同目录的同名命令。没有失败用例。 |
| REV-4 | 启动时若 `auto_vacuum` 不是 incremental，会 `VACUUM` 整库。 | 失败被吞掉，功能正确；风险是大库启动停顿。需要在真实库上量，而不是猜。 |
| REV-5 | `useCodex()` 仍订阅全部 context slice。 | 拆分只对直接使用 slice hook 的调用方有效。现有调用没有行为错误。 |
| REV-6 | 虚拟列表 `scrollToItemKey` 在节点尚未完成测量时就返回 `true`。 | 没能在 jsdom 里证明焦点丢失。 |
| REV-7 | 迟到的 `item/started` 会把已结束回合重新标成 `turnActive`。 | 现有 reducer 测试把进行中的 `item/started` 视为应激活。迟到事件是否可能，要对照真实 app-server 轨迹。 |

## 验证

命令在 2026-12-13 20:52–20:53（Asia/Shanghai）执行，Node `v26.5.0`。

- `npm run typecheck`：通过。
- `npx vitest run src/lib/text-encoding.test.ts src/lib/model-quota-guard.test.ts server/fast-mode-map.test.mjs`：3 个文件、22 个测试通过。其中包含 AUD-1 到 AUD-4 的新测试。
- 随后只重跑前两个文件：18 个测试通过。
- `npm test`：71 个文件里 70 个通过；369 个测试里 361 个通过，8 个失败，全部在未修改的 `src/hooks/useVoiceInput.test.tsx`。失败点是 `localStorage.removeItem`，Node 打印 `localStorage is not available because --localstorage-file was not provided`。这不是本次差异引入的。项目 CI 固定 Node 24。本机 Node 26 的这项失败不在本次修复内。

## 未纳入本次修复的工作区

`origin/main` 上还有一大组未提交的控制面、Fast 档和额度功能。上面四个代码修复位于这组改动内部。本记录不把这组功能整体签收为可上生产。
