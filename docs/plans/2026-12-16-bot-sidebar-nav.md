# 自动化二级菜单与机器人入口 Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: 按 superpowers:executing-plans 逐任务执行；每个任务走 test-driven-development（先看到测试失败再写实现）；宣称完成前走 verification-before-completion；合并前做一次全分支代码审查。

**Goal:** 左侧「自动化」变成可展开的二级菜单，「机器人」下列出全部 bot；点 bot 进入它的详情页，先看到「新会话」和历史会话，交互参照 Grokbot。

**Architecture:** 子页面改为 URL 路由（`/automation/:section`、`/automation/bots/:botId`）。网关新增三个只读接口：轻量 bot 索引（不做依赖检查）、按 bot 列出会话映射、每个自动化的最近结果（来自 botVerified / botSkipped 事件）。前端新增 `AutomationNav`（侧边栏二级菜单）、`BotDetailPage`，以及 bot 线程标记。bot 定义仍以文件为唯一来源，界面不做编辑。

**Tech Stack:** React 19 + react-router 7、Node 22 ESM、node:sqlite、vitest + Testing Library、playwright-core。不新增 npm 依赖。

**基线:** worktree `../codex-web-bot-nav`（分支 feat/bot-sidebar-nav @ ef8b116），`npx vitest run`：97 个文件 / 734 个用例全部通过。

---

## 0. 对照来源：Grokbot 1.11.3 的实际界面

证据：Grok Bot 主窗口截图（窗口号 11683）的文字识别，以及 app.asar 前端包 zh-CN 文案表（chunk-agents-*.js）对应到组件文件。截图和解包文件放在仓库外的 /private/tmp/grokbot-ui，不进仓库。

| Grokbot | 证据 | 本次处理 |
|---|---|---|
| 侧边栏每个 bot 一行，点击直接进入它的对话 | 截图：Engineering Lead、旅游达人、闲鱼比价… | 「机器人」下逐个列出 bot，点击进详情页 |
| bot 行下有最后一条消息预览 | 截图 | 不做：侧边栏 224px 再嵌两层放不下；预览放到详情页的会话列表 |
| 「新建 Bot」 | 截图、文案 | 不做：定义以文件为准 |
| 置顶区、拖到此处置顶 | sand-pinned-grid、文案「已置顶的 Bot」 | 不做：只有 7 个 bot，按定义顺序固定排列 |
| 未读筛选「没有未读的 Bot / 显示全部 Bot」 | 文案 | 做简化版：bot 有未读会话时显示未读点，不做筛选 |
| 管理页：Bot 描述、例行任务（运行中/已暂停）、任务、更新、文件 | chunk-bot-manage-screen | 详情页：会话、自动化、定义三个区 |
| 例行任务：指令、何时运行、暂停/恢复、测试、编辑、删除 | chunk-automation-detail-panel | 预演、立即运行、启用开关；不做编辑和删除（定义只读，删除已被 M-9 禁止） |
| 「最近运行 / 上次运行失败 / 还没有运行记录」 | 文案 | 每个自动化显示最近结果：通过、未通过、待复核、跳过、还没有运行记录 |

## 1. 验收标准（外部标准）

1. `npm run check`、`npm run verify:contract`、`npm run build` 退出码都是 0；`npm run test:e2e:smoke` 全部通过。
2. 数据对账：侧边栏 bot 数 = `~/.local/share/codex-web/bots` 下的目录数（7）；每个 bot 的会话数 = gateway_settings 中 `bots.thread.*` 里该 bot 的条数。
3. 性能：`GET /api/gateway/bots/index` 在生产上实测 ≤ 300 ms（curl -w %{time_total}，连测 5 次取最大值）。
4. 无障碍：展开按钮有 `aria-expanded` 和 `aria-controls`，当前页有 `aria-current="page"`；只用键盘可以展开菜单、进入 bot、开新会话。
5. 安全不退化：现有 bot 守护测试全部通过；新接口全部只读，并且走 server.mjs 的 Origin 校验。
6. 对照 §0 逐项核对，没做的写明原因。

## 2. 文件结构

```
server/store.mjs                      # + listSettingsByPrefix
server/bot-runtime.mjs                # + listBotIndex / listBotThreads / latestResults
server/gateway.mjs                    # + GET /api/gateway/bots/index、/bots/threads、/bots/:id/threads
src/lib/gateway-api.ts                # + fetchBotIndex / fetchBotThreads / fetchAllBotThreads 与类型
src/lib/bot-nav.ts (+test)            # 纯函数：路由常量、bot 状态点、会话排序
src/hooks/useBotIndex.ts              # 侧边栏与线程标记共用的 bot 索引和线程映射（带缓存与刷新）
src/components/AutomationNav.tsx (+test)   # 侧边栏二级菜单
src/pages/BotDetailPage.tsx (+test)   # /automation/bots/:botId
src/pages/AutomationPage.tsx          # 标签状态改为 URL
src/App.tsx                           # 路由与菜单接入
src/components/BotsPanel.tsx          # bot 名字链接到详情页；最近结果
src/components/SidebarSessions.tsx、src/pages/ChatPage.tsx   # bot 线程标记
scripts/e2e-smoke-lib.mjs             # 冒烟路由更新
docs/bots.md                          # 接口文档
```

## 3. 行为规格

### 3.1 接口（全部 GET、只读）
- `GET /api/gateway/bots/index` → `{rootExists, bots:[{id, name, sandbox, errorCount:0, automations:[{key, name, triggerId, enabled, nextRunAt, lastResult}]}], errors:[{id}], threadCounts:{[botId]: n}}`。不调用 mcpServerStatus/list。
- `GET /api/gateway/bots/threads` → `{threads:[{threadId, botId, createdAt, blocked}]}`，用于聊天页标记。
- `GET /api/gateway/bots/:id/threads` → 同上，只含该 bot；bot 不存在返回 404 `bot_not_found`。按 createdAt 倒序。
- `lastResult`：该 trigger 最近一条 botVerified 或 botSkipped 事件 → `{status: "pass"|"fail"|"review"|"skipped", reason, at, runId, threadId, quiet}`；没有事件为 null。`GET /api/gateway/bots` 同样带上 lastResult。
- 映射值缺 botId 或不是对象的条目忽略。

### 3.2 路由
（2026-12-16 用户确认：自动化下只有「全部配置」「机器人」两个子菜单。）
- `/automation` → 重定向到 `/automation/triggers`（replace）。
- 「全部配置」= 原自动化中心去掉 Bots 标签，保留三个标签：触发器与蓝图 `/automation/triggers`、渠道与远程审批 `/automation/channels`、后台任务队列 `/automation/queue`；未知 section 重定向到 triggers。
- 「机器人」总览 `/automation/bots`：BotsPanel，页面标题「机器人」，bot 名字链接到详情页。
- `/automation/bots/:botId` → BotDetailPage；未知 botId 显示「未找到这个机器人」和返回总览的链接。

### 3.3 侧边栏 AutomationNav
```
自动化 ▾
├── 全部配置      /automation/triggers（channels、queue 时同样高亮）
├── 机器人  7     /automation/bots
│   ├── ● 智能bot  /automation/bots/stock-picker
│   └── …（共 7 个）
```
- 「自动化」一级是展开按钮（`aria-expanded`、`aria-controls`），点击只折叠/展开，不跳转。「全部配置」「机器人」是链接；「机器人」右侧有数字和自己的折叠按钮，控制 bot 列表。
- 机器人展开后逐个列出 bot：名字 + 状态点。状态优先级：定义校验失败（红）> 最近结果未通过（红）> 有未读会话（强调色）> 有启用的定时运行（绿）> 无。点击去 `/automation/bots/:id`。校验失败的 bot 也列出（来自 errors），点进去显示错误。
- 当前地址在 /automation/* 下时自动展开对应层级；用户手动收起的状态存 localStorage（`codex-nav-automation`、`codex-nav-bots`）。
- 收起的侧边栏：「自动化」图标是按钮，点击打开浮层菜单（同样的子项和 bot），Escape 或点外部关闭，焦点回到按钮。
- 移动端抽屉与展开态一致。
- 索引加载失败：机器人子项照常显示，bot 列表位置显示「加载失败 · 重试」。

### 3.4 BotDetailPage
- 顶部：bot 名、id、沙箱；主按钮「新会话」→ POST /bots/:id/threads 成功后跳转返回的 path。
- 会话：来自 /bots/:id/threads，逐个用 thread/read（includeTurns:false）补名称和预览，按 updatedAt 倒序；读取失败的显示「会话已不可用」。被封锁的线程标「已封锁」。未读的加未读点。空列表显示「还没有会话」。
- 自动化：复用 BotsPanel 的行（预演、立即运行、启用开关），加最近结果。
- 定义：cwd、沙箱、可写目录、推理、依赖状态（单独调 GET /api/gateway/bots 取依赖，慢也不阻塞上面两区）。

### 3.5 bot 线程标记
- `useBotThreads` 拿 /bots/threads 的映射。SidebarSessions 的会话行、ChatPage 标题旁显示 bot 名小标签。新会话创建后刷新映射。

## 4. 任务（TDD）
- **T1 store.listSettingsByPrefix**：前缀匹配、LIKE 通配符转义（`_`、`%`）、坏 JSON 跳过。
- **T2 BotRuntime.listBotThreads / latestResults / listBotIndex**：映射按 bot 过滤与排序；最近结果取最新事件、skip 与 verified 混排；索引不调用 mcpServerStatus/list。
- **T3 网关路由**：三个接口 + /bots 带 lastResult；404；Mock 引擎断言没有 mcpServerStatus/list 请求。
- **T4 bot-nav 纯函数**：状态点优先级、会话排序、section 解析。
- **T5 AutomationPage 路由化**：URL 决定标签（只剩三个，去掉 Bots）；点击标签改 URL；/automation 重定向；/automation/bots 渲染机器人总览。
- **T6 AutomationNav**：展开/收起、aria 属性、自动展开、localStorage、收起态浮层、加载失败重试。
- **T7 BotDetailPage**：新会话跳转、会话列表排序与不可用、自动化最近结果、未知 bot。
- **T8 线程标记**：SidebarSessions 与 ChatPage。
- **T9 冒烟与文档**：e2e 路由、docs/bots.md。
- **T10 全量验证**：§1 的 1–5 条，记录结果。
- **T11 代码审查**：全分支一次。
- **T12 合并、部署、生产实测**：对账、性能、真点。

## 5. 决策记录
- 侧边栏 bot 按定义顺序固定排列，不按最近活动排序 —— 导航位置稳定比实时排序重要；代价：常用 bot 不会浮到上面。
- 不做置顶、筛选、新建、编辑、头像 —— 7 个 bot 用不上置顶；定义以文件为准，现有漂移守护依赖这一点。
- 会话名称由前端用 thread/read 补 —— 网关映射里没有名称，复用现有客户端调用；代价：会话多时请求多，列表上限 50。
- 「自动化」一级只做折叠、不跳转 —— 用户要求级联折叠，按 WAI-ARIA disclosure 导航模式，父级是按钮、子级是链接；代价：进自动化页要多点一下「全部配置」。
- 自动化中心的 Bots 标签移到「机器人」子菜单 —— 用户确认的两项结构，避免同一功能有两个入口；代价：旧的「Bots」标签位置不再有。

## T10 验证记录（2026-12-16）

| 项 | 结果 |
|---|---|
| `npm run check`（typecheck + lint + vitest） | exit 0，105 个文件 / 786 个用例全过 |
| `npm run verify:contract` | exit 0 |
| `npm run build` | exit 0 |
| e2e 冒烟（worktree 构建，5181，数据库副本，触发器/渠道全关） | 14/14 通过，连跑 2 次 |
| `/api/gateway/bots/index` 连测 5 次 | 最大 1.8 ms（标准 ≤ 300 ms） |
| bot 数 | 索引 7 个 = bots 目录 7 个，无校验错误 |
| 会话数 | travel-expert 2 个 = `gateway_settings` 中 `bots.thread.%` 2 条，其余为 0 |

### 冒烟中发现并修复的问题

- 现象：移动端 `/chat` 找不到 textarea（13/14）。
- 定位：固定节奏对照实验中，main 也要 28–29 秒才出现输入框，属于原有问题。每个页面连接时都会发 `mcpServerStatus/list` 和 `account/rateLimits/read`，这两个请求在共享引擎里各要 10 秒以上，页面关闭后仍在排队，压住随后的 `config/read`、`skills/list`、`thread/start`。本分支新增的机器人总览页在服务端多查一次 MCP，刚好越过 15 秒阈值。
- 修复：
  1. `f836e2b`：`BotRuntime.listBots` 的 MCP 状态并发共用一次查询并缓存 30 秒；运行前守卫照旧实时查询，`reload` 清缓存，失败不缓存。
  2. `c33164d`：网关对浏览器发来的 `mcpServerStatus/list` 和 `account/rateLimits/read` 按（方法, 参数）共用进行中的请求；MCP 状态另缓存 15 秒，任何 `config/*` 写操作前后都会让缓存失效，失败不缓存，rateLimits 不缓存。
- 修复后：固定节奏下移动端 `/chat` 229 ms 出现输入框（main 为 29 s），引擎往返最大 0.6 s。

## T11 全分支审查记录（2026-12-16）

| 项 | 结论 |
|---|---|
| 浏览器共享读取后，配置写入时还在进行中的 MCP 查询会把旧结果写回 BotRuntime 缓存 | **已修**（`5adac39`）：加代计数，`invalidateMcpStatus()` 之后旧查询不再写缓存 |
| 只有 `config/*` 写操作清缓存，漏了插件安装/卸载/对账和 MCP OAuth 登录 | **已修**（`5adac39`） |
| 网关直接改 BotRuntime 的内部字段 | **已修**：改为调用 `invalidateMcpStatus()` |
| `/bots/:id/*` 路径里的 `%` 格式错误 | 外层 catch 已返回 400，补了回归测试 |
| 侧边栏状态点只放在 `title` 里，读屏听不到 | **已修**（`9da0e0f`）：用 `aria-describedby` 关联 `sr-only` 文字，链接名称不变 |
| 移动端抽屉里点子菜单 | 抽屉在路由变化时自动关闭（App.tsx 已有逻辑），无需改动 |
| `blocked` 字段、`listEventsLatest` 按 source 过滤、共享结果没有被修改 | 核实无问题 |
| BotDetailPage 时间单位（thread `updatedAt` 是秒，映射和触发器是毫秒） | 排序和显示都已换算 |
| 已知限制 | 详情页按创建时间取最新 50 个会话再排序；超过 50 个时，旧会话最近更新了也可能不显示 |

## T12 生产实测后的修复（2026-12-16）

- 现象：生产上 travel-expert 的 2 个会话没有名称，标题显示成「【会话规则】以下是本会话的角色设定…」，露出了人设开头。
- 原因：首轮把会话规则作为单独文本放在用户输入前面，引擎拿第一条用户消息生成 preview。
- 修复（`b00322c`）：新增 `src/lib/session-rules.ts`（`SESSION_RULES_HEADER`、`stripSessionRules`），用于 SidebarSessions、SessionsPage、BotDetailPage 和 InspectorDrawer 摘要；只改显示，不改存储。
- 测试：先 RED 再 GREEN；`session-rules.test.ts` 直接拿服务端 `buildSessionRules` 的输出做断言，覆盖 4 种分隔符、只有规则、被截断、普通文本和 null。
- 验证：`check` 106 个文件、795 个用例通过；`verify:contract` 通过；`build` 通过；5181 隔离冒烟 14/14。
