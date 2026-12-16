# Bots：定义格式与运行规则

日期：2026-12-16。本文以代码为准：`server/bot-registry.mjs`、`server/bot-checks.mjs`、`server/bot-sync.mjs`、`server/bot-runtime.mjs`，以及 `server/gateway.mjs` 里的接线部分。

Bot 是从 Grokbot 迁过来的轻量自动化。每个 bot 由一份人设和若干定时自动化组成，可以按需开会话，也可以按 cron 无头运行。网关负责加载定义、运行前守卫、补传沙箱和人设，以及运行后核验交付物。网关本身不实现 Agent。

## 1. 文件放在哪里

| 内容 | 位置 | 覆盖方式 |
|---|---|---|
| bot 定义 | `~/.local/share/codex-web/bots/<slug>/` | 环境变量 `CODEX_WEB_BOTS_DIR` |
| bot 依赖的技能 | `$CODEX_HOME/skills/<name>/SKILL.md`（未设 `CODEX_HOME` 时为 `~/.codex/skills`） | `CODEX_HOME` |
| 休市日历 | 仓库内 `server/data/<market>-market-closures.json` | 无 |

真实的 bot 定义和人设不进仓库。仓库里只有虚构示例 `server/fixtures/bots/demo-bot/`。测试通过 `vitest.config.ts` 把 `CODEX_WEB_BOTS_DIR` 指向一个不存在的目录，所以测试不会读到真实定义。

## 2. bot 目录

```
<slug>/
├── bot.json               # 定义（schema v1）
├── persona.original.md    # Grokbot 导出的人设原文，一字不改
├── persona.md             # 实际使用的人设 = 原文依次应用 adaptations.json 的结果
├── adaptations.json       # [{from, to, reason}]，可为 []
└── automations/*.md       # 各自动化的提示词
```

目录名必须等于 `bot.json` 的 `id`，slug 规则为 `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`。以 `.` 开头的条目和普通文件会被忽略。

## 3. bot.json v1

```json
{
  "schemaVersion": 1,
  "id": "demo-bot",
  "name": "示例 bot",
  "source": { "grokbotId": "00000000-0000-0000-0000-000000000000", "personaSha256": "<persona.original.md 的 sha256>" },
  "cwd": "~/Projects/demo",
  "sandbox": "workspace-write",
  "writableRoots": ["~/Projects/demo/reports"],
  "effort": "highest",
  "personaDelivery": "developer+firstTurn",
  "requires": { "skills": ["grokbot-demo"], "mcp": ["tavily"], "paths": ["~/Projects/demo"] },
  "budget": { "maxWallClockMs": 1800000, "maxTotalTokens": 600000, "maxTurns": 20 },
  "automations": [
    {
      "key": "daily",
      "name": "示例日报",
      "cron": "35 15 * * 1-5",
      "timezone": "Asia/Shanghai",
      "promptFile": "automations/daily.md",
      "enabled": false,
      "guards": { "tradingDay": "cn-a", "maxLatenessMs": 7200000 },
      "deliverable": { "kind": "file", "dir": "~/Projects/demo/reports", "glob": "*.md", "mustContain": ["as_of"] }
    }
  ]
}
```

| 字段 | 规则 |
|---|---|
| `sandbox` | 只允许 `read-only` 或 `workspace-write`，不支持 full access |
| `writableRoots` | 仅 `workspace-write` 可填；路径里的 `~` 会展开 |
| `network` | 沙箱是否允许联网，默认 `false`；只能和 `workspace-write` 一起用（如需拉行情的自动化） |
| `effort` | `highest`（默认）或具体档位 `low` `medium` `high` `xhigh` `max` `ultra` |
| `personaDelivery` | `developer+firstTurn`（默认）或 `developer`，见 §6 |
| `requires` | `paths`、`skills`、`mcp` 三个字符串数组，均可省略 |
| `automations[].key` | 同一 bot 内唯一，规则同 slug |
| `automations[].timezone` | 必须与网关进程时区一致，否则报 `timezone_mismatch` |
| `automations[].promptFile` | 不能越出 bot 目录 |
| `automations[].enabled` | 只在首次建 trigger 时生效，默认 `false`；之后以 UI 开关为准 |
| `guards` | 只允许 `tradingDay`（市场代码）和 `maxLatenessMs`（正整数） |
| `deliverable` | `file {dir, glob?, mustContain?}`、`message {mustContain?, quietWhen?}`、`manual {}` 三选一 |

## 4. 逐字迁移的校验

- `persona.original.md` 的 sha256 必须等于 `source.personaSha256`。
- `persona.md` 必须严格等于把 `adaptations.json` 依次应用到原文后的结果，且每条 `from` 在当时的文本里恰好出现一次。
- 人设和提示词里出现疑似凭据时直接拒绝加载，错误信息里不回显匹配到的内容。

未登记的改动会让 bot 校验失败。失败的 bot 不会运行，但不影响其他 bot，也不影响网关启动。错误会显示在「自动化中心 → Bots」里。

校验错误码：`adaptation_ambiguous` `adaptation_invalid` `adaptation_not_found` `credential_suspect` `duplicate_automation_key` `id_dir_mismatch` `invalid_adaptations` `invalid_automation` `invalid_automation_key` `invalid_automations` `invalid_budget` `invalid_cron` `invalid_deliverable` `invalid_effort` `invalid_enabled` `invalid_field` `invalid_guards` `invalid_json` `invalid_network` `invalid_persona` `invalid_requires` `invalid_sandbox` `invalid_slug` `invalid_timezone` `invalid_writable` `missing_field` `missing_file` `missing_timezone` `network_requires_workspace_write` `persona_adaptation_mismatch` `persona_sha_mismatch` `prompt_missing` `prompt_outside_bot` `timezone_mismatch` `unsupported_schema_version` `writable_roots_require_workspace_write`。

## 5. 同步与运行

### 5.1 同步

网关启动时、以及调用 `POST /api/gateway/bots/reload` 时同步。每个自动化对应一个 trigger，`triggerId = bot:<id>:<key>`。

- 定义没变就不写库。
- 用户设置的 enabled、lastRunAt、nextRunAt 都保留；只有 cron 变了且 trigger 处于启用状态时，才重算下次运行时间。
- 定义里删掉的自动化，trigger 改为禁用，不删除。
- 校验失败的 bot，其 trigger 原样保留，不改也不删。
- 不碰非 bot 的 trigger。

### 5.2 运行前守卫

按以下顺序检查，命中任一项就跳过，不建线程：

1. 依赖：`requires.paths` 存在；`requires.skills` 的 `SKILL.md` 存在；`requires.mcp` 中每个服务器都在 `mcpServerStatus/list` 里，tools 数量大于 0，且没有 toolsError。不满足时原因为 `dependency_missing`。
2. 交易日：`tradingDay` 已设置时，周末或休市表命中，原因为 `market_closed`；当年不在休市表里，原因为 `calendar_missing`（fail-closed）。
3. 迟到：定时触发且 `now − scheduledFor > maxLatenessMs`，原因为 `missed_window`。手动运行没有 scheduledFor，不做这项检查。

跳过时记录 `gateway/botSkipped` 事件。`market_closed` 是正常情况，只记事件不通知；其他原因都会发到所有已启用的通知渠道，标题为「跳过 · bot 名 · 自动化名」。

### 5.3 启动参数

- thread/start：`developerInstructions`（persona.md 全文）、`cwd`、`sandbox`、`approvalPolicy: on-request`，以及 `config.sandbox_workspace_write.writable_roots`；`network: true` 时再加 `network_access: true`，首轮 `sandboxPolicy.networkAccess` 同步为 true。
- turn/start：`effort`，输入为「会话规则」块加自动化的提示词。

### 5.4 交付物核验

bot 的 run 收到 turn/completed 后核验，这时不再发通用的「Autonomous Run Finished」通知。

- `file`：在 dir 下找符合 glob、且 mtime ≥ 运行开始时间 − 2 秒的最新文件，文件里必须包含 mustContain 的全部字符串。
- `message`：本次运行的最后一条 agent 消息必须包含 mustContain 的全部字符串。
- `message` + `quietWhen`：最后一条消息去掉首尾空白后**恰好等于** quietWhen 标记（如 `NO_SIGNAL`）时，判为安静通过，只记事件、不发通知；标记夹带其他文字不算安静，按 mustContain 核验，宁可多报不漏报。非安静时通知正文是回复的前 500 字，用于「只在触发时提醒」的自动化。
- `manual` 或未填：结果为待复核。
- run 状态不是 completed 时，直接判为未通过，原因为 `run_<status>`。

核验结果记为 `gateway/botVerified` 事件，并发通知（安静通过除外），标题为「通过 / 未通过 / 待复核 · bot 名 · 自动化名」。

## 6. 线程守护

网关记录 threadId → botId 的映射，存在 gateway_settings 的 `bots.thread.<threadId>` 里。bot 线程有三条入口：浏览器（/ws 与 /gw）、排队消息（drainQueueForThread）、TriggerEngine。三条都受守护：

**trigger 路径**

- bot trigger 以 bot.json 为唯一来源。触发前把 trigger 记录与定义逐字段比较，不一致就跳过并记 `definition_drift`，点「重新加载定义」即可恢复。预演同样会报告 `definition_drift`。
- `PATCH /api/gateway/triggers/:id` 对 `bot:` trigger 只接受 `enabled`，改其他字段返回 409 `bot_trigger_definition_readonly`。
- thread/start 或 resume 之后、首轮之前，先登记线程映射，再校验服务端回报的 sandbox。不符时不发 turn/start，线程被封锁，记 `gateway/botSandboxMismatch`，并以「跳过」通知告警。所以即使首轮 turn/start 失败，这个线程也已登记为 bot 线程，之后从网页打开仍受守护。
- 首轮 turn/start 同样带上 `sandboxPolicy` 和 `approvalPolicy: on-request`，作为第二道防线。
- 「开新会话」（`POST /api/gateway/bots/:id/threads`）同样校验回报的 sandbox，不符返回 502 `bot_sandbox_mismatch`，线程保持登记并被封锁。

**浏览器与排队路径**

- `thread/resume` 和 `thread/fork`：用 bot 定义覆盖客户端传来的 `sandbox`、`approvalPolicy`、writable_roots 和 `developerInstructions`。客户端 config 里的 `sandbox_mode` 和 `sandbox_workspace_write` 会被剔除，其他 config 保留。fork 出来的线程映射到同一个 bot。
- `turn/start`：强制设置 `sandboxPolicy` 和 `approvalPolicy: on-request`。客户端没传 effort 时，按该线程实际所用模型补上最高档。线程第一轮加「会话规则」前缀，请求成功后才把首轮标记为已发送。
- fail-closed：resume 或 fork 返回的 sandbox 与定义不一致时（类型不同，或 writableRoots 集合不完全相等），本次请求被拒绝，同时记 `gateway/botSandboxMismatch` 事件并发告警。该线程之后的 turn/start 一律拒绝，直到下一次 resume 校验通过。
- 比较内容包括：sandbox 类型、writableRoots 集合，以及网络开关（`network_access_mismatch`，双向严格一致：定义要联网而线程回报未联网，同样判为不符）。
- 客户端 config 中凡以 `sandbox`、`approval_policy`、`approvals_reviewer`、`permissions`、`default_permissions` 开头的键（含点号路径）都会被剔除。
- 排队消息与直接对话走同一套守护：被封锁的线程不会开始新一轮，也不会留下运行记录。
- `review/start` 和 `thread/shellCommand` 的参数无法携带 bot 沙箱，在 bot 线程上一律拒绝（`bot_thread_method_blocked`）。`thread/compact/start` 只在线程未被封锁时放行。
- bot 定义被删除后，已关联的线程退回 read-only。
- 自动化从定义里删掉后又加回来时，trigger 保持禁用，需要在 Bots 页手动启用。

这样做的依据是实测：冷启动后只带 threadId 的 resume 会退回全局默认的 danger-full-access；resume 带上 sandbox 和 config 时，服务端回报的 writableRoots 与请求完全一致。

## 7. HTTP API

| 方法和路径 | 说明 |
|---|---|
| `GET /api/gateway/bots` | bot 列表（不含人设全文，只给字数）、依赖状态、各自动化的 trigger 状态与最近结果 `lastResult`、校验错误、休市日历年份。依赖状态要查 MCP，可能要几秒；结果缓存 30 秒，并发请求共用一次查询，`reload` 会清掉缓存。运行前守卫始终实时查询，不用这份缓存 |
| `GET /api/gateway/bots/index` | 导航用的轻量索引：`{rootExists, bots[{id, name, automations[{key, name, triggerId, enabled, nextRunAt, lastRunAt, lastResult}]}], errors[{id, errors}], threadCounts}`。不调用引擎（不查 MCP），供侧边栏使用 |
| `GET /api/gateway/bots/threads` | 全部 bot 会话映射 `{threads[{threadId, botId, createdAt, blocked}]}`，按 createdAt 倒序；不调用引擎 |
| `GET /api/gateway/bots/:id/threads` | 单个 bot 的会话映射 `{botId, threads}`；bot 不存在时返回 404 `bot_not_found` |
| `POST /api/gateway/bots/reload` | 重新加载定义并同步 trigger |
| `POST /api/gateway/bots/:id/threads` | 开一个按需会话，返回 `{threadId, botId, path}`，状态码 201；bot 不存在时返回 404 |
| `POST /api/gateway/bots/:id/run` | body 为 `{automationKey, dryRun?}`。`dryRun: true` 只返回计划，不启动线程；否则立即触发。缺 key 返回 400，bot 或自动化不存在返回 404 |

启用或暂停定时运行，沿用 `PATCH /api/gateway/triggers/:triggerId {enabled}`。

`lastResult` 取网关自己写入的最新一条 `gateway/botVerified` 或 `gateway/botSkipped` 事件（各读最近 500 条）：`{status: pass|fail|review|skipped, reason, at, runId, threadId, quiet}`，`reason` 是第一条原因；没有记录时为 `null`。

### 7.1 前端入口

左侧菜单「自动化」是一个只负责展开/收起的按钮（不跳转），下面两个子项：

```
自动化 ▾
├── 全部配置   /automation/triggers   （触发器与蓝图 / 渠道与远程审批 / 后台任务队列，三个分区都高亮本项）
├── 机器人 N   /automation/bots       （总览页；右侧数字为 bot 数，另有独立的展开按钮）
│   ├── ● bot 名  /automation/bots/:id
│   └── …
```

- `/automation` 和未知分区会 replace 跳到 `/automation/triggers`。
- 展开状态记在 localStorage：`codex-nav-automation`、`codex-nav-bots`；当前地址在 `/automation/*` 下时自动展开对应层级。
- 状态点优先级：校验失败 > 上次未通过 > 有未读会话 > 有启用的定时运行。校验失败的 bot 也会列出。
- 侧边栏收起时，点图标弹出同样的菜单（Escape 关闭，焦点回到图标）；移动端抽屉里同样可用。
- 导航数据只来自 `/bots/index` 与 `/bots/threads`，全页共享一份请求；新会话、运行、重载后广播 `codex:bots-changed` 触发刷新。
- bot 详情页：「新会话」创建后直接跳进对话；会话列表按创建时间取最新 50 条，按最近更新时间排序，标出已封锁、未读和已不可用；依赖状态（要查 MCP）单独加载，不阻塞会话和自动化区。
- bot 会话在侧边栏会话列表和对话页标题旁显示 bot 名小标签，标题旁的标签可点回 bot 详情页。

#### 会话标题里的会话规则

bot 首轮会把 `buildSessionRules(persona)` 生成的「【会话规则】…<persona>…</persona>」作为单独文本放在用户输入前面，引擎再用第一条用户消息生成 `preview`。为了不在标题里露出人设，前端统一用 `src/lib/session-rules.ts` 的 `stripSessionRules()` 处理后再显示，涉及侧边栏最近会话、全部会话页、bot 详情页会话列表和 Inspector 会话摘要。只改显示，引擎里存的数据不变。规则块被截断（没有 `</persona>`）时返回空串，界面退回默认标题。`SESSION_RULES_HEADER` 由测试和服务端真实输出逐字比对，改服务端文案时测试会失败。

## 8. 休市日历

`server/data/cn-a-market-closures.json`：

```json
{
  "market": "cn-a",
  "timeZone": "Asia/Shanghai",
  "years": {
    "YYYY": { "closures": ["YYYY-MM-DD"], "source": { "title": "…", "url": "…", "recordedAt": "YYYY-MM-DD" } }
  }
}
```

休市日期只能照交易所正式发布的休市安排录入，并写明来源。尚未发布的年份不录；守卫遇到缺失年份按 `calendar_missing` 跳过，不会猜测是否开市。

`GET /api/gateway/bots` 的 `warnings` 会在两种情况下提示，Bots 页顶部同步显示：缺少当年数据；或已进入 12 月但还没有次年数据。

## 9. 已知假设

- 推理档位按 `none < minimal < low < medium < high < xhigh < max < ultra` 排序。`max` 和 `ultra` 的高低没有官方说明，这里按名称排序。
- 部分模型会忽略 developer 消息，所以默认采用 `developer+firstTurn` 双通道。只有所用模型已实测遵守 developer 消息时，才可改为 `developer`。
- 人设首轮前缀在冷启动 resume 之后是否仍被遵守，要在真实运行中验证。
