# 04. VS Code 插件详细技术设计

## 1. 总体架构

建议使用 TypeScript，Extension Host 负责 Git/API、文件系统、持久化和安全校验；复杂前端用 React + Webview（或 Svelte/Vue，团队熟悉者优先）。

```text
┌────────────────────── VS Code Workbench ──────────────────────┐
│ Activity Bar / Tree Views / Status Bar / QuickPick / Commands │
│                                                               │
│  ┌──────────── Commit Webview ──────────┐ ┌── Git Log Webview ┐│
│  │ Change Groups / Message / Checks     │ │ Filter / Graph   ││
│  │ Diff Preview / Changelists          │ │ Details / Files  ││
│  └─────────────────────────────────────┘ └───────────────────┘│
│                    Webview Message Bridge                     │
├──────────────────────── Extension Host ───────────────────────┤
│ Presentation Controllers / Command Handlers                   │
│                      Application Services                     │
│  CommitService | BranchService | LogService | WorktreeService  │
│  ConflictService | StashService | ChangelistService            │
│                       Domain / State                           │
│ RepositoryRegistry | OperationState | SnapshotStore            │
│                      Git Integration                           │
│ Git CLI Adapter (GitRunner)                                     │
│ Credentials remain in VS Code/Git Credential Manager           │
│                       Persistence                              │
│ workspaceState / globalState / local metadata / patch archive  │
└───────────────────────────────────────────────────────────────┘
```

## 2. 建议代码目录

```text
src/
├── extension.ts                  # 激活、依赖检查、DI 装配
├── bootstrap/
│   ├── gitDiscovery.ts          # 发现 Git 与仓库
│   ├── container.ts              # 服务注册
│   └── capabilityProbe.ts        # Git/VS Code 功能检测
├── domain/
│   ├── repository/
│   │   ├── Repository.ts
│   │   ├── RepositoryId.ts
│   │   └── RepositorySnapshot.ts
│   ├── status/
│   │   ├── FileChange.ts
│   │   └── WorkingStatus.ts
│   ├── refs/
│   │   ├── Ref.ts
│   │   └── Branch.ts
│   ├── commit/
│   │   ├── Commit.ts
│   │   ├── CommitGraph.ts
│   │   └── LogFilter.ts
│   ├── operation/
│   │   ├── GitOperation.ts
│   │   └── OperationState.ts
│   └── changelist/
│       ├── Changelist.ts
│       └── ChangelistState.ts
├── git/
│   ├── IGitRepository.ts         # 统一仓库端口
│   ├── GitRepository.ts         # CLI 仓库端口
│   ├── GitCli.ts                 # CLI 执行器
│   ├── GitRunner.ts              # 串行化、超时、日志、错误分类
│   ├── parsers/
│   │   ├── PorcelainV2Parser.ts
│   │   ├── ForEachRefParser.ts
│   │   ├── LogParser.ts
│   │   ├── NameStatusParser.ts
│   │   └── UnmergedIndexParser.ts
│   └── capabilities/
│       └── GitCapabilities.ts
├── application/
│   ├── RepositoryService.ts
│   ├── CommitService.ts
│   ├── ChangelistService.ts
│   ├── LogService.ts
│   ├── BranchService.ts
│   ├── MergeRebaseService.ts
│   ├── ConflictService.ts
│   ├── StashService.ts
│   ├── ShelfService.ts
│   ├── WorktreeService.ts
│   ├── FileHistoryService.ts
│   └── RefreshCoordinator.ts
├── presentation/
│   ├── commands/
│   ├── statusBar/
│   ├── treeViews/
│   ├── quickPicks/
│   ├── webviews/
│   └── diff/
├── persistence/
│   ├── SettingsStore.ts
│   ├── ChangelistStore.ts
│   ├── ShelfStore.ts
│   └── LogViewStateStore.ts
├── providers/
│   ├── CommitCheckProvider.ts
│   └── GitActionProvider.ts
└── common/
    ├── Cancellation.ts
    ├── DisposableStore.ts
    ├── Logger.ts
    └── Result.ts
webview/
├── src/
│   ├── app/
│   ├── components/
│   ├── features/commit/
│   ├── features/log/
│   ├── features/branches/
│   ├── features/diff/
│   ├── state/
│   ├── bridge/
│   └── styles/
└── vite.config.ts
resources/
test/
├── unit/
├── integration/
├── fixtures/
└── e2e/
```

## 3. 依赖与技术栈

| 区域 | 推荐 | 原因 |
|---|---|---|
| Extension Host | TypeScript + Node.js | VS Code 官方扩展运行环境 |
| Webview | React + TypeScript + Vite | 复杂图形和多窗格组件生态成熟；可替换 Vue/Svelte |
| State | Webview 内 Zustand/Redux Toolkit（二选一） | UI 局部状态可预测；不要把 authoritative Git state 放在前端 |
| Graph | SVG 或 Canvas + 自定义 DAG lane layout | 需要节点、边、refs 标签与可访问性；先 SVG，性能瓶颈后再 Canvas |
| Diff | VS Code `vscode.diff` | 复用平台 Diff Editor |
| Merge | VS Code Merge Editor + 命令编排 | 不自行实现编辑器内核 |
| Git | Git CLI（统一 GitRunner） | 单一集成路径、无需第三方扩展 |
| Test | Vitest/Jest + @vscode/test-electron | 单测、集成与真实 Extension Host 测试 |
| Bundle | esbuild/webpack + Vite | Extension 与 Webview 独立打包 |

## 4. 关键接口

### 4.1 Git Repository Port

```ts
interface IGitRepository {
  readonly id: RepositoryId;
  readonly rootUri: vscode.Uri;
  getSnapshot(token?: CancellationToken): Promise<RepositorySnapshot>;
  getLog(filter: LogFilter, token?: CancellationToken): Promise<CommitPage>;
  getCommit(hash: string): Promise<CommitDetails>;
  getChangesBetween(left: Revision, right: Revision, path?: string): Promise<FileChange[]>;
  getFileContent(revision: Revision, path: string): Promise<Uint8Array>;
  getBranches(query?: BranchQuery): Promise<Branch[]>;
  stage(paths: string[]): Promise<void>;
  unstage(paths: string[]): Promise<void>;
  commit(message: string, options: CommitOptions): Promise<CommitResult>;
  fetch(options: FetchOptions): Promise<void>;
  pull(options: PullOptions): Promise<void>;
  push(options: PushOptions): Promise<void>;
  runOperation(operation: GitOperation): Promise<OperationResult>;
}
```

不建议让 Webview 直接持有这个接口；该接口仅存在于 Extension Host。

### 4.2 Git CLI 仓库端口与能力检测

```ts
class GitRepository implements IGitRepository {
  // 所有能力都通过统一的 GitRunner 调用 Git CLI 实现。
}
```

同一仓库的写操作必须进入 per-commonGitDir mutation queue，避免并发修改 index/refs。每个 command 应有唯一 source of truth，并通过同一个 operation queue 执行。

建议 capability table：

```ts
interface RepositoryCapabilities {
  supportsInteractiveRebase: boolean;
  supportsPartialStage: boolean;
  supportsWorktree: boolean;
  supportsRestoreStaged: boolean;
  gitVersion?: string;
}
```

Git 版本能力存在差异；启动时检测 Git 版本并对功能逐项 capability probe，不要用一个简单的 `gitVersion >= X` 覆盖全部功能。

## 5. 状态管理与一致性

### 5.1 原则

- Git 是权威状态；插件只缓存和补充 Git 不存在的元数据。
- Extension Host 保存 Repository Snapshot，Webview 只渲染快照。
- 每次 refresh 创建 generation ID，较旧请求返回时丢弃。
- Webview 不可自行修改 repository snapshot，只能发命令请求。
- 选择的 commit、展开的分支节点、splitter 位置属于 UI state；与 Git snapshot 分开持久化。

### 5.2 Snapshot

```ts
interface RepositorySnapshot {
  repoId: string;
  generation: number;
  collectedAt: number;
  head: HeadState;
  refs: RefModel[];
  status: WorkingStatus;
  operation: GitOperationState;
  remotes: RemoteModel[];
  worktrees: WorktreeModel[];
  errors: GitFailure[];
}
```

### 5.3 Refresh Coordinator

事件源：
- Git 元数据 watcher / 编辑器事件；
- `onDidOpenRepository` / `onDidCloseRepository`；
- 命令执行完成；
- Webview 需要最新 snapshot；
- VS Code 窗口 focus；
- 文件 watcher 或定时 fallback。

流程：

```text
Event -> debounce(repoId)
  -> acquire read slot
  -> collect API state / supplemental Git info
  -> generation++
  -> publish immutable snapshot
  -> update TreeView and Webview
```

注意不要每个文件变化都重新加载完整 Log。Status Refresh 与 Log Refresh 应拆开。

## 6. Git Log Graph 的实现建议

### 6.1 数据流

```text
LogFilter
  -> git log
  -> Commit objects (hash, parents, dates, refs, subject)
  -> DAG normalization
  -> lane assignment
  -> graph render model
  -> SVG/Canvas
```

### 6.2 Graph layout MVP 算法

输入：按拓扑顺序排列的 commits，每个 commit 包含 parent hashes。

简化 lane 分配：
1. 维护 `activeLanes: hash -> laneIndex`；
2. 读取当前 commit；若它已占有 lane，复用该 lane，否则找空 lane；
3. 第一 parent 继承当前 lane；
4. 其他 parents 分配新的 lane；
5. 当前 commit 完成后释放对应槽位；
6. 对跨行父节点创建边；
7. 输出 node x/y 与 edge path。

真实 DAG 中，octopus merge、多条相交路径、简化/折叠线性链、筛选后隐藏节点都会增加复杂度。第一版应先支持典型 merge commit 和两条以上分支，不要一开始复制 IDEA 所有图形优化。

### 6.3 Graph 性能

- 采用虚拟滚动，只渲染可视区上下 buffer；
- 先取 100~300 commits，滚动到底增量加载；
- 图形 DOM 节点不要全部挂载；
- selected row 固定在逻辑 commit hash，而非 index（分页后 index 会变化）；
- filter 更新使用 AbortController / cancellation token；
- 用户切换 repo 时取消旧请求；
- commit details、changed files、patch 三个请求分别缓存。

## 7. Changelist 存储结构

Changelist 信息只保存路径归属和用户命名，不能复制 Git 内容作为权威状态。

```ts
interface ChangelistRecord {
  schemaVersion: 1;
  id: string;
  repositoryKey: string;
  name: string;
  isDefault: boolean;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
  pathAssignments: Record<string, string>; // normalized relative path -> changelistId
}
```

持久化策略：
- `workspaceState` 保存当前 workspace 的用户元数据；
- 多个 VS Code 窗口共享同一个仓库时，需处理并发写入；
- 若元数据只在当前用户使用，global/workspace state 可用；
- 不要默认写 `.git/config`，因为它是仓库共享配置；
- 若用户要团队共享 changelist，需要另行设计 `.idea` 类项目文件或自定义文件，且默认不要自动提交。

路径处理：
- 存储相对路径和 canonical URI；
- 处理 rename：Git `originalPath` 与 current path 迁移 assignment；
- 文件删除后保留 assignment 一段时间还是清理，要设置策略；
- untracked 也可以归组；ignored 默认不列入变更分组。

## 8. Shelf 存储格式

推荐一个插件私有、可导出的目录格式：

```text
<globalStorageUri>/shelves/<repo-key>/<shelf-id>/
├── metadata.json
├── changes.patch
└── binary/
    └── <object-id>
```

MVP 可以只支持文本 patch，明确标注二进制文件不支持；后续再用 Git binary patch 或保存 blob。创建 shelf 时应先构建完整 patch 和 metadata 到临时目录，校验成功后 atomic rename，防止写到一半崩溃导致用户数据丢失。

Apply Shelf：
- 先检查 base commit 与工作树状态；
- patch 应用失败则保留 shelf；
- 冲突转入通用冲突流程；
- Apply and Keep 与 Apply and Delete 两个按钮含义分开。

## 9. 命令注册与上下文菜单

推荐命令 ID 命名空间：

```text
ideagit.openLog
ideagit.openCommit
ideagit.refreshRepository
ideagit.branch.checkout
ideagit.branch.create
ideagit.branch.merge
ideagit.branch.rebase
ideagit.branch.delete
ideagit.commit.execute
ideagit.commit.amend
ideagit.changelist.create
ideagit.changelist.moveFiles
ideagit.stash.create
ideagit.shelf.create
ideagit.worktree.create
ideagit.worktree.open
ideagit.conflict.continue
ideagit.conflict.abort
```

Context key 至少考虑：
- `ideagit.hasRepository`；
- `ideagit.hasSelection`；
- `ideagit.hasConflicts`；
- `ideagit.operationInProgress`；
- `ideagit.isRebasing`；
- `ideagit.isMerging`；
- `ideagit.canPush`；
- `ideagit.canContinueOperation`。

通过 `when` clause 控制菜单可见性，不要菜单项永远可见但点进去才弹错误。

## 10. Git 操作安全策略

| 操作 | 风险 | UI 防护 |
|---|---|---|
| Checkout branch | 未提交内容冲突/覆盖 | preflight 检查、列出受影响文件，明确 stash/cancel |
| Reset hard | 数据丢失 | Advanced 区域、输入确认、列出可能丢失文件 |
| Force push | 覆写远端历史 | 默认 force-with-lease、显示目标 ref 与 expected remote SHA |
| Delete branch | 删除未合并提交 | 检查 merge-base/reachability，明确显示保护提示 |
| Drop stash | 失去唯一恢复点 | 二次确认、显示 stash message/date |
| Apply shelf | 冲突/覆盖 | 先 preview，失败保留 patch |
| Remove worktree | 删除本地工作目录 | 检查 dirty/untracked，默认阻止 force remove |
| Continue rebase | 使用现有 index 形成下一提交 | 冲突文件清单与 staged 状态检查 |

## 11. 可观测性与诊断

提供 `IdeaGit: Show Diagnostics`：
- VS Code version；
- 插件 version；
- Git executable path/version；
- Git executable path/version；
- repository root/gitDir/commonDir（敏感路径可隐藏）；
- current HEAD + operation state；
- 最近 N 条命令摘要（默认不记录 commit message、文件内容、remote URL 中凭据）；
- command duration、exit code、stderr 摘要；
- Log page size/cache stats；
- Webview UI errors。

日志级别：error/warn/info/debug/trace；默认 info。用户可导出脱敏诊断包。

