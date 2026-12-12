# Codex Web 输入栏 Tab 提示词自动补全（P14）第一性原理设计与验证记录

- **日期**：2026-12-12
- **范围**：`/Users/adisonlau/codex-web` 输入栏（`ChatComposer`）与网关候选服务（`GET /api/gateway/prompt-suggestions`）
- **原则**：更深，而非更大（Deeper, Not Bigger）+ 马斯克五步算法（质疑需求 → 删除 → 简化 → 加速 → 自动化）

---

## 一、动手前的四个深度问题

### 1. 这个领域的顶尖专家会做什么，而你没有要求的？
1. **先做敏感凭证硬脱敏，再建提示词索引**：检查本机真实 `~/.local/share/codex/history.jsonl` 第 2 行就发现历史提示词里混有 `sk-...` API Key；专家会在服务端索引层与前端输入/缓存层同时加正则硬过滤（拦截 `sk-`、`tvly-`、`ghp_`、`Bearer`、`api_key=`、`password=`、私钥块），确保凭证绝不会在幽灵文本里回显泄露。
2. **拆分两种正交交互模态，而不是只做单一补全**：
   - **模态 A（空输入框下一句预测）**：优先承接上游 `thread/prediction/updated`，并在上游 0 触发时退化为基于当前轮次真实信号的上下文提示（失败命令 / 已改文件未跑测 / 未完成计划）。
   - **模态 B（输入中句内前缀与多句尾缀补全）**：对中文 1 字起触发、英文 2 字符起触发，支持多句标点/换行后子句补全，且不自动发送（Tab 只填词，Enter 才发送）。
3. **死守中文 IME、快捷键优先级与零闪烁物理边界**：
   - 检测 `isComposing || keyCode === 229`，中文输入法组字期间绝不劫持 `Tab` / `Enter` / `Esc` / `ArrowRight`，同时隐藏幽灵文本避免遮挡候选下划线。
   - 严格按键优先级：`IME 组字` > `/ @ $ 弹窗` > `幽灵文本补全` > `默认编辑/发送`。
   - 支持 `Alt+→`（CJK 感知逐词/逐子句采纳）、`Alt+]`/`Alt+[`（多候选切换）、`Esc`（当前前缀静默忽略）、`Cmd/Ctrl+Z`（Tab 采纳后一键撤回）以及鼠标点击 `[Tab 采纳]` 微条。
4. **一次性拉取本地脱敏 Frecency 语料，做到击键 <1ms 零抖动**：不按每次击键发 HTTP 或调远端 LLM，而是随 `cwd` 拉取脱敏高频语料（`AbortController` 防竞态），击键时纯内存同步匹配。

### 2. 他们会从什么最原始的材料开始，而不是二手信息？
- **`codex app-server` v2 生成协议**：`ThreadPredictionUpdatedNotification.ts`、`ThreadPredictionResult.ts`、`ThreadItem.ts`。
- **本机真实运行数据**：实查 `/Users/adisonlau/.local/share/codex-web/gateway.db`（9,179 条事件中 `thread/prediction/updated` 实测触发 **0 次**，`episodes` 有 41 条）与 `/Users/adisonlau/.local/share/codex/history.jsonl`（474 条真实历史提示词，且直接暴露 API Key 混入风险）。
- **同业一线工程 Issue 与实现规范**：Claude Code（`#76591` 缺少可见 Tab 提示、`#79919/#102208` 远端预测静默失效）、Fish Shell / Warp（本地历史 Frecency 幽灵后缀 + 逐词采纳）、DeepSeek Harness（空框预测 vs 句内补全分离、快照绑定防陈旧复活）。
- **`codex-web` 现状源码**：`src/components/ChatComposer.tsx`、`src/pages/ChatPage.tsx`、`server/gateway.mjs`、`server/store.mjs`。

### 3. 他们会用什么具体的专业方法和工具？
- **马斯克第一性原理 + 五步算法**：按物理延迟（人类击键间隔 ~150–250ms）与单次输入摩擦倒推架构，删除“每次击键调外部 LLM”、“替换原生 `<textarea>` 为重型富文本编辑器”和“独立向量库”等高复杂度伪需求。
- **纯函数内核 + 分层解耦**：
  - 后端：`server/prompt-suggest-service.mjs`（`history.jsonl` `mtime+size` 缓存 + SQLite `episodes` + 脱敏过滤 + Frecency 排序）
  - 前端引擎：`src/lib/prompt-autocomplete.ts`（双模式匹配、CJK 逐词切片、上下文提取、本地采纳闭环）
  - UI 适配：`src/hooks/usePromptAutocomplete.ts` + 原生 `<textarea>` 同步滚动幽灵镜像层（完整保留语音听写、拖拽上传、粘贴图片与自动增高）。
- **Superpowers TDD 红绿循环 + `verification-before-completion` 铁律**：先写失败测试再实现，交付前必须执行全新完整门禁命令并用实测结果作为唯一完成依据。

### 4. 除了你和我之外，什么外部标准能证明结果是对的？
- **编译器与测试门禁**：`npm run check`（`tsc -b && tsc -p tsconfig.test.json --noEmit && vitest run`）0 报错、100% 通过。
- **生产构建门禁**：`npm run build` 退出码 `0`。
- **协议契约门禁**：`npm run verify:contract` 在托管守护进程与 CLI 双目标全 `PASS`。
- **真实运行时探活与安全审计**：重启 `com.adisonlau.codex-web` 后实测 `GET /api/gateway/prompt-suggestions`，验证返回真实历史候选、响应耗时 `<50ms`、且返回体中敏感正则命中数为 `0`。
- **真实浏览器端到端验证**：在 `http://127.0.0.1:5180` 实机打开页面，验证控制台零报错且输入前缀后幽灵文本与 `Tab` 补全实际生效。

---

## 二、改写后的深度提示词

> 基于 `/Users/adisonlau/codex-web` 现状源码、`codex app-server` v2 生成协议与本机真实数据（`gateway.db` + `~/.local/share/codex/history.jsonl`），借鉴 Claude Code、Fish Shell、Warp 与 DeepSeek Harness 的一线工程经验，按马斯克第一性原理五步算法设计并落地输入栏（`ChatComposer`）Tab 提示词自动补全：
> 1. **删除伪需求**：拒绝每次击键调外部 LLM、拒绝替换原生 `<textarea>`、拒绝引入额外向量库，保证击键补全 `<5ms` 零卡顿。
> 2. **后端脱敏 Frecency 语料服务（`GET /api/gateway/prompt-suggestions`）**：聚合 `history.jsonl`（带 `mtime+size` 缓存）与 SQLite `episodes`，强制剥离 API Key/Token/密码/私钥/斜杠与 Shell 命令及合成 Run 标题，按频次×时效×同 `cwd` 加权排序。
> 3. **前端双模式补全引擎 + 原生 `textarea` 零闪烁幽灵层**：空输入时按「上游 `thread/prediction/updated` > 当前轮次真实上下文（失败命令/未测文件改动/未完计划）」给出下一句建议；输入中支持中文 1 字/英文 2 字符前缀及多句尾缀补全；完整支持 `Tab` 整句采纳（绝不自动发送）、`Alt+→` CJK 感知逐词采纳、`Alt+]`/`[` 多候选切换、`Esc` 忽略、`Cmd/Ctrl+Z` 一键撤回、鼠标点击 `[Tab 采纳]` 与持久化开关；严格守护中文 IME 组字安全与 `/ @ $` 弹窗最高优先级。
> 4. **Superpowers TDD 与验证门禁**：先红后绿覆盖全部单元/组件/网关路由测试，最终以全新 `npm run check`、`npm run build`、`npm run verify:contract`、重启服务后的真实 HTTP 安全探活和浏览器实测输出作为完成依据。

---

## 三、马斯克五步算法：删了什么 vs 加了什么

| 步骤 | 决策 | 依据（第一性原理） |
|---|---|---|
| **1. 质疑需求** | 质疑“是不是要接外部小模型实时补全” | 人类打字间隔 150–250ms；远端 LLM RTT 500–2000ms + 额外 Token 成本 + 限流，实机观测上游 `thread/prediction/updated` 更是 0/9179 触发 |
| **2. 删除** | 删除逐键 LLM 请求、删除富文本编辑器替换、删除独立向量库 | 保留原生 `<textarea>` 才能零回归兼容语音录入、拖拽上传、粘贴图片与中文 IME |
| **3. 简化** | 网关仅暴露一个只读接口 `GET /api/gateway/prompt-suggestions`，按 `cwd` 拉取轻量脱敏语料 | 把所有击键匹配、排序、CJK 切片收敛为纯函数 `src/lib/prompt-autocomplete.ts` |
| **4. 加速** | 服务端 `history.jsonl` 按 `(mtimeMs, size)` 缓存，前端纯内存同步匹配 | 服务端响应个位数毫秒，前端击键补全 `<1ms`、零闪烁、无竞态 |
| **5. 自动化** | 自动采集本地历史 + SQLite episodes + 当前会话上下文，采纳/发送后自动写入本地 Frecency 闭环 | 越用越贴合个人习惯，无需人工维护词库 |
