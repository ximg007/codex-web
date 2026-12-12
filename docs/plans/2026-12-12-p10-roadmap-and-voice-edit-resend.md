# Codex Web P10+ 第一性原理演进路线与 P10.1/P10.2 实施记录

- **日期**：2026-12-12
- **基线状态**：`codex-web` 已完成 P0–P9（v2 协议核心、附件、右键菜单、Fork 树、持久化队列/Steer、SQLite WAL `codex-gateway`、PolicyEngine、BudgetGuard、TriggerEngine、本地 MCP、Evolution Inbox、ChannelHub、ACP 多引擎端口），实机运行时 `codex-cli 0.177.3`（托管守护进程 + CLI 一致）。
- **原则**：更深，而非更大（Deeper, Not Bigger）+ 马斯克五步算法（质疑需求 → 删除 → 简化 → 加速 → 自动化）。

---

## 一、先回答四个深度问题

### 1. 这个领域的顶尖专家会做什么，而你没有要求的？
1. **先盘点基线并做减法**：`codex-web` 已有 9 个完整阶段（P0–P9）的控制面基础设施，专家不会把 Hermes/DeepSeek/OpenClaw 的功能清单原样堆进来，而是先用五步算法砍掉与现有能力重叠或引入高维护税的特性（如重复向量库、PTY 套壳终端、20+ IM 平台重型 SDK、可视化节点画布）。
2. **守住协议物理边界与安全语义**：`codex app-server` v2 源码明确声明 `thread/revert` **只回退持久化对话历史，不会撤回已修改的本地文件**。专家会在编辑 UI 中如实提示，并提供无损的「分支重跑（Fork & Resend）」作为安全对照选项。
3. **处理真实并发与竞态边界**：
   - 修改已发送消息时，若 Agent 仍在执行当前轮次，必须先 `turn/interrupt` 并等待 `turn/completed` 结算后再 `thread/revert`，失败时保留用户编辑草稿绝不吞字。
   - 跨浏览器标签页收到 `thread/reverted` 时要自动重水合，同时屏蔽本标签页本地回退重跑期间的回环重水合竞态（`suppressRevertSyncRef`）。
4. **按真实网络环境设计语音录入**：国内环境下 Chrome `webkitSpeechRecognition` 强依赖 Google 语音服务器，经常触发 `network` 报错。专家会采用「浏览器 Web Speech 实时流式 + 本地网关 `POST /api/gateway/transcribe`（探测本机 `whisper`/`whisper-cli`/`mlx_whisper`）」双引擎，在断网报错时自动提示切换本地模式。

### 2. 他们会从什么最原始的材料开始，而不是二手信息？
- **`codex app-server generate-ts` 自动生成的真实 v2 协议**：`ThreadRevertParams.ts`、`ThreadForkParams.ts`、`ThreadRevertedNotification.ts`、`ThreadRealtime*.ts`、`ClientRequest.ts`。
- **`codex-web` 现状一手源码与 RFC**：`src/pages/ChatPage.tsx`、`src/hooks/useThreadLifecycle.ts`、`src/components/ChatComposer.tsx`、`server/gateway.mjs`、`docs/plans/2026-12-12-super-agent-control-plane-rfc.md`。
- **参考项目的一手架构机制**：Hermes（Episode 进化闭环、上下文压力提示）、OpenClaw（单权威网关、因果边界与防竞态状态机）、DeepSeek Harness（流式渲染节流、上下文溢出恢复、性能压力测试轨道）。
- **本机真实运行时探测**：实机 `codex-cli 0.177.3` 托管守护进程、`whisper` + `ffmpeg` 可用性、Node 24 内置 `node:sqlite`。

### 3. 他们会用什么具体的专业方法和工具？
- **马斯克第一性原理 + 五步算法**：按「单次纠错/输入摩擦成本（白痴指数）」排序，而不是按竞品功能清单排序。
- **纯函数状态机拆分**：把消息附件提取、编辑重构建、前驱 `turnId` 定位抽成零 React 耦合的 `src/lib/message-edit.ts`，把本地音频安全校验与临时目录回收抽成 `server/stt-service.mjs`。
- **Superpowers TDD 红绿循环 + 严格验证门禁**：先写失败测试，实现转绿，再过 `tsc -b && vite build`、`vitest run`、`npm run verify:contract` 与真实网关 HTTP 探活验证。

### 4. 除了你和我之外，什么外部标准能证明结果是对的？
- **协议契约门禁**：`npm run verify:contract` 在本机 `codex-cli 0.177.3` 托管守护进程和 CLI 双目标全部 `PASS`。
- **编译器与构建门禁**：`npm run build`（`tsc -b && vite build`）退出码 `0`。
- **自动化测试证据**：新增与相关单元测试、组件交互测试、网关 HTTP 集成测试、跨标签页同步测试 100% 通过。
- **真实运行时探活**：本地网关实测 `GET /api/gateway/stt` 返回真实本机后端信息，非法 MIME 返回 `415`，超限音频返回 `413`。

---

## 二、改写后的深度提示词

> 基于 `/Users/adisonlau/codex-web` 当前 P0–P9 代码与 `codex app-server` v2 生成协议（`0.177.3`），用马斯克第一性原理与五步算法（先质疑和删除，再排序）评估参考 Hermes、DeepSeek、OpenClaw 后的必要演进项，输出按「用户主循环摩擦成本」排序的 P10–P13 路线图，明确排除过度工程的 Anti-Goals。随后以 TDD 红绿循环和外科手术式改动落地 P10 最高优先级两项：
> 1. **类似 Cursor 的已发送消息编辑重跑（P10.1）**：支持气泡内联编辑并保留/裁剪原附件，提供「原地重跑（运行中自动中断等待 → `thread/revert` → 重水合 → `turn/start`）」与「无损分支重跑（`thread/fork` 至上一轮或新建首轮分支 → 自动执行新提示词）」，显式提示不撤回本地文件修改，处理跨标签页 `thread/reverted` 防竞态同步，失败时不丢失编辑草稿。
> 2. **双引擎语音录入（P10.2）**：浏览器 Web Speech 实时流式听写（中文/英文、光标处插入、`Alt+V`）+ 网关本地 Whisper 离线回退（`GET /api/gateway/stt` + `POST /api/gateway/transcribe`，无 shell 注入、10MB 上限、临时目录必清理、国内网络失败自动切换提示）。
> 完成后按 Superpowers `verification-before-completion` 铁律运行全量构建、测试、协议契约门禁与真实接口验证，以实测输出为唯一完成依据。

---

## 三、马斯克第一性原理分析：先删后加

### 已被 P0–P9 解决（不再重复规划）
- 单权威网关 + SQLite WAL 事件重放 + 多标签同步（OpenClaw 核心）→ **P6 已完成**
- 确定性审批策略护栏 + 预算硬熔断 + Cron/FS/Webhook 触发器 + 本地 MCP（DeepSeek/OpenClaw 核心）→ **P7 已完成**
- Episode 抽取 + 技能/策略/记忆受控进化收件箱 + FTS5 跨会话搜索（Hermes 核心）→ **P8 已完成**
- 多渠道远程审批 + ACP 多引擎端口解耦 → **P9 已完成**

### 五步算法第 1–2 步：明确删除 / 拒绝的伪需求（Anti-Goals）
- **拒绝内置 xterm PTY 套壳**：Codex 已有强类型 v2 JSON-RPC 协议，结构化渲染与审批远优于终端抓屏。
- **拒绝重复造向量记忆库**：已有 `ai-memory` + SQLite FTS5，叠加向量库只会制造双写漂移。
- **拒绝大而全的多 Agent 拖拽画布 / 20+ IM SDK**：违背「更深而非更大」，维护税远大于日常收益。
- **拒绝盲目绑定 `thread/realtime/*` 作为唯一语音入口**：当前协议标注 `EXPERIMENTAL`，不能作为核心输入主路径的硬依赖。

---

## 四、按优先级排序的 P10–P13 演进路线图

| 优先级 | 阶段 | 功能 | 消除的核心摩擦（第一性原理） | 外部验收标准 | 状态 |
|---|---|---|---|---|---|
| **P0（最高）** | **P10.1** | **已发送消息内联编辑重跑 & 无损分支重跑**（Cursor 体验） | 写错提示词或补充约束时，以前只能手动复制→回退→粘贴→重发（4 步且丢附件/无法运行中直接改），交互白痴指数极高 | 单元测试 + 组件测试 + 跨标签 `thread/reverted` 同步 + `verify:contract` + `npm run build` | **本次已实现并验证** |
| **P0（最高）** | **P10.2** | **双引擎语音录入**（Web Speech 实时 + 网关本地 Whisper 回退） | 长需求口述比打字快 3–5 倍；纯浏览器语音在国内高频断网，需本地零外部依赖兜底 | `SttService` 单测 + 网关 HTTP 路由集成测 + `useVoiceInput` 与 `ChatComposer` 测试 + 真实 `/api/gateway/stt` 探活 | **本次已实现并验证** |
| **P1（高）** | **P11** | **Turn 级代码检查点（Git Tree Checkpoint & Rollback）** | `thread/revert` 只回退对话历史不回退本地文件，改错方向时仍需人工 `git checkout`；用隔离 `GIT_INDEX_FILE` + `git write-tree` 在每轮前做零污染快照，支持预览差异、同步恢复文件与自动 `pre_restore` 一键撤销 | 真实临时 Git 仓库集成测（验证不破坏 `.git/index`/`HEAD`/`stash`/`.gitignore`）+ 组件预览/恢复测 + 全量 `npm test` & `npm run build` | **已实现并验证** |
| **P2（中）** | **P12** | **上下文精准裁剪（Context Pin / Context Breakdown / 精简新会话）** | 80% 压力时整轮压缩容易丢关键规范；支持消息级钉选、检查器上下文分类占用拆解与 Top 5 最重条目定位、一键「带钉选开精简新会话」彻底剥离冗余工具输出 | `context-prune.test.ts` 单测 + `tsc -b && vite build` + 全量 `npm test` + 真实浏览器端到端验证 | **已实现并验证** |
| **P3（中低）** | **P13** | **闭环效能观测与 Evolution 离线 A/B 回归评测** | 让 P8 的 `episodes`/`runs`/`approvals` 实时量化「缓存命中率、运行成功率、工具重试率、审批驳回率、摩擦热点」，并给候选规则/技能提供基线 vs 预期 A/B 摩擦降幅及宽泛规则风险告警 | `telemetry-p13.test.ts` + `EvolutionInbox.test.tsx` + `GET /api/gateway/telemetry` 实机探活 + 全量 `npm test` & `npm run build` | **已实现并验证** |
