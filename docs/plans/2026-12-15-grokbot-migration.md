# Grokbot → codex-web Bot 迁移 Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: 按 superpowers:executing-plans 逐任务执行；每个任务走 test-driven-development（先看到测试失败再写实现）；宣称完成前走 verification-before-completion；合并前走 requesting-code-review。

**Goal:** 把 Grokbot 的 7 个 bot（人设、技能、自动化）迁成 codex-gateway 中由文件定义的轻量 bot：可以按需开会话，也可以按 cron 无头运行；运行结果先经机器验收，再通知。

**Architecture:** bot 定义放在仓库外的 `~/.local/share/codex-web/bots/`，由新模块 `bot-registry` 加载、校验，并幂等同步成现有的 `triggers` 记录。人设走协议原生字段 `developerInstructions`。`TriggerEngine` 只增加一个可选钩子 `prepareFire`，负责运行前检查和参数注入。`gateway` 在 `turn/completed` 时调用 `bot-checks` 做产出验收，再通过 ChannelHub 通知。

**Tech Stack:** Node 22 ESM（.mjs + .d.mts）、node:sqlite、vitest、React 19。不新增任何 npm 依赖。

**基线:** worktree `../codex-web-grokbot`（分支 feat/grokbot-bots @ a139ab4），`npm run check` 退出码 0，86 个测试文件 / 505 个用例全部通过。

---

## 0. 第一性原理：bot 要可靠工作，必须同时成立的 4 件事

| # | 必须成立 | 现状缺口 | 最小补足 |
|---|---|---|---|
| 1 | 人设和技能被加载 | trigger 只发一段 prompt | developerInstructions + 技能装进 ~/.codex/skills + 依赖预检 |
| 2 | 在对的目录、对的权限下运行 | 只有 read-only / workspace-write 两档 | 每个 bot 单独配置 cwd、沙箱、可写目录 |
| 3 | 在对的时间运行 | cron 不认交易日；Mac 睡眠唤醒后无条件补跑 | 交易日守卫 + 迟到守卫，数据不全一律跳过（fail-closed） |
| 4 | 结果对了才算完成 | 跑完就通知，不看产出 | 产出验收 + 带结论的通知 |

**不做：** 其余 10 个 bot、Grokbot 对话历史、语音/头像/群聊、Cloud Agents、新 UI 框架、新 npm 依赖。

## 1. 已确认事实（均有命令输出为证）

- `ThreadStartParams`、`ThreadResumeParams`、`ThreadForkParams` 都有 `developerInstructions`。
- `TurnStartParams` 有 `effort`（ReasoningEffort = string）、`sandboxPolicy`（workspaceWrite.writableRoots）、`cwd`、`model`。
- `TriggerEngine.tick()`：只要 nextRunAt <= now 就补跑，没有迟到判断。
- `PolicyEngine` 只能按 method、cwdPrefix、commandRegex 匹配，拦不住对某个路径的写入，所以目录级写保护改用沙箱的 writableRoots。
- `notifyRunCompleted` 的通知只带 intentSummary 和 status。
- gateway.db 里只有 1 个 macOS 渠道；已有 1 个 trigger「每日仓库健康巡检」（已禁用）。
- 本机 MCP：chrome-devtools、playwright、computer-use、mx-ds-mcp、tavily、github、context7 等；Chrome 和 pandoc 已安装。
- 本机缺：TradingAgents-CN、travel 模板、xiaohongshu-skills、open-life-guides，都在等导出。
- 仓库有公开远程 github.com/ximg007/codex-web，因此人设和 CRM 内容一律不进仓库。

## 2. 探针结论（2026-12-16，真实 app-server 0.177.4，独立 stdio 进程，探针线程均已归档）

证据：`~/.local/share/codex-web/probes/run-*/results.json`、`run2-*`、`run3-*`。

**S1 人设注入**
- `developerInstructions` 在协议层生效：rollout 里是一条 role=developer 的消息，冷启动 resume 后随历史保留。
- 是否遵守取决于模型：`gpt-6-luna` 遵守；默认的 `aws-quick/smart` 忽略 developer 消息（同进程、冷启动都不通过）；同一条规则写在首轮用户消息里，`aws-quick/smart` 遵守。
- 决策：双通道。thread/start 始终带 developerInstructions，同时在线程第一轮 turn/start 的输入前加「会话规则」块（persona.md 全文）。bot.json 的 `personaDelivery` 默认 `developer+firstTurn`；只有所选模型已实测遵守 developer 消息时，才允许设为 `developer`。
- 已验证（T12，2026-12-16，app-server 0.178.0，模型 gemini-web/gemini-4-hydrogen）：网关重启后对 travel-expert 已有线程 thread/resume + turn/start，在不执行任何命令的前提下准确复述人设中的三条硬性约束和默认保存目录；回报 cwd 为 bot cwd，沙箱校验通过，无审批、无错误。双通道方案定稿。

**S2 写入范围**
- 同进程内：thread/start 的 `config.sandbox_workspace_write.writable_roots` 和 turn/start 的 `sandboxPolicy` 都能放行 allowed、拒绝 denied（磁盘已确认）。
- 冷启动后只带 threadId resume：workspaceWrite 线程一律退回全局默认 `sandbox_mode = "danger-full-access"`（4 种组合，均以服务端返回值确认）；readOnly 线程保持 readOnly。turn 级的 sandboxPolicy 不会跨冷启动保留。
- resume 时带上 sandbox 和 config：恢复为 workspaceWrite，writableRoots 正确；磁盘确认 allowed 可写、denied 被拒。
- 决策：gateway 记录 threadId → botId，拦截 bot 线程的每一次 thread/resume（前端和 TriggerEngine 两条路径都拦），补传 sandbox、config、approvalPolicy、developerInstructions；每次 turn/start 也补传 sandboxPolicy 作为双保险。一律以服务端返回的 sandbox 为准：和 bot 定义不一致就拒绝本次 resume 并告警（fail-closed）。
- 附带发现的现有缺陷：TriggerEngine 的 reuse_thread 分支 resume 时只传 threadId，网关重启后 workspace-write 触发器会以 danger-full-access 加 approval never 运行。并入 T5 修复，附回归测试。全局 config.toml 不改。

**S3 推理档位与 MCP 状态**
- 各模型支持的档位不同：gpt-6-luna 最高 max，GLM、Gemini、aws-quick 系列有 ultra。bot.json 里写 `effort: "highest"`，按 low < medium < high < xhigh < max < ultra 取当前模型 supportedReasoningEfforts 中最高的一档；拿不到列表就不传，用模型默认值。实际使用的档位记入事件。max 和 ultra 的高低没有官方说明，按名称排序，作为已知假设写进 docs/bots.md。
- MCP：mcpServerStatus/list 的 runtimeStatus 全为 null，authStatus 也不代表连接状态。依赖检查的条件改为：服务器在列表中、tools 数量大于 0、没有 toolsError。本机工具数：mx-ds-mcp 12、chrome-devtools 37、playwright 25、computer-use 10、github 46、tavily 5。

**S4 T12 真跑中的新发现**
- 代码缺陷（已修，commit 9fa0214，TDD）：daemon 回报的 `sandbox.writableRoots` 不含 cwd，严格集合比对误报 `writable_roots_mismatch`。改为 `sandboxMismatch(expected, reported, {cwd, reportedCwd})`：仅当回报 cwd 等于 bot cwd 时把 cwd 视为隐含可写根；cwd 不同判 `cwd_mismatch`；未回报 cwd 时仍严格比对。thread/resume、fork、turn/start 及 TriggerEngine 复用线程 resume 时均固定传 bot cwd。
- 环境根因（仓库外，已修）：`~/.local/share/codex/config.toml` 中 `[features] runtime_agent_instances = true`（开发中特性）使所有新启动的 codex 进程报 `runtime registration rejected (403 RuntimeActorInvalid)`，回合全部失败。已改为 false，原文件已备份。这是 T14 重启生产网关的前提。
- 并发偶发：6 个 bot 并发时 life-guide 一次因模型插件读模型列表 ENOTFOUND 失败（网络与代理实测正常），单独重跑通过；engineering-lead 并发时 7 分钟未完成，单独重跑 28 秒完成。不属于 bot 配置问题。
- 网关重启后上游模式可能从 managed-daemon 变为 spawned-fallback（版本不变），T14 部署后需确认回合能完成。

## 3. 文件结构

**仓库内（只放代码和虚构示例）：**
```
server/bot-registry.mjs (+.d.mts)        # 加载、校验、同步
server/bot-checks.mjs   (+.d.mts)        # 运行前守卫、产出验收
server/data/cn-a-market-closures.json    # A 股休市表（注明官方来源和录入日期）
server/fixtures/bots/demo-bot/           # 虚构示例：bot.json、persona.original.md、persona.md、adaptations.json
src/lib/bot-checks.test.ts
src/lib/bot-registry.test.ts
src/lib/gateway-bots.test.ts             # 仿照 gateway-p7.test.ts 的 Mock 引擎写端到端测试
src/components/BotsPanel.tsx (+test)     # AutomationPage 新增「Bots」标签页
src/lib/gateway-api.ts                   # 新增 4 个函数
docs/bots.md                             # 定义格式说明
```

**仓库外：**
```
~/.local/share/codex-web/bots/<slug>/    # bot.json、persona.original.md、persona.md、adaptations.json、automations/*.md、assets/
~/.codex/skills/grokbot-*/               # 迁移过来的技能
环境变量 CODEX_WEB_BOTS_DIR 可覆盖目录（测试用）
```

## 4. bot.json v1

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

**逐字迁移的机器证明：** persona.original.md 的 sha256 必须等于 source.personaSha256，也就是和 ~/grokbot-transfer/personas/ 里的原文一致；persona.md 必须严格等于把 adaptations.json（[{from, to, reason}]）依次应用到原文后的结果。任何没登记的改动，测试都会失败。技能文本按同样的机制迁移。

## 5. 行为规格

### 5.1 同步
- 时机：网关启动时，以及调用 `POST /api/gateway/bots/reload` 时。
- triggerId 固定为 `bot:<id>:<key>`。已存在就更新，保留 enabled 和 lastRunAt；不存在就新建，enabled 取 bot.json 的值，默认 false。
- bot.json 里删掉的自动化，对应 trigger 改为禁用，不删除。
- 连续同步两次，结果必须一致；同步不碰非 bot 的 trigger。
- 校验失败的 bot 不同步，只在列表里显示错误，不影响其他 bot，也不影响网关启动。

### 5.2 运行（cron 或手动）
对 spec.botId 存在的 trigger 调用 `prepareFire`，按以下顺序检查：
1. **依赖：** cwd、requires.paths、requires.skills 都存在，requires.mcp 已配置（查法取决于 S3 结论）。否则跳过，原因 `dependency_missing`。
2. **交易日：** tradingDay=cn-a 时，周末或休市表命中，跳过，原因 `market_closed`；当年不在休市表里，也跳过，原因 `calendar_missing`（fail-closed）。
3. **迟到：** event.scheduledFor 存在，且 now − scheduledFor > maxLatenessMs，跳过，原因 `missed_window`。

跳过时：不建线程，记录事件 `gateway/botSkipped {botId, automationKey, reason}`。`market_closed` 是正常情况，只记事件不通知；其余三种原因发 macOS 通知。

通过时：thread/start 带上 developerInstructions（persona.md）、cwd、sandbox、approvalPolicy 和 config.sandbox_workspace_write.writable_roots；首轮 turn/start 带上 effort（按 S3 解析）和 sandboxPolicy，输入为「会话规则」块加 automation 的 prompt，沿用现有模板变量。

### 5.3 验收（turn/completed，且该 run 属于 bot）
- `file`：在 dir 下找符合 glob、且 mtime >= 运行开始时间的最新文件。文件必须存在，并包含 mustContain 里的全部字符串。
- `message`：本次运行的最后一条 agent 消息必须包含 mustContain 里的全部字符串。
- 记录事件 `gateway/botVerified {pass, reasons, file}`。
- 通知标题为「通过/未通过 · bot 名 · 自动化名」，正文是文件路径或失败原因。运行完成但验收没过时，写明「运行完成但验收未通过」。
- runs 表结构不改。

### 5.4 按需会话和预演
- `GET /api/gateway/bots`：返回 bot 列表、校验错误、依赖状态、下次运行时间。
- `POST /api/gateway/bots/:id/threads`：用人设、cwd、沙箱调 thread/start，返回 `{threadId}`，前端跳转到 `/chat?thread=<id>`。
- `POST /api/gateway/bots/:id/run {automationKey, dryRun}`：dryRun=true 时只返回守卫结论，以及将要发出的请求参数（人设只给 sha 和前 200 字），不调用引擎。

### 5.5 登录与凭据
- 人设里「云电脑已登录 X」统一改为：使用用户 Mac 上已登录的 Chrome（通过 chrome-devtools）；遇到登录、验证码、支付页立即停下，请用户手动完成后再继续。
- bot.json、事件、通知里不出现任何凭据。registry 校验时，凡是含疑似凭据的内容一律拒绝（正则复用 verify-export.py 的）。

## 6. 7 个 bot 的配置（2026-12-16 定稿，以仓库外 bots/*/bot.json 为准）

所有 bot：personaDelivery `developer+firstTurn`，effort `highest`，approvalPolicy `on-request`。

| bot | cwd | 沙箱 / 可写目录 | 自动化 | 验收 | 依赖与缺口 | T12 结果 |
|---|---|---|---|---|---|---|
| stock-picker | ~/Projects/ashare-screener | workspace-write：项目 + ~/Documents/Research-Archive；预算 30 分钟 / 60 万 token / 20 轮 | 康波价值股收盘买点提醒：`40 15 * * 1-5` Asia/Shanghai，cn-a 交易日，迟到 ≤ 2 小时，NO_SIGNAL 静默；默认 enabled:false，由用户在 UI 启用 | 消息含「研究辅助，不构成投资建议」 | ashare-research、tradingagents 技能；TradingAgents-CN 依赖 MongoDB/Redis 未跑通，人设要求如实说明 | 真跑 completed，448 秒，botVerified pass；盘中自动取最近完整交易日为 as_of；约 51.4 万 token，接近上限（见 §9） |
| travel-expert | ~/Desktop/旅行攻略 | workspace-write：仅 cwd | 无 | 按需：HTML 和 PDF 都存在，价格带查询时间 | 攻略、小红书技能；小红书需 `uv sync` 并由用户本人在 Chrome 登录 | 人设与技能名正确，未写文件；冷启动续接后人设仍生效 |
| aws-credits | bots/aws-credits/work | read-only；控制台每步操作需审批 | 无 | 人工：以活动页状态为准 | chrome-devtools MCP；不创建 Bedrock 长期密钥 | 读取 STATUS.md 并三行总结，正确 |
| xianyu-pricing | bots/xianyu-pricing/work | read-only | 无 | 人工：每个价格带抓取日期并标注要价≠成交价 | 访问公开页；bot 不登录 | 规则复述完整，未访问网页 |
| crm-pm | ~/Documents/Obsidian Vault/20-工作台 | workspace-write：10-知识库、20-工作台、_运营；50-原始资料、90-归档不可写（S2 证实可按目录限制） | 无 | 写回时 _运营/操作日志.md 顶部有新记录；docx 能用 pandoc 读回 | crm-prd、crm-prototype 技能；pandoc 已安装 | 按知识来源规则定位到角色码表笔记并列出角色，未写文件 |
| life-guide | bots/life-guide/books | read-only | 无 | 人工：每条建议有书名和文件路径 | 六本书按 SOURCES.json 固定 commit（约 330MB） | 并发时偶发失败（见 S4），重跑通过，出处含书名和文件路径 |
| engineering-lead | ~/Projects | read-only | 无 | 人工：只读汇报 | github MCP（本地无 Cloud Agents） | 并发时超时，重跑 28 秒通过，列出目录并给出关注理由 |

## 7. 任务（TDD，每一步 2–5 分钟）

**不依赖导出：**
- **T1 休市表与运行前守卫**（bot-checks: isMarketClosed、checkGuards）
  1. 先写失败的测试：周末、休市日、正常交易日、缺年份、迟到、依赖缺失，各自断言期望结论。
  2. 运行 `npx vitest run src/lib/bot-checks.test.ts`，确认测试失败。
  3. 写最小实现；按上交所官方休市通知录入 2026 年休市日，JSON 里写明来源 URL 和录入日期，不凭记忆填。
  4. 测试通过后 commit。
- **T2 产出验收 checkDeliverable**：步骤同上。覆盖没有文件、文件过旧、缺必含字段、目录不存在、正常通过。
- **T3 registry 加载与校验**：合法的 demo、缺字段、slug 非法、persona 与 adaptations 不符、sha 不符、疑似凭据、坏 cron，各自报出对应错误。
- **T4 registry 同步**：同步两次结果一致、保留 enabled 和 lastRunAt、删除的自动化改为禁用、不碰非 bot trigger。
- **T5 TriggerEngine 的 prepareFire 钩子**：不传钩子时，请求序列和现在逐字一致（回归测试）；跳过时不发 thread/start；注入的字段确实出现在 thread/start 和 turn/start 里；修复 reuse_thread 只用 threadId 去 resume 的缺陷，回归测试断言 resume 参数里有 sandbox 和 approvalPolicy。
- **T6 gateway 接线**：启动时同步、turn/completed 时验收并通知、4 个 API；用 Mock 引擎跑端到端。
- **T7 bot 线程守护**：threadId → botId 映射（复用现有表，不改结构）。拦截 /ws 上 bot 线程的 thread/resume 和 turn/start 并补参；首轮加人设前缀；resume 返回的 sandbox 不符就拒绝并告警。测试用 Mock 引擎断言补参内容和拒绝路径。
- **T8 前端**：gateway-api 新增函数 + BotsPanel（列表、依赖状态、下次运行时间、新会话 / 预演 / 立即运行三个按钮）+ 测试。
- **T9 文档和全量验证**：写 docs/bots.md；跑 `npm run check`、`npm run verify:contract`、`npm run build`、`npm run test:e2e:smoke`。
  - 结果（2026-12-16）：check、verify:contract、build 退出码均为 0（94 个文件、656 个用例）。smoke 在 worktree 临时网关（端口 5191、独立数据库、空 bots 目录）上运行：首次用默认 15 秒超时，移动端 /chat 找不到 textarea，结果 11/12；改用 30 秒超时后，移动端重跑两次均通过，完整跑一遍 12/12；生产 5180 上的移动端基线 6/6。本分支未改动聊天相关文件，判定为超时偶发，不是本次改动引起的回归。

**依赖导出 PASS：**
- **T10 审阅导出内容**：每个技能、每个自动化里的 Grokbot 专有项都写进 adaptations.json（原文、新文、原因）。
- **T11 落地**：在仓库外写好 7 个 bot 目录，把技能装到 ~/.codex/skills/grokbot-*，为 life-guide 克隆六本书。
- **T12 逐个 bot 验证**：先预演，再真跑一次，按 §6 的验收标准核对。
  - 结果（2026-12-16）：7 个 bot 均通过（见 §6 末列）；6 个对话 bot 只读测试期间各工作目录无文件改动；冷启动续接验证通过（见 §2 S1）。发现并修复 cwd 校验缺陷（9fa0214）和 config.toml 环境根因（见 §2 S4）。
- **T13 代码审查**：走 requesting-code-review，修完所有 Critical 和 Important 问题。
  - 结果（2026-12-16，T13 结果）：独立只读审查，范围 `main...HEAD`（合并基点 a139ab4；`e100b04..HEAD` 会把 main 新增提交反显为删除，已更正）。Critical 0。
    - I-1（bot POST 可被跨站触发）：核实后驳回。server.mjs 在进入 gateway 前，对 /api/gateway/* 与 /mcp 的所有非 GET/HEAD/OPTIONS 请求执行 isAllowedLoopbackOrigin（跨站 Origin 与 `null` 均 403，无 Origin 放行给本机脚本），WS upgrade 同时校验 Host 与 Origin；server-security.test.ts 已覆盖。审查员只看了 gateway.mjs。
    - I-2（康波 token 占预算 86%）：仓库外 stock-picker/bot.json 与 .migration/spec.json 的 maxTotalTokens 改为 1000000，7 个 bot 重新校验 PASS；观察 3–5 个交易日再决定是否精简。
    - 已修（均先写失败测试）：M-1 封锁线程的排队消息保持排队并记 queueHeld，resume 校验通过后自动发送；M-2 首轮人设在任何 await 前同步占用，转发失败交还；M-3 model/list 按引擎实例缓存 5 分钟，失败不缓存；M-4 仅在 thread/delete 成功后删除线程映射，archive 保留；M-5 drain 的 checkpoint 用 bot cwd；M-6 turn/steer、thread/goal/set 和排队 steer 在封锁线程上被拒；M-8 cwd 与 writableRoots 展开 ~ 后必须是绝对路径；M-9 HTTP/WS/MCP 均不能删除 bot trigger。提交 c9fd6bf、79c8ec0 及其后一次。
    - 遗留：M-7（回报缺 cwd 时不校验、路径不做 realpath；只会误拒，不可绕过）；用 T12 真实 daemon 回报做 sandboxMismatch 契约测试样例。
    - 验证：`npm run check` 96 个文件 725 个用例全过，类型检查 0 错误。全量运行中两次出现 UI 用例 5 秒超时（负载 10+），单独重跑与后续全量均通过，判定为负载偶发。
- **T14 合并与部署**：合并到 main，执行 `npm run build && launchctl kickstart -k gui/$(id -u)/com.adisonlau.codex-web`，检查 /healthz 和 Bots 页面。康波自动化由你在 UI 上手动启用。
- **T15 收尾**：清理 /tmp/grokbot-extract、/tmp/grokbot-probes、/tmp/grokbot-baseline.log、~/.local/share/codex-web/probes，然后提醒你可以卸载 Grokbot。

## 8. 完成定义（外部可验证）

- `npm run check` 退出码 0；原有 505 个用例全部通过，新增用例也全部通过。
- `npm run verify:contract`、`npm run build`、`npm run test:e2e:smoke` 退出码都是 0。
- 7 个 persona.original.md 的 sha256 和 ~/grokbot-transfer/personas/ 一致；persona.md 相对原文的改动 100% 被 adaptations.json 覆盖（由测试断言）。
- `git grep -f ~/.local/share/codex-web/bots/.sensitive-terms` 结果为空（敏感词表放在仓库外），仓库里不含任何人设原文。
- `market_closed`、`calendar_missing`、`missed_window` 三种跳过都有测试；真实 cron 按导出的原 schedule 在下一个交易日触发，并收到 macOS 通知。
- 每个 bot 都有一次真跑记录，并按 §6 核对过。
- 代码审查没有遗留的 Critical / Important 问题。

## 9. 风险

- developerInstructions 在 resume 后不持久：由 S1 验证，已有补传方案。
- 写入范围无法按目录限制：由 S2 验证，已有降级方案（只读 + 人工审批写入）。
- 次年休市表还没发布：按 fail-closed 跳过并通知你更新。交易所一般在国务院公布次年放假安排后发布休市安排。
- 导出不完整，或 bot 只能写云端：已知缺口登记在案，不阻塞 T1–T9。
- mx-ds-mcp 是否就是人设里说的东财行情：由 S3 通过工具列表确认。
- 康波单次运行约 51.4 万 token，预算 60 万，余量不足 15%：T13 评估调高预算或精简技能读取。
- 2027 年休市安排尚未发布：发布前，康波从 2027-01-01 起会因 calendar_missing 被跳过；发布后按原文录入 server/data/cn-a-market-closures.json。
- 全局 config.toml 的开发中特性开关可能被工具自动改回：若再次出现 403 RuntimeActorInvalid，先查 `runtime_agent_instances`。
