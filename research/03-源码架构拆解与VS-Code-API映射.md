# 03. 源码架构拆解与 VS Code API 映射

## 1. 从 IDEA 源码归纳出来的系统架构

不建议把 IntelliJ 类名直接搬到 TypeScript。更有价值的是识别它们承担的职责，再映射到 VS Code 的扩展宿主架构。

```text
┌────────────────────────────────────────────────────────────┐
│ IntelliJ IDEA / Rebased UI                                  │
│  Commit Tool Window | Branch Widget | Git Log | Diff/Merge  │
├────────────────────────────────────────────────────────────┤
│ Action System / Tool Windows / Data Context / UI Properties  │
├────────────────────────────────────────────────────────────┤
│ VCS Platform                                                │
│  ChangeListManager | VcsLog | Diff | Changes | History      │
├────────────────────────────────────────────────────────────┤
│ Git4Idea                                                    │
│  GitRepository | GitCommand | GitLineHandler | GitUtil       │
│  GitChangeUtils | Branch/Remote/Commit/Push/Pull actions     │
├────────────────────────────────────────────────────────────┤
│ Git executable + repository metadata                        │
└────────────────────────────────────────────────────────────┘
```

### 1.1 Git4Idea 是插件实现，不是全部 UI 框架

`plugins/git4idea/resources/META-INF/plugin.xml` 将 Git 集成拆成多个模块声明（backend、frontend、shared、hosting、terminal、local history、split frontend/backend 等）。这表明 Git 领域逻辑、UI、托管平台集成和 IDE 平台依赖是分层组织的。

### 1.2 平台级 VCS 承担跨 VCS 的通用职责

- `ChangeListManager`：变更集合、默认变更列表、文件状态、ignored/unversioned、冲突状态、事件通知、提交相关协调。
- `VcsLog`：提交图、过滤、提交元数据、选中提交的详细信息与变化列表。
- `Diff` / `Merge`：通用内容比较与合并 UI；Git 只负责提供左右版本内容与冲突 stage。
- `History`：文件与项目历史浏览。

对于 VS Code 项目，Git 专属功能尽量在 Git adapter，UI 通用组件在插件前端；不要把所有逻辑都塞入 `extension.ts` 或单个 Webview。

## 2. 源码观察：Git backend 的几个关键点

### 2.1 仓库发现

GitUtil 的仓库定位代码不仅判断 `.git` 文件夹，还读取 `.git` 文件中的 `gitdir:` 路径，以支持 worktree/submodule。对 VS Code 实现来说：

- 使用 Git CLI `rev-parse --show-toplevel` / `--absolute-git-dir` / `--git-common-dir` 进行 repository discovery；
- 不要把 `.git` 必然是目录作为前提；
- 不要直接修改 `.git` 内部文件。

### 2.2 Git 命令执行

Git4Idea 以明确的命令对象构建 Git 参数，执行后检查结果，再将输出转换为领域对象。`getLocalCommittedChanges(...)` 示例采用格式控制字符作为 commit 记录边界，使用 scanner 解析，再委托变更列表解析器解析 name-status 数据。

VS Code 端可以设计统一接口：

```ts
interface GitRunner {
  run<T>(repo: RepositoryModel, spec: GitCommandSpec, parser?: GitParser<T>): Promise<T>;
}

interface GitCommandSpec {
  args: readonly string[];
  stdin?: Uint8Array;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  mutation: boolean;
  operation?: GitOperationKind;
}
```

机器格式应使用 NUL 分隔或稳定格式，不允许解析用户本地化的 Git 输出。命令参数永远以数组传递，防止 shell quoting 和路径注入问题。

## 3. Git 集成方式：Git CLI

所有 Git 操作通过统一 `GitRunner` 调用 Git CLI。

### 3.1 CLI 已提供的模型

- `git status --porcelain=v2 -z --branch`：HEAD、分支/upstream、ahead/behind、index/working tree/untracked/unmerged 文件状态；
- `git for-each-ref`：本地/远程分支、标签、upstream；
- `git rev-parse`：仓库 root、gitDir、commonGitDir、HEAD；
- `git worktree list --porcelain`：worktree 列表；
- `git log --format=...`：提交、parents、作者、日期、refs 装饰；
- `git show` / `git diff`：文件内容与 patch。

### 3.2 VS Code 侧职责

扩展自行负责仓库发现、状态快照、刷新（Git 元数据 watcher / 编辑器事件 / 窗口聚焦 / 手动）、Log 分页与 DAG 布局；VS Code 只提供 TreeView、Webview、Diff Editor、Merge Editor、QuickPick、StatusBar 等 UI 能力。

### 3.3 能力映射表

| 需求 | 实现方式 | 原因 / 注意 |
|---|---|---|
| 发现 workspace repository | `git rev-parse --show-toplevel --absolute-git-dir --git-common-dir` | 与真实 Git 状态一致，支持 worktree/submodule |
| Git 状态 | `git status --porcelain=v2 -z --branch` | 保留 index/worktree/untracked/unmerged |
| Branch/Refs | `git for-each-ref` | 正确处理 packed-refs / reftable |
| Commit Log | `git log --format=...` | 稳定机器格式，支持分页与过滤 |
| Commit Detail | `git show -s --format=...` | 取完整 message 与 parents |
| 文件内容历史 | `git ls-tree` + `git cat-file blob` | 避免 `ref:path` 路径歧义 |
| Diff | `git diff <a> <b> -- <path>` | 输出交给原生 Diff Editor |
| Stage | `git add -- <paths>` | 文件级 staging |
| Unstage | `git restore --staged -- <paths>` | 旧版本 fallback `git reset -- <paths>` |
| Commit | `git commit -m` | 保留 hook、签名与用户配置行为 |
| Branch 创建删除 | `git branch` / `git switch` | 基础操作 |
| Fetch/Pull/Push | 对应 CLI | 复用 credential helper / SSH agent |
| Merge/Rebase | CLI + 状态机 | Continue/Skip/Abort 需读 operation state |
| Stash | `git stash` 系列 | Git 原生对象 |
| Worktree | `git worktree` | 独立 HEAD/index |
| Interactive Rebase | CLI + 自定义 UI | todo list 编辑器自研 |
| Changelists | 插件自行建模 | Git 没有 IDE Changelist 抽象 |
| Shelf | 插件自行存储 patch | 与 Git stash 不同 |
| 分支图布局 | 插件前端计算 | CLI 返回 commits，图形布局需自己绘制 |
| Commit checks | 插件 provider API | JetBrains 平台 checks 不可直接移植 |
| 三方冲突可视化 | VS Code Merge Editor | 不另起一套文本编辑器内核 |

## 4. 集成策略：独立扩展 + Git CLI

- 不注册重复的 SourceControl Provider；扩展独立发现仓库并执行 Git 命令；
- 扩展自己发现仓库、维护状态快照并执行 Git 命令；
- UI 使用 VS Code 原生控件与 Webview；
- 认证交给系统 credential helper / SSH agent，插件不保存密码。

优点：
- 集成路径单一，不依赖第三方扩展的版本、启用状态或内部行为；
- Git 能力不受第三方 API 限制；
- 在 Remote / WSL / SSH 环境中只需要 Git 可用。

代价与风险：
- 仓库发现、状态刷新、operation 检测与 watcher 需要自行维护；
- 必须兼容不同 Git 版本与输出差异；
- 这些部分必须由真实 Git 仓库测试覆盖。

## 5. UI 技术选型映射

| IDEA UI 概念 | VS Code 技术 | 选用理由 |
|---|---|---|
| Tool Window | View Container + TreeView / WebviewView | 原生 Workbench 入口 |
| Git Log 主视图 | WebviewPanel | 多列、图形 DAG、可拖动布局与复杂过滤器 |
| Branches Pane | TreeView 或 Log Webview 内树 | 大量节点更适合原生 TreeView；Log 内嵌时用 Webview tree |
| Commit Window | WebviewView / WebviewPanel | 文件树、分组、预览、消息框组合更自由 |
| Status Bar Widget | `StatusBarItem` | 当前分支及 ahead/behind |
| Commit/Branch Dialog | `QuickPick` / `InputBox` / `showInputBox` | 无需自建对话框 |
| Confirmation Dialog | `showWarningMessage` | 危险操作确认 |
| Diff Viewer | `vscode.diff` + TextDocumentContentProvider | 复用原生 Diff Editor |
| Merge Conflict | VS Code Merge Editor | 让平台承担编辑与冲突比较 |
| File History | Webview / Timeline API | 复杂历史可自定义，简单历史用 Timeline |
| Worktree list | TreeView | 适合状态树和快捷上下文菜单 |
| Background progress | `withProgress` + cancellation | 符合 VS Code 交互方式 |
| User preferences | `workspace.getConfiguration` / `globalState` | 不需要自建设置中心 |

## 6. VS Code 自身 UI 要遵守的原则

1. 原生控件优先：QuickPick、TreeView、StatusBar、Diff Editor、Merge Editor、Notification。
2. Webview 只用于原生 API 难以表达的复杂界面，例如 Git Log 图形、Commit 工作台和三方多列详情。
3. Webview 不直接执行 Git，不直接访问文件系统；所有动作通过 message 发到 Extension Host。
4. Webview 应支持 VS Code Light/Dark/High Contrast theme，键盘可达、焦点可见、ARIA 标签完整。
5. 不要复制整个 IDE 画风；复刻核心信息架构和操作语义，同时遵守 VS Code 的交互规范。

## 7. 建议的 VS Code 扩展 package.json 核心声明

以下为结构示例，命令 ID 可以按项目最终命名调整：

```json
{
  "activationEvents": [
    "onStartupFinished",
    "onView:ideagit.repositories",
    "onCommand:ideagit.openLog"
  ],
  "contributes": {
    "viewsContainers": {
      "activitybar": [
        { "id": "ideagit", "title": "IdeaGit", "icon": "resources/ideagit.svg" }
      ]
    },
    "views": {
      "ideagit": [
        { "id": "ideagit.repositories", "name": "Repositories" },
        { "id": "ideagit.branches", "name": "Branches" },
        { "id": "ideagit.worktrees", "name": "Worktrees" },
        { "id": "ideagit.stashes", "name": "Stashes & Shelf" }
      ]
    },
    "commands": [
      { "command": "ideagit.openLog", "title": "IdeaGit: Open Git Log" },
      { "command": "ideagit.openCommit", "title": "IdeaGit: Open Commit Window" },
      { "command": "ideagit.fetch", "title": "IdeaGit: Fetch" },
      { "command": "ideagit.createBranch", "title": "IdeaGit: New Branch" },
      { "command": "ideagit.createWorktree", "title": "IdeaGit: New Worktree" }
    ]
  }
}
```

## 8. Webview 消息协议

建议所有消息有协议版本、requestId、repositoryId、generationId。避免无关联消息更新旧仓库 UI。

```ts
type WebviewRequest =
  | { v: 1; type: 'log.query'; requestId: string; repoId: string; filter: LogFilter }
  | { v: 1; type: 'commit.select'; requestId: string; repoId: string; hash: string }
  | { v: 1; type: 'commit.action'; requestId: string; repoId: string; action: CommitAction; hash: string }
  | { v: 1; type: 'branch.action'; requestId: string; repoId: string; action: BranchAction; ref: string }
  | { v: 1; type: 'diff.open'; requestId: string; repoId: string; left: RevisionRef; right: RevisionRef; path: string };

type WebviewResponse =
  | { v: 1; type: 'request.result'; requestId: string; ok: true; data: unknown }
  | { v: 1; type: 'request.result'; requestId: string; ok: false; error: UiError }
  | { v: 1; type: 'repo.snapshot'; repoId: string; generationId: number; data: RepositorySnapshot };
```

安全检查：
- 对传入的 repoId 从 extension-host 注册表中解析，不允许 Webview 自己传任意 cwd；
- 对文件路径做 repo root containment 校验；
- command 参数由 host 根据结构化动作构建，不接受 Webview 任意命令字符串；
- 使用 `asWebviewUri` 加载本地资源；
- Webview 设置严格 CSP，不使用远程任意脚本。

