# 01. IntelliJ IDEA Git 界面与交互规格

> 本文依据 IntelliJ IDEA 2026.3 官方帮助文档和 VCS Log `MainFrame` 的公开实现观察。快捷键会受 Keymap / OS 影响，默认键位应允许用户自定义。

## 1. 产品级工作台布局

IDEA 的 Git 工作流是多个互相联动的视图，而不是一个“大 Git 页面”。VS Code 插件建议提供以下五个主要入口：

1. **Commit**：工作区变化、Changelists、提交消息与提交检查。
2. **Log**：提交图、分支过滤、提交详情、文件列表与 Diff 预览。
3. **Branches**：本地分支、远程分支、标签、Worktrees 和分支动作。
4. **Repositories**：多仓库项目、当前仓库、仓库状态与远程配置。
5. **Shelf / Stashes**：保存和恢复未完成工作。

VS Code Activity Bar 中建议只新增一个 `IdeaGit` 图标；其下组织 Tree Views；Log 以主编辑区 WebviewPanel 打开；Commit 可用侧边栏 View 或专属 WebviewView。不能为每一种动作都新建一个 View，避免界面碎片化。

## 2. Git Branch Widget（分支状态入口）

### 2.1 信息架构

IDEA 的 VCS Branch Widget 在窗口顶部显示当前分支，并提供分支切换入口。还会呈现 incoming/outgoing 变化计数（颜色可区分需要拉取和可推送状态）。点击后打开分支弹出菜单，分组展示本地分支、远程分支、标签等。

建议 VS Code 复刻：

- Status Bar：`⎇ feature/login`，多仓库时显示仓库标识。
- 可选显示 `↑3 ↓2`，但数据必须来自 upstream tracking 状态；未 fetch 的远端变化不可假装准确。
- 点击状态栏打开 QuickPick/TreeView 分支选择器。
- 顶部提供 Fetch、Pull、Push、Create Branch、Manage Worktrees。

### 2.2 分支选择器结构

```text
Branches
├─ Current: feature/login
├─ Local Branches
│  ├─ main                 (favorite)
│  ├─ develop
│  └─ feature/login        (HEAD)
├─ Remote Branches
│  ├─ origin/main
│  ├─ origin/develop
│  └─ upstream/main
├─ Tags
│  ├─ v1.8.0
│  └─ v1.7.0
└─ Worktrees
   ├─ /workspace/app       feature/login  [active]
   └─ /workspace/app-hotfix hotfix/urgent
```

### 2.3 分支操作及交互

| 操作 | 触发入口 | 对话框/确认 | 成功后动作 |
|---|---|---|---|
| Checkout | 选择分支 / 右键 | 若有未提交修改，显示风险与可选 stash/cancel | 刷新 HEAD、status、Log、工作区 |
| New Branch | Branch widget / 右键 | 输入名称、起点、是否立即 checkout | 创建 ref；按选项切换 |
| Checkout and Rebase onto Current | 远程/本地分支右键 | 展示源分支与目标分支，冲突风险提示 | rebase 并进入冲突/完成状态 |
| Compare with Current | 右键 | 无需额外确认 | 打开提交差异/文件变化 |
| Diff with Working Tree | 右键 | 无需额外确认 | 比较所选 ref 与当前工作树 |
| Rebase Current onto Selected | 右键 | 明确显示 `current -> selected`，要求确认 | 执行 rebase；冲突时进入冲突流程 |
| Merge Selected into Current | 右键 | 显示 merge 方向及当前工作区是否干净 | 执行 merge；冲突时进入冲突流程 |
| Pull with Rebase / Merge | 右键 | 允许选择策略 | fetch + integrate |
| Push | 右键 | upstream 不存在时提供设置 | 推送当前/所选分支 |
| Rename | 本地分支右键 | 校验命名、检查是否当前分支 | rename ref 并必要时更新 upstream |
| Delete | 右键 | 检查是否未合并、是否被 worktree 使用 | 删除本地/远程 ref；远程删除需二次确认 |
| New Worktree from Branch | 右键 | 目标目录、是否打开新窗口 | `git worktree add`，可打开新 VS Code 窗口 |

### 2.4 过滤和偏好

- Favorite：固定常用分支；默认把主分支标为 favorite 只是显示建议，不应自行更改仓库配置。
- Recent branches：记录最近使用分支，避免把“最近”误认为分支优先级。
- Group by directory：多仓库场景按仓库根目录分组。
- Show tags：可开关标签展示。
- Expand/collapse all：保留用户折叠状态。
- Single-click branch：建议默认单击仅选中/过滤，双击 Checkout；或者单击弹出明确动作菜单。避免误点击直接切换分支。

## 3. Commit Tool Window（提交工作台）

这是 IDEA Git 操作体验的核心，不应只做成一个 message textbox + Commit 按钮。

### 3.1 典型布局

```text
┌─ Commit ──────────────────────────────────────────────────────────┐
│ Repository: app ▼     Branch: feature/login      Refresh   ⋯     │
├─ Changes / Changelists ───────────────┬─ Diff Preview ────────────┤
│ ▾ Default Changelist                  │                           │
│   ☑ M src/auth.ts                     │  selected file diff       │
│   ☑ M src/login.vue                   │  inline / side-by-side    │
│ ▾ Refactor                            │                           │
│   ☐ M src/api.ts                      │                           │
│ ▾ Unversioned Files                   │                           │
│   ☑ ? tests/login.spec.ts             │                           │
│ ▾ Merge Conflicts (2)                 │                           │
│   ! src/router.ts                     │                           │
├───────────────────────────────────────┴───────────────────────────┤
│ Commit message                                                     │
│ feat(auth): add login flow                                         │
│                                                                     │
│ [Amend] [Sign-off] [GPG sign] [Run checks]                           │
│ [Commit] [Commit and Push ▼]                         [More options] │
└───────────────────────────────────────────────────────────────────┘
```

具体是左右还是上下布局可以随窗口宽度变化；信息分组、选中状态、Diff 联动、提交消息区必须保留。

### 3.2 Change 列表

文件节点应显示：

- Git 状态图标：Added、Modified、Deleted、Renamed、Copied、Untracked、Conflicted；
- 文件名及相对路径；
- 文件所属 Changelist；
- 勾选状态（将纳入此次 commit 的文件）；
- 变更统计（可选：`+12 -4`）；
- 多仓库下的 repository 标签或路径前缀。

交互：

- 单击文件：在 Diff Preview 展示它与 HEAD/index 的差异；
- 双击：打开 VS Code Diff Editor；
- 勾选文件：改变此次 commit 的选择集，不应默认为 stage，除非用户启用 Staging Area 模式；
- 拖动文件到另一个 Changelist：修改 IDE 本地分组，不等价于 `git add`；
- 右键：Open、Show History、Compare with HEAD、Move to Changelist、Revert、Stage/Unstage（按模式）、Add to Git、Ignore、Delete。

### 3.3 Changelists 模型

Changelist 是 IDE 管理的变更分组，Git 本身没有这个概念。用户可以将同一工作区的不同文件分组为：

- `Default`：默认活动列表；
- `Feature A`：一个功能任务；
- `Bugfix`：另一个修复任务；
- `Refactor`：重构任务。

每个文件在 changelist 模式中同一时刻只归属一个活动分组（冲突/忽略/未版本化等状态还需单独建模）。列表包含 `name`、`id`、`isDefault`、`isActive`、`fileUris`、`comment`（可选）等。

常见交互：

- New Changelist：输入名称，可选择激活；
- Set Active：设置当前输入/新变更默认进入哪个列表；
- Move to Another Changelist：通过菜单或拖拽移动文件；
- Delete Changelist：询问文件归属目标，不能静默丢失分组；
- Rename：仅改 IDE 元数据；
- Commit Selected：仅提交选中的文件；
- Commit Changelist：选中该分组全部文件。

### 3.4 Commit Message 区域

需求：

- 多行文本框，保持光标与草稿；
- 最近提交消息历史；
- 提交模板（读取 `commit.template`）；
- 可选 Conventional Commit 提示，不要硬编码规范；
- Amend Last Commit：把所选变更附加到最后一个本地提交，提示这会重写 commit；
- Sign-off：`git commit -s`；
- GPG/SSH 签名：尊重 Git 配置；
- Author override：显示作者姓名/email 覆盖项；
- Commit Hooks / Skip Hooks：默认执行 hook，跳过需显式操作并警告；
- Commit checks：扩展自带检查可插拔，如检查空消息、格式、测试命令等。

提交按钮应根据当前选择和状态变化：

| 状态 | 主按钮 | 说明 |
|---|---|---|
| 有选中文件、消息非空 | Commit | 正常可用 |
| 没有文件 | Disabled | 空提交可以作为高级动作 |
| 消息为空 | Disabled | 可在设置允许空消息，但默认禁止 |
| 正在 merge/rebase 冲突中 | Continue / Commit Merge / Continue Rebase 等上下文按钮 | 不应普通 commit 覆盖操作状态 |
| 正在执行 Git 命令 | Loading / Cancel（若安全可中断） | 禁止重复触发 |
| Commit 成功 | Commit 或 Commit and Push | 刷新 Log 和状态 |

### 3.5 Staging Area 模式与 Changelist 模式

必须显式区分两种模式：

**Changelist 模式**（IDEA 默认传统工作流）：
- 用户先按任务分组文件；
- 勾选文件表示本次 commit 的提交范围；
- 插件可以用临时 index 生成部分文件提交，但这比原生 staging 更复杂；
- 文件分组是插件私有元数据，不是 Git index 的 staged/unstaged。

**Staging Area 模式**：
- Changes 被分成 Staged / Unstaged / Untracked；
- `Stage` / `Unstage` 明确改变 Git index；
- Commit 默认提交 staged changes；
- 支持按 hunk/line 部分暂存；
- 更贴近 VS Code 原生 SCM 的 Git 状态模型。

建议第一版优先实现 Staging Area + Commit GUI；第二阶段实现独立 Changelists，避免在 MVP 同时复刻两套语义。

## 4. Git Log 工作台

### 4.1 IDEA 当前四个主要区域

官方文档明确描述 Git Log 包含四块：

1. **Branches Pane**：左侧，分支列表与分支动作/过滤；
2. **Commits Pane**：中间，提交图及提交列表；
3. **Changed Files Pane**：右侧上方，所选提交变更文件；
4. **Commit Details Pane**：右侧下方，作者、提交说明、提交时间、hash、父提交等。

此外，源码 `MainFrame` 显示还可以有编辑器 Diff Preview、异步变更树模型、可调节 splitter 和导航历史。

### 4.2 建议布局

```text
┌─ Git Log ──────────────────────────────────────────────────────────────────────┐
│ [Search commits...] [Branch ▼] [User ▼] [Date ▼] [Path ▼] [Refresh] [⋯]      │
├─ Branches ──────────┬─ Commits / Graph ─────────────────┬─ Changed Files ─────┤
│ Local               │ ●─── a1b2c3 feat: login           │ M src/auth.ts       │
│  main                │ │                                │ A tests/login.ts    │
│  develop             │ ●─── b4c5d6 fix: token             ├─────────────────────┤
│  feature/login       │  ╲                               │ Commit Details      │
│ Remote              │   ●─── e7f8g9 refactor             │ Hash / Author       │
│  origin/main         │                                   │ Date / Parents      │
│  origin/develop      │                                   │ Full message        │
│ Tags                │                                   │ Branch refs         │
└─────────────────────┴───────────────────────────────────┴─────────────────────┘
│ Diff Preview: selected file patch / side-by-side diff                            │
└────────────────────────────────────────────────────────────────────────────────┘
```

窄屏时允许把 Changed Files 与 Commit Details 合并为底部 Tab，Branches 可折叠；分隔器位置要持久化。

### 4.3 Branches Pane

显示：
- Local branches / Remote branches / Tags；
- 当前 HEAD；
- upstream tracking ref；
- favorite；
- 是否有未合并提交、ahead/behind（信息来源和更新时间必须标明）；
- worktree 占用标识。

操作：Checkout、New Branch、Delete、Rename、Compare、Diff with Working Tree、Merge、Rebase、Push/Pull、Fetch、New Worktree。

点击分支有两种语义：
- 过滤 Log：只显示该分支可达提交；
- 切换 HEAD：修改工作区分支。

这两个操作不能混淆。推荐单击只选中/过滤，右键或明确按钮才执行 Checkout。

### 4.4 Commit Graph

每条记录至少包含：

- full/short hash；
- subject；
- author 与 author date；
- committer 与 commit date（可不同）；
- parents；
- refs（local/remote/tag/HEAD）；
- graph lanes、节点、边；
- root repository；
- changed files summary。

显示规则建议：
- 当前 HEAD：明显标记；
- 本地 branch refs 与 remote refs 使用不同图标/色彩；
- Tag 独立 badge；
- 多仓库提交以仓库色条/标签区分；
- Author 与 Committer 不同时显示提示；
- merge commit 显示多个 parent 关系；
- 当前分支背景高亮必须保持低对比，不能影响 Diff 可读性。

图表行为：
- 单击一条提交：更新 Changed Files 与 Details；
- 双击：打开该 commit 的完整详情或打开 Diff；
- Enter：打开所选提交变更；
- Left/Right：在提交的 parent/child 关系中导航（遵循 graph selection，而不是仅 DOM 上下行）；
- Ctrl/Cmd+C：复制 hash；
- 右键：Checkout Revision、New Branch from Commit、Cherry-pick、Revert、Reset Current Branch Here、Create Tag、Copy Hash、Show Diff with Parent、Compare with Local。

### 4.5 过滤器

必需过滤器：
- 文本搜索：commit message、hash、作者；
- Branch filter：所有/指定分支/多分支；
- User/Author；
- Date range；
- Path：文件或目录历史；
- Commit range；
- Regex / Match case；
- Hide merge commits / first-parent；
- Topological vs commit-date order；
- Limit / pagination。

交互规则：
- 搜索输入防抖，输入期间显示“正在过滤”；
- 每个 Filter 为可移除 chip；
- Clear All 一键清空；
- 可保存常用过滤视图；
- 过滤条件改变时不要清除用户当前 repository 选择；
- 历史数据未加载完时，区分“无匹配提交”和“仍在加载”。

### 4.6 Changed Files 和 Commit Details

Changed Files：
- 按状态分组或按目录树显示；
- Renamed 文件显示旧路径 -> 新路径；
- 单击文件刷新 Diff Preview；
- 双击打开两个版本的 Diff；
- 支持文件路径复制、打开当前工作树文件、Show File History。

Commit Details：
- 完整 hash / short hash；
- Author、Committer；
- authored date、committed date；
- parents；
- refs；
- commit subject + body；
- 签名状态（若可验证）；
- 变更统计；
- `Copy Hash`、`Checkout`、`Cherry-pick`、`Revert`、`Create Branch` 等动作。

### 4.7 Diff Preview

- 默认选中提交的第一个变更文件；
- 选择其他文件时 Diff 立即更新；
- 文件仍在加载时保留最后一次选择请求；
- 遇到二进制文件显示不可文本比较说明；
- 大文件 Diff 支持取消、延迟加载；
- Diff 模式可选择 Unified / Side-by-side；
- 预览面板可固定到编辑器区，或使用 VS Code 原生 Diff Editor。

## 5. File History / Directory History / Line History

建议提供三个入口：

### 文件历史
- 从 Explorer 文件右键或 Log 的 Changed Files 打开；
- 显示该文件每次修改的 commit；
- 选择历史记录可查看该版本文件；
- Compare with Local：历史版本与当前工作树比较；
- Compare two revisions：选两条提交比较；
- Checkout Revision：把工作树该文件恢复为某版本（需确认，会覆盖当前文件内容）；
- Annotate/Blame：打开行级作者/提交信息。

### 目录历史
- 展示目录路径及重命名/移动相关历史（Git 对目录没有独立对象，实际按路径下文件变更查询）；
- 用户需要知道目录历史并非一个天然的 Git 目录实体。

### 行/选区历史
- 将当前行或选区作为 `git log -L` / blame 查询输入；
- 历史结果可能因语言、重命名、文件拆分等情况不完整；
- UI 必须说明这是按 Git 跟踪规则推导的历史，不保证语义级重构追踪。

## 6. Diff 与 Merge Conflict 工具

### 6.1 普通 Diff

主要比较类型：
- Working Tree vs Index；
- Index vs HEAD；
- Working Tree vs HEAD；
- Commit vs Parent；
- Commit A vs Commit B；
- Branch A vs Branch B；
- File revision vs Local。

要把比较对象明确显示在 Diff 标题栏，避免用户不清楚左/右版本代表什么。

### 6.2 冲突入口

冲突可由 Pull、Merge、Rebase、Cherry-pick、Unstash、Apply Patch 等触发。检测到冲突后：

- 顶部通知显示 operation 类型与冲突文件数；
- Commit/Changes 树内出现 Merge Conflicts 分组；
- 提供 Resolve Conflicts 与 Abort Operation；
- 冲突文件不可误认为普通 modified 文件；
- 用户关闭弹窗后冲突状态仍要在树里保留。

### 6.3 三方合并视图

```text
┌─ Merge Conflict: src/router.ts ───────────────────────────────────────┐
│ LEFT: Current / Ours       │ BASE (可选)       │ RIGHT: Incoming/Theirs │
│ read-only                  │ reference         │ read-only              │
│                             \/                  │                        │
│                           RESULT                                      │
│                           editable                                    │
├───────────────────────────────────────────────────────────────────────┤
│ [Accept Left] [Accept Right] [Apply Non-conflicting] [Next Conflict]  │
│ [Previous] [Mark Resolved] [Open in Merge Editor] [Abort Operation]  │
└───────────────────────────────────────────────────────────────────────┘
```

概念说明：Git merge stage 的 1/2/3 分别对应 base/ours/theirs（具体在 rebase 情况下 ours/theirs 的人类直觉可能与预期相反，界面应以 `Current` / `Incoming` 及实际 Git stage 映射为准，并展示操作上下文）。

交互：
- 左右 pane 默认只读；结果 pane 可编辑；
- 每个冲突块有 Accept Current / Accept Incoming / Accept Both（仅当适用）/ Edit Manually；
- 一键 Apply Non-conflicting Changes；
- 保存后仍不应自动认为已解决，需检查文件中的冲突标记/重新 `git status`；
- 标记解决后运行 `git add`（或等价 stage 操作）；
- 最后执行 Continue Merge/Rebase/Cherry-pick；
- Abort 必须确认并说明将终止当前操作。

## 7. Shelf / Stash 工作台

IDEA 对 Shelf 与 Stash 的概念区分：

- **Stash**：Git 原生对象，可在命令行或其他 Git 客户端使用；通常保存未提交工作树/索引状态。
- **Shelf**：IDEA 自己管理的 patch，不是 Git stash 对象；便于只保存选定文件/变更列表，IDEA 内部应用。

VS Code 复刻建议：

| 功能 | 建议底层实现 | 限制 |
|---|---|---|
| Stash All | `git stash push -u`（包含 untracked 是显式选项） | 忽略文件默认不包含 |
| Stash Selected | 临时 index / patch 方案 | 正确保留 staged 与 unstaged 较复杂 |
| Stash Pop / Apply | `git stash apply/pop` | 冲突需走通用冲突流程 |
| Stash Drop | `git stash drop` | 永久删除，确认 |
| Shelf selected files | 生成带元数据的 patch 包 | 不等价于 Git stash；二进制/重命名/权限变化处理复杂 |
| Unshelve to Changelist | patch 应用后映射到本地 changelist | Changelist 元数据不是 Git 内容 |

Shelf 列表应显示标题、创建时间、源分支、文件数、注释；详情区显示文件列表/Diff；操作 Apply、Apply and Keep、Delete、Rename、Export Patch。

## 8. Git Worktrees

IDEA 2026.3 官方文档已将 Worktrees 纳入正式 Git 工作流。Worktree 共享同一 Git common directory，但每个 worktree 有独立工作目录和独立 HEAD/index/worktree 状态。

列表建议显示：
- 工作目录路径；
- 关联分支或 detached HEAD；
- 主 worktree 标识；
- 当前 VS Code Window 正在使用的标识；
- locked / prunable 状态；
- 关联 PR/MR 标题（有 hosting 插件时）；
- 最近访问时间（本地元数据）。

操作：New Worktree、Open in New Window、Reveal in Explorer、Checkout Branch、Lock/Unlock、Remove、Prune。

重要：不能只在一个 VS Code workspace 中改变 `rootUri` 就声称完成 Worktree 切换；每个 worktree 是真实目录，通常应通过 `vscode.openFolder` 在新窗口打开，或用户手动把它加入 multi-root workspace。

## 9. 设置面板

建议分组：

- General：默认 Log 位置、默认视图、自动刷新、确认策略；
- Commit：默认 commit 模式、模板、消息历史、sign-off、GPG、commit checks；
- Changelists：启用、默认列表、文件归类行为；
- Log：排序方式、默认过滤器、显示 refs、显示 graph、默认预览；
- Branches：favorite、recent、group by repo、single click 行为；
- Diff/Merge：统一/并排、换行、空白字符、外部 Diff 工具；
- Worktrees：默认父目录、新建后是否打开窗口；
- Performance：最大 Log 数、文件列表延迟加载、缓存大小；
- Advanced：Git executable、trace、debug logging、命令超时。

## 10. 空状态、加载、错误状态

| 状态 | 应显示的内容 | 禁止行为 |
|---|---|---|
| 未检测到 Git | Git 不可用说明、配置路径与检查按钮 | 空白 UI |
| 当前目录非仓库 | `Initialize Repository` / `Open Repository` | 显示伪造的分支 |
| 新仓库无提交 | “No commits yet”，可初始化首提交 | Log 无限 loading |
| 正在刷新 | 轻量 spinner + 上次数据仍可见 | 清空全部 UI 导致闪烁 |
| Log 分页中 | 底部加载状态 | 主线程阻塞 |
| Diff 尚未返回 | 保留选择，显示 loading | 把上一个文件 diff 留着但标题更新 |
| Git 操作冲突 | Operation + Conflicted file list + Continue/Abort | 普通错误 toast 后丢失状态 |
| Auth/Network 错误 | 识别认证/远端/代理失败，显示 Git 输出摘要 | 插件保存用户 token/密码 |
| 仓库被外部命令更改 | 监听到变化后刷新，必要时提示 stale | 覆盖外部命令刚写入的状态 |
| 当前目录不可写 | 明确指出权限/路径 | 无限重试 |

