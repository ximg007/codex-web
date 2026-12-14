# Deep Turn-Level Undo/Redo 设计规格（方案 A）

## 1. 目标与第一性原理
将 `codex-web` 的文件快照从“单次悬空树覆盖恢复”升级为具备以下四项不变量的工业级 Turn 级 Undo/Redo 系统：
1. **抗 GC 持久化**：快照通过 `git commit-tree` + `git update-ref refs/codex-checkpoints/<checkpointId>` 锚定，对 `git branch` 与 `git log` 不可见，彻底消除 `git gc` 静默回收风险。
2. **三态冲突保护（Dirty-Tree Guard）**：在 `turn/start` 捕获 `pre_turn`、在 `turn/completed` 捕获 `post_turn`。恢复 `pre_turn` 时比对 `post_turn` 与当前工作区：若某文件在 `post_turn` 后被用户手动二次修改，默认拦截并返回 `409` 冲突详情（支持 `conflictMode: "abort" | "skip_conflicts" | "overwrite_with_backup"`）。
3. **非 Git 目录影子仓库兜底**：当 `cwd` 不在 Git 仓库内时，在可配置的 `shadowReposRoot`（默认 `~/.local/share/codex-web/shadow-repos/<sha256(cwd)>.git`）初始化独立裸仓库，通过 `GIT_DIR` + `GIT_WORK_TREE` 执行完全一致的快照与恢复逻辑，同时自动排除 `.git`、`node_modules` 及超大文件。
4. **可逆 Undo/Redo 栈与选择性恢复**：支持按 `paths?: string[]` 恢复指定文件子集；每次恢复生成 `pre_restore` 快照并在前端维护可切换的 Undo / Redo 状态，支持一键撤销、重做与冲突处理。

## 2. 接口与存储变更
- **SQLite (`server/store.mjs`)**：
  - `turn_checkpoints` 表迁移扩展 `kind` 支持 `'post_turn'`，新增 `is_shadow INTEGER NOT NULL DEFAULT 0` 与 `ref_name TEXT` 字段。
  - 新增 `getLatestPostTurnCheckpoint(threadId, turnId)` 与 `deleteCheckpoint(checkpointId)` 方法。
- **后端服务 (`server/checkpoint-service.mjs`)**：
  - `captureCheckpoint({ threadId, turnId, cwd, kind, label })`：生成 `treeSha` 后创建无父节点 Commit 并写入 `refs/codex-checkpoints/<checkpointId>`；非 Git 目录自动路由至 Shadow Bare Repo。
  - `detectRestoreConflicts(checkpointId, paths)`：查找同 `threadId + turnId` 的 `post_turn` 快照，计算 `post_turn -> current` 变更集并与目标恢复文件集求交集，返回用户手动修改的文件列表。
  - `restoreCheckpoint(checkpointId, { paths, conflictMode })`：支持局部路径恢复与三种冲突策略（`overwrite_with_backup` 时先将冲突文件备份为 `<file>.orig.<ts>`）。
- **HTTP API (`server/gateway.mjs`)**：
  - `turn/completed` 自动异步捕获 `post_turn` 快照。
  - `POST /api/gateway/checkpoints/:id/restore` 接收 `{ paths?: string[], conflictMode?: "abort" | "skip_conflicts" | "overwrite_with_backup" }`；当 `conflictMode === "abort"` 且存在冲突时返回 `HTTP 409` 及 `{ error, code: "RESTORE_CONFLICT", conflicts }`。
- **前端 (`src/lib/checkpoints.ts`, `src/pages/ChatPage.tsx`, `src/pages/OpsPage.tsx`)**：
  - 扩展 `restoreWorkspaceCheckpoint(checkpointId, options)` 与 `CheckpointConflictError`，支持冲突处理与 Undo/Redo 双向切换。
