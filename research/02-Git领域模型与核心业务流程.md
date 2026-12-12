# 02. Git 领域模型与核心业务流程

## 1. 领域边界：哪些是 Git，哪些是 IDE 自己的概念

这是整个复刻项目最关键的建模原则。

| 概念 | Git 原生存在？ | 说明 | 插件如何表示 |
|---|---|---|---|
| Repository | 是 | Git 数据库与工作区的组合 | Repository aggregate |
| Common Git Directory | 是 | 多 worktree 共享的 Git 元数据目录 | CommonRepositoryId |
| Worktree | 是 | 独立工作目录、HEAD、index；共享对象库/refs | Worktree model |
| HEAD | 是 | 指向分支或 commit 的引用 | HeadState (attached/detached/unborn) |
| Branch / Tag / Remote | 是 | refs 与 remote configuration | Ref model |
| Index / Staging Area | 是 | 下一次提交的快照暂存区 | IndexState |
| Working Tree | 是 | 工作目录中的文件状态 | WorkingTreeState |
| Changelist | 否 | IDE 对文件变更的逻辑分组 | Plugin metadata |
| Shelf | 否 | IDE 保存的 patch/工作快照 | Plugin-managed patch + metadata |
| Stash | 是 | Git refs/stash 中的提交对象 | Stash model |
| Commit | 是 | 不可变快照对象（元数据可被重写） | Commit model |
| Conflict | 是 | merge/rebase 等操作中的 index stages / operation state | ConflictSet |
| Commit Check | 否 | IDE 在提交前执行的检查 | Check Provider API |

**不要把 Changelist 直接映射成多个 Git index。** Git 默认一个 worktree 有一个 index；IDEA 的 Changelist 是 IDE 对工作区变更的分类。相反，Staging Area 是 Git 原生 index 语义。

## 2. Repository 聚合根

一个 repository 不只是路径字符串，至少需要如下信息：

```ts
interface RepositoryModel {
  id: RepositoryId;
  rootUri: Uri;                 // 当前 worktree 的工作目录
  gitDirUri: Uri;               // 当前 worktree 的 git dir
  commonGitDirUri: Uri;         // 共享 refs/object 数据的 common dir
  kind: 'main' | 'linked-worktree' | 'submodule';
  worktreeId?: WorktreeId;
  head: HeadState;
  refs: RefModel[];
  remotes: RemoteModel[];
  status: WorkingStatus;
  operation: GitOperationState;
  capabilities: RepositoryCapabilities;
  lastRefreshAt: number;
}
```

### HEAD 状态

```ts
type HeadState =
  | { kind: 'attached'; branchName: string; commit?: string }
  | { kind: 'detached'; commit: string }
  | { kind: 'unborn'; branchName: string };
```

必须覆盖：
- 正常在分支上；
- Detached HEAD；
- 刚 init 尚无首提交；
- worktree 的独立 HEAD；
- rebase/cherry-pick 过程中 HEAD 可能暂时不代表用户原分支。

### Repository Identity

路径不能作为唯一仓库 ID：
- worktree 有不同 root，但共享 common git dir；
- submodule 是嵌套 repository；
- 同一个目录可能因符号链接出现不同路径；
- multi-root workspace 会同时含多个 repository。

建议 `RepositoryId = normalize(commonGitDir) + ':' + normalize(gitDir)`，并在路径 canonicalization 中处理 symlink / case sensitivity。对远程虚拟文件系统另行处理。

## 3. Working Status 模型

建议将文件的三种状态维度清晰表示，不要只用一个 `modified` 字段：

```ts
type FileStatus = {
  path: string;
  originalPath?: string;       // rename/copy
  indexStatus: StatusCode;     // HEAD -> index
  worktreeStatus: StatusCode;  // index -> worktree
  untracked: boolean;
  ignored?: boolean;
  conflicted?: boolean;
  submodule?: SubmoduleStatus;
};
```

`git status --porcelain=v2 -z --branch` 是一个可用的首要数据源。解析时应处理：
- `1` 普通 changed record；
- `2` rename/copy record（后续还有 original path 字段）；
- `u` unmerged record；
- `?` untracked；
- `!` ignored（按命令参数和版本输出情况）；
- `#` branch/header 信息；
- XY 两列分别代表 index 与 worktree 状态；
- NUL 结束路径，不可按换行分割；
- 路径可能包含空格、Unicode、换行和制表符。

不要假设 `git status` 一次就能提供全部 diff 统计；需要时再调用 `git diff --numstat -z` 或针对文件加载 patch。

## 4. 操作状态模型

Git 高级操作不是简单的 Promise 成功/失败。必须保存 operation state，确保用户重启 VS Code 后仍能知道仓库处于什么状态。

```ts
type GitOperationState =
  | { kind: 'idle' }
  | { kind: 'merge'; target: string; headBefore: string; conflicts: string[] }
  | { kind: 'rebase'; upstream: string; onto?: string; currentStep?: string; conflicts: string[] }
  | { kind: 'cherry-pick'; commits: string[]; currentIndex: number; conflicts: string[] }
  | { kind: 'revert'; commit: string; conflicts: string[] }
  | { kind: 'bisect'; good?: string; bad?: string }
  | { kind: 'sequencer'; operation: 'rebase'|'cherry-pick'|'revert'; conflicts: string[] };
```

真实状态应优先从 Git 元数据和 `git status` 获取，而不是依赖插件内存变量。可探测的标志包括当前 Git 版本支持的 operation files/directories（如 rebase-merge、rebase-apply、MERGE_HEAD、CHERRY_PICK_HEAD、REVERT_HEAD、BISECT_LOG 等）；实现时应通过 Git plumbing/status 辅助判断，不要仅凭目录存在就猜状态。

### 通用状态流

```text
Idle
  ├─ start merge/rebase/cherry-pick/revert
  ▼
Running Git Operation
  ├─ exit 0 ───────────────► Completed -> Refresh
  ├─ conflict ─────────────► Conflicted
  └─ fatal/error ──────────► Failed (retain repository state)

Conflicted
  ├─ resolve file + stage  ─► Conflicted (remaining files)
  ├─ all conflicts resolved► Ready to Continue
  ├─ continue ─────────────► Running -> Completed / Conflicted
  └─ abort ────────────────► Aborted -> Refresh
```

不能在用户解决冲突文件后立即清空冲突状态；必须重新读取 Git 状态，确认 unmerged entries 消失。

## 5. Git 命令执行适配层

### 5.1 原则

1. 使用进程参数数组启动 Git，不拼接 shell 命令字符串。
2. 每条命令明确 `cwd`（具体 worktree root），不能误在 workspace root 执行。
3. 捕获 stdout、stderr、exit code、duration、cancellation。
4. 机器解析与人类日志分开；对机器输出使用 `-z` / stable `--format`。
5. 统一超时、取消、环境变量、Git executable 路径、错误分类。
6. 不在插件中读取或保存 Git 密码；交给系统 credential helper / SSH agent / VS Code auth provider。
7. 每个 repo 同时最多执行一个会修改 Git 元数据的 operation；只读命令可并行但应有限流。
8. Git 操作后执行刷新，不依赖命令输出更新全部 UI 状态。

### 5.2 命令结果类型

```ts
interface GitCommandResult {
  args: string[];
  cwd: string;
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
  durationMs: number;
  cancelled: boolean;
}

interface GitFailure {
  category: 'not-found'|'not-repository'|'auth'|'network'|'conflict'|
            'dirty-worktree'|'invalid-ref'|'permission'|'lock'|'unknown';
  summary: string;
  stderr: string;
  command: string[];
  recoveryActions: RecoveryAction[];
}
```

错误分类不要仅依赖翻译后的 stderr 字符串。优先通过 exit code、operation state、status、特定输出模式和 Git metadata 组合判断；原始 stderr 保留在“详细信息”中。

## 6. Commit 流程

### 6.1 Staging Area 模式

```text
用户勾选文件/hunk
   │
   ├─ Stage -> git add / git add -p 或 patch apply --cached
   └─ Unstage -> git restore --staged / reset path
   │
   ▼
刷新 IndexState
   │
提交消息校验 -> Commit Checks -> git commit [flags]
   │
   ├─ hooks/checks 失败 -> 显示结果，保留 staged changes + message
   ├─ commit 失败 -> 保留状态和 stderr
   └─ 成功 -> 读取新 HEAD、刷新 status、Log、refs
```

核心命令（参数顺序仅示意）：

```bash
git status --porcelain=v2 -z --branch
git add -- path/to/file
git restore --staged -- path/to/file
git diff --cached --binary -- path/to/file
git commit -m "message"
git commit --amend
```

对 `git restore --staged` 的旧版本兼容与行为差异应有 Git 版本检测；必要时 fallback 到 `git reset -- path`。

### 6.2 Changelist 模式的提交

用户选择一组文件，但这些文件可能处在 mixed staging 状态。若要保证“只提交选中的文件”，不能直接简单调用 `git commit`：它默认提交 index 中全部 staged 内容。

可选设计：

**方案 A：要求提交前工作区保持 staged/unstaged 规则明确**
- UI 将提交分组只作为选取范围；
- Commit 前检查未选中的 staged 文件；
- 若存在，阻止提交并给出“先 Unstage 未选文件”建议。
- 实现简单安全，MVP 推荐。

**方案 B：使用临时 index**
- 复制当前 index 到临时文件；
- 在临时 index 中仅构建选择的文件/patch；
- 设置 `GIT_INDEX_FILE` 执行 write-tree/commit-tree 或 `git commit`；
- 需要处理 hooks、签名、commit message、HEAD 竞争、锁文件、工作区变化等复杂情况。
- 适合高级版本，不应在未完整验证的情况下上线。

**方案 C：stash 未选中变更再提交**
- 先 stash 未选内容，再 commit 选中内容，再应用 stash；
- 风险最大，可能发生冲突、索引状态变化或用户数据恢复困难。
- 不建议作为默认实现。

结论：先完成原生 Staging Area 提交，再做 Changelist 的轻量文件分组。不要为了“像 IDEA”而牺牲提交安全。

### 6.3 Amend

- UI 必须提示重写最后一个 commit；
- 只允许清晰识别当前 HEAD；
- 对已 push/shared commit 发出强提示；
- commit hooks/signing 按当前 Git 配置执行；
- 成功后 old hash 消失、新 hash 出现，刷新 Log 和 refs。

## 7. Fetch / Pull / Push

### Fetch

- 可 fetch 当前 remote、全部 remotes、指定 ref；
- fetch 会更新 remote-tracking refs，不自动改工作树；
- Fetch 后刷新 refs、ahead/behind、Log；
- 支持 prune 作为显式选项，不默认删除用户 refs。

### Pull

Pull = fetch + integration（merge/rebase/ff-only 由设置和命令决定）。UI 必须展示策略。

```text
Pull
  ├─ Fetch remote
  ├─ determine upstream + divergence
  ├─ strategy = merge | rebase | ff-only
  ├─ execute integration
  ├─ conflict? -> Conflict workflow
  └─ refresh refs/status/log
```

### Push

- 检测 upstream；没有 upstream 时提示 set upstream；
- ahead/behind 数据要显示最后 Fetch 时间；
- force push 必须有二次确认；
- 默认优先 `--force-with-lease`，明确展示该分支已发布风险；
- Push 失败可能是远端保护、hook、认证或网络，不要把所有失败都显示为“冲突”。

## 8. Merge / Rebase / Cherry-pick / Revert

### Merge

```bash
git merge --no-edit <target>
```

- 检查是否正在进行其他 sequencer 操作；
- 如果工作区有修改，说明哪些文件可能受影响；
- 不要擅自自动 stash，除非用户开启并确认；
- 冲突时读取 unmerged entries，显示 Current/Incoming/Base 映射；
- 完成后检查 MERGE_HEAD / status，刷新。

### Rebase

常见命令：

```bash
git rebase <upstream>
git rebase --continue
git rebase --skip
git rebase --abort
```

UI 必须显示：当前分支、目标 upstream/onto、正在重放的 commit（可得时）、当前冲突数、Continue/Skip/Abort。

危险点：Rebase 中 ours/theirs 的含义容易与用户直觉反向。UI 不只写 Ours/Theirs，应提供 `Current checked-out state` 与 `Commit being replayed` 的人类解释。

### Cherry-pick

支持多 commit 时要展示执行顺序；发生冲突后操作状态保留当前 index；Continue/Abort 应明确作用于 sequencer；Skip 用于跳过当前冲突提交，不是“忽略文件”。

### Revert

Revert 创建反向提交，不等于 Reset。需要展示将 revert 的 commit 和生成新 commit 的预期；冲突则走统一 Merge Tool。

### Reset

区分 `--soft`、`--mixed`、`--hard`：
- Soft：移动 HEAD，保留 index 与 working tree；
- Mixed：移动 HEAD，重置 index，保留 working tree；
- Hard：重置 index 与工作树，可能丢失未提交内容。

默认只提供 Soft/Mixed；Hard 放到 Advanced，并做不可逆变更确认和受影响文件列表。

## 9. Conflict 模型与解决流程

### 9.1 冲突数据

读取 `git status --porcelain=v2 -z` 中 unmerged 项，必要时使用 `git ls-files -u -z` 获取 stage 1/2/3 blob/path/mode。

```ts
interface ConflictEntry {
  path: string;
  base?: BlobRef;       // stage 1
  ours?: BlobRef;       // stage 2
  theirs?: BlobRef;     // stage 3
  workingTreeUri: Uri;
  operation: 'merge'|'rebase'|'cherry-pick'|'revert'|'unknown';
}
```

不保证每种冲突都有 base/ours/theirs 三者；add/add、delete/modify 等要按缺失 stage 设计 UI。

### 9.2 文件解决

1. 用户打开冲突文件；
2. 提供三方 Merge Editor（VS Code 可支持原生 Merge Editor 的场景优先使用）；
3. 结果写入工作树；
4. 用户保存后重新扫描该 path；
5. 用户标记为 resolved/Stage；
6. `git add -- path` 将冲突结果写入 index；
7. 重新检测所有 unmerged entries；
8. 全部完成后启用 Continue。

注意：文本文件冲突标记被删掉并不等于 Git 冲突已解决；Git 仍需 index entries 从 unmerged stages 变为普通 stage 0。

## 10. Branch 与 Ref 操作

Git refs 不是文件树节点，不要混用 branch name 和 commit hash。

- Local branch：`refs/heads/*`；
- Remote tracking branch：`refs/remotes/<remote>/*`；
- Tag：`refs/tags/*`；
- HEAD：符号引用或 detached hash；
- Upstream：branch config 中的 remote/merge tracking 信息。

建议用 `for-each-ref` 读取 refs、upstream、author/committer date、object id 等；用 `symbolic-ref` 和 `rev-parse` 识别 HEAD；避免自行读取 `.git/refs`，因为 refs 可能打包在 packed-refs，或使用 reftable 后端。

## 11. Log 查询与图数据

提交列表可由 `git log` 提供；图布局可自行计算或调用支持 graph 输出的 Git 命令。但**不能把 `git log --graph` 的可视化 ASCII 当成稳定机器协议**。推荐：

- 以 commit hash、parents、refs、author、date、subject 作为基本记录；
- 用拓扑关系构建 DAG；
- 前端布局算法计算 lane / node / edge；
- 查询支持 branch/path/range/author/grep/max-count；
- 大仓库分页读取，增量加载父提交；
- 用户过滤器与加载游标都作为状态保存；
- selected commit 加载 changes/diff 独立于图数据分页。

IDEA MainFrame 的异步 changes tree 是重要参考：Log 主列表与选中 commit 的变更文件不需要同一时刻全部同步加载。

## 12. 文件历史与 blame

- `git log --follow -- path` 可用于跨 rename 尝试跟随文件历史，但其能力有限；
- `git blame` 适合行级责任追踪；
- `git log -L` 对函数/行范围历史的支持依赖语言/函数匹配规则；
- 对二进制文件通常只能显示版本/commit 元信息；
- 文件删除后应允许从历史版本查看与恢复。

## 13. Shelf / Stash 业务流程

### Stash

创建前展示选项：
- include staged?（默认按 Git 语义）；
- include untracked?；
- message；
- keep index（若提供）；
- selected file/hunk（高级）。

Apply vs Pop 必须区分：Apply 保留 stash；Pop 应用成功后删除 stash，但若发生冲突，Git 可能保留 stash 项，插件必须重新刷新 `stash list` 结果。

### Shelf

Shelf 是插件自己的 patch 存储。建议 metadata 至少含：
- id、title、createdAt、sourceRepository、sourceBranch；
- includedPaths、baseCommit、patch file、binary assets（如果支持）；
- patch format version；
- user note。

Shelf 应使用原子写入与版本化目录；Apply 前做 preflight；失败不得删除原 patch；支持 Export Patch。

## 14. Git Worktree 生命周期

```text
Main Worktree
  ├─ git worktree add <path> <branch>
  ├─ New Worktree model -> openFolder(path)
  ├─ linked repository state refresh
  ├─ lock/unlock (optional)
  ├─ remove (worktree clean / force option)
  └─ prune stale metadata
```

关键点：
- worktree 的 `.git` 是文件，指向 common Git dir 下的 worktrees 管理区；
- branch 通常不能同时 checkout 在两个 worktree；
- worktree 目录可能被外部删除，需识别 prunable；
- remove worktree 默认不删除用户工作目录中未提交内容；force remove 需警告；
- 每个 worktree 应独立打开自己的 VS Code workspace window。

## 15. 并发、刷新与外部命令

### 并发锁

- 每个 common Git directory 建立 mutation queue；
- 会修改 refs/index/operation metadata 的命令进入串行队列；
- 查询命令可以并行，但限制并发数；
- 一个 repo 中正在 rebase 时，禁止启动 merge/pull/reset 等互斥操作；
- 取消命令必须明确取消的是子进程，不等于回滚已写入的 Git 状态。

### 刷新策略

触发：文件系统 watcher、Git 元数据变化、命令完成、窗口聚焦、手动 Refresh、短时间轮询（作为 fallback）。

- 防抖聚合事件；
- refresh 生成新的 immutable snapshot；
- UI 只订阅快照，不直接解析 Git 命令 stdout；
- 过期查询结果通过 generation id 丢弃；
- operation 前后都刷新；
- 文件 watcher 不是权威状态源，必须定期以 Git status 校准。

