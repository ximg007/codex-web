# Codex Web Frontend - Hermes-Level Overhaul

## Date: 2026-07-17

## Scope

将 codex-web 从"能跑的原型"升级为"Hermes 级体验的 Codex 前端"。

## 已有能力 (保留不动)

- WebSocket JSON-RPC 客户端 (`codex-client.ts`) - 协议层完整，不重写
- 连接状态管理 + 自动重连 + 超时
- 三页路由: Chat / Sessions / Config
- 错误边界、键盘快捷键、暗色主题
- 构建通过 (tsc + vite)

## 五大缺口 + 方案

### 1. Markdown 渲染 + 代码高亮 (最高优先)

**问题:** 当前 agent 消息用 `whitespace-pre-wrap` 纯文本渲染，代码块不可读。

**方案:**
- 安装 `react-markdown` + `remark-gfm` + `rehype-highlight` (或 `react-syntax-highlighter`)
- 新建 `src/components/MarkdownRenderer.tsx`
  - 支持 GFM (表格、删除线、任务列表)
  - 代码块带语言标签 + 复制按钮
  - 内联代码带背景色
  - 链接安全打开 (target=_blank, rel=noopener)
- 替换 `ChatItems.tsx` 中 `MessageItem` 的 `<p>` 为 `<MarkdownRenderer>`
- 流式消息也走 markdown 渲染 (流式文本本身就可能是 markdown)

**依赖:** `react-markdown` `remark-gfm` `rehype-highlight` `highlight.js`

### 2. 侧边栏会话列表 (Hermes 核心体验)

**问题:** 当前侧边栏只有 3 个导航链接，没有最近会话列表。

**方案:**
- 修改 `App.tsx` 的 `Sidebar` 组件:
  - 在导航项下方加 "Recent Sessions" 区域
  - 显示最近 8 个会话 (调用 `client.listThreads(8)`)
  - 每条: 会话名/preview 截断 + 相对时间
  - 点击跳转 `/chat?thread=xxx`
  - 当前活跃会话高亮
  - 折叠态只显示图标 (hover tooltip 显示名称)
- 数据来源: Sidebar 自身调用 `useCodex().client.listThreads()`，独立于 SessionsPage

### 3. 历史记录增强

**问题:** SessionsPage 是平铺列表，无搜索、无分组。

**方案:**
- 搜索框 (实时过滤会话名 + preview)
- 按日期分组: Today / Yesterday / This Week / Older
- 每条卡片增加: 最后一条消息的 model + turn 数 + 状态 badge
- 分页加载 (limit=50, "Load more" 按钮)
- 空状态优化

### 4. 消息操作

**问题:** 消息无法复制、无法引用。

**方案:**
- 消息 hover 显示操作栏 (右上角浮出):
  - Copy (复制原文)
  - Copy as Markdown (带角色前缀)
- 代码块右上角: Copy 按钮

### 5. 移动端适配

**问题:** 未验证移动端体验。

**方案:**
- 侧边栏 overlay 已有，确保 z-index 和动画正确
- 消息区域 max-width 在移动端 100%
- 输入框在移动端不被键盘遮挡 (use 100dvh)

## 实现顺序

1. 安装依赖 (react-markdown 等)
2. 新建 MarkdownRenderer 组件
3. 替换消息渲染
4. 改造侧边栏 (加会话列表)
5. 增强 SessionsPage
6. 加消息操作
7. 移动端微调
8. 构建验证
