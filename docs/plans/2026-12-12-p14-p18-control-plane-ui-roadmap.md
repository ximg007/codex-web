# Codex Web P14–P18 模块化拆解、性能关键路径与分阶段实施方案

- **日期**：2026-12-12
- **代码基线**：`codex-web` commit `777d9a6`（P0–P13 全量完成、GitHub Actions CI 全绿、本机 `:5180` 运行 `codex-cli 0.177.3` 托管守护进程）
- **设计原则**：马斯克第一性原理（质疑 → 删除 → 简化 → 加速 → 自动化）+ 更深而非更大（Deeper, Not Bigger）+ Superpowers TDD 与完成前实证门禁

---

## 一、基线一手审计发现（性能瓶颈与静默缺陷）

1. **静默数据断链（P0 缺陷）**
   - 实查本机 `gateway.db`：65 条 `episodes` 的 `cwd` 100% 为 `NULL`，`turn_checkpoints` 为 `0` 行。
   - 根因：`server/gateway.mjs` 的 `threadCwds` 仅存于进程内存 `Map`，未在 SQLite 持久化，未从 `thread/list`、`thread/read`、`thread/resume`、`thread/started` 水合，且未作为 `fallbackCwd` 传给 `EpisodeExtractor.extractForRun()`。
2. **控制面“后端暗物质”（0% 前端覆盖）**
   - 后端已完备实现 `triggers`、`policy_rules`、`budget_guard`、`channels`、`queued_submissions`、`events`、`capabilities`，但前端仅有 4 个路由，导致线上 `triggers=0`、`policy_rules=0`、`channels=0`。
3. **性能关键路径瓶颈**
   - **每轮前快照开销**：`CheckpointService.resolveGitRepo(cwd)` 对非 Git 目录每轮都会拉起 `git rev-parse` 子进程，应增加短 TTL 负缓存（30s）使非 Git 目录走 `0ms` 快路径。
   - **WAL 事件尾读开销**：原有 `listEventsAfter({ afterSeq: 0 })` 从头部顺序扫描 10,000+ 行事件；观测界面需要按 `seq DESC` 索引直接倒序取最新 N 条（`listEventsLatest`）。
   - **网关与前端包体解耦**：`server/gateway.mjs` 已超 1,280 行，新控制面能力必须拆入独立领域模块（`server/ops-service.mjs`）；前端通过统一类型客户端 `src/lib/gateway-api.ts` + `React.lazy` 路由分包 + Tab 懒加载请求，保证 `/chat` 首屏零额外开销。

---

## 二、核心业务逻辑模块化拆解

| 层级 | 模块路径 | 职责边界 | 性能/安全约束 |
|---|---|---|---|
| 持久化层 | `server/store.mjs` (Migration v5) | 新增 `thread_context`（持久化 `thread_id -> cwd`）与 `gateway_settings`（持久化默认预算）；新增 `listEventsLatest`（`ORDER BY seq DESC`）与 `listRuns` 多维过滤 | WAL 模式、索引尾读、上限强夹紧 |
| 快照引擎 | `server/checkpoint-service.mjs` | 增加 30s 非 Git 目录负缓存（`nonGitCache`），避免非仓库工作区每轮反复 spawn `git` | 零污染隔离 `GIT_INDEX_FILE`、`--no-renames` |
| 运维守卫领域 | `server/ops-service.mjs` | 解耦策略干跑（`dryRunPolicy`）、默认 `BudgetGuard` 读写校验、运行历史查询与诊断聚合 | 严格参数校验，绝不因干跑污染 WAL 或规则表 |
| 网关编排层 | `server/gateway.mjs` | 启动水合 `threadCwds`、捕获全链路 `cwd`、交互轮次自动挂载持久化默认预算、路由分发 `/api/gateway/{policy/dry-run,budget,runs,channels/:id/test,events?latest=1}` | 延续 `server-security.mjs` Loopback Origin/Host/Content-Type 门禁 |
| 前端网关客户端 | `src/lib/gateway-api.ts` | 统一封装所有 `/api/gateway/*` 类型化请求、`AbortSignal` 取消与错误标准化 | 消除页面重复 `fetch`，组件卸载零悬空状态更新 |
| 前端路由面 | `src/pages/OpsPage.tsx` (`/ops`)、`src/pages/AutomationPage.tsx` (`/automation`) | `React.lazy` 按需加载；页面内部按 Tab 懒加载数据，仅激活 Tab 发起请求 | 4 套主题全兼容、1440/1280/390 零水平溢出 |

---

## 三、分阶段实施路线图（P14 → P18）

| 期次 | 优先级 | 交付内容 | 前端大菜单变化 | 外部验收标准 |
|---|---|---|---|---|
| **P14** | **P0** | 修复 `threadCwds` 持久化与 `EpisodeExtractor` `cwd` 归因断链；新增 `ops-service.mjs` 与 `CheckpointService` 负缓存；上线 **观测与守卫 `/ops`**（遥测大盘 / 策略与干跑 + 预算熔断 / 代码快照 / 事件流与协议诊断） | 新增 `/ops`（观测与守卫） | `npm run check` + `npm run build` + `verify:contract` + 实机 `:5180` 接口与 Chromium E2E 全绿 |
| **P15** | **P1** | 打通 **自动化 `/automation`**（Cron/FS/Webhook 触发器 CRUD + 快捷蓝图 + 一键 `fire` + 运行历史 / 多渠道配置与连通性测试 + 待审审批 / 后台任务队列） | 新增 `/automation`（自动化） | 触发器/渠道/队列全套单测与组件测 + 实机接口与浏览器交互全绿 |
| **P16** | **P2** | 上线 **记忆与进化 `/memory`**，桥接本机 `ai-memory (:49374)` 实现跨工具 Wiki 检索/Lint/Handoff 及一键 `thread/inject_items` 注入，并从 `/tools` 升格 `EvolutionInbox` | 新增 `/memory`（记忆与进化），总计 7 大菜单 | 桥接代理离线降级与安全测试 + 实机注入验证 |
| **P17** | **P3** | 激活 `codex 0.177.3` 原生 `review/start` 代码评审工作流；时间线新增每轮 KV Cache 命中率微徽章；`/sessions` 按 Git 仓库/Worktree 分组；`/tools` 补齐 `hooks/list` 与 `plugin/list` | 深化 `/chat`、`/sessions`、`/tools` | 协议/组件单测 + 实机评审全链路验证 |
| **P18** | **P4** | 固化仓库内 Playwright E2E Smoke 脚本；`/config` 补齐 `account/usage/read`、`experimentalFeature/*` 与 `acp-stdio` 引擎可视化切换 | 深化 `/config`、`/ops` | 全量 CI + E2E Smoke 自动化绿灯 |
