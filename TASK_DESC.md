# AI Agent 启动任务：为 VS Code 移植 IntelliJ IDEA 风格的 Git GUI

> **任务性质：** 软件工程实施任务，不是只写方案或做 UI 原型。  
> **目标产物：** 一个可运行、可测试、可打包的 VS Code Extension。  
> **产品定位：** 把 IntelliJ IDEA 的 Git 工作流和交互体验移植到 VS Code，同时尊重 VS Code 原生工作台、SCM 和编辑器机制。  
> **研究基线：** 本目录 `research/` 中的 Rebased / IntelliJ IDEA Git 调研报告。报告日期和引用版本见报告正文；实现时必须重新核对当前依赖 API 与目标 IDE 行为。

---

## 1. 给 Agent 的任务描述

你是一名负责 VS Code 扩展的资深 TypeScript 工程师、Git 专家和 UI 工程师。请基于本仓库中的调研报告，设计并逐步实现一个 **IDEA 风格 Git GUI 扩展**。

最终目标不是简单增加一个 Git Graph，而是让 VS Code 用户获得接近 IntelliJ IDEA Git 工具窗口的工作流体验，至少覆盖：

- Local Changes / Commit 工作台：查看变更、Stage / Unstage、Discard、提交消息、Amend、Commit and Push。
- Git Log 工作台：提交 DAG 图、分支/标签、过滤、提交详情、变更文件树、Diff 预览。
- Branch / Remote 工作流：分支创建、切换、合并、变基、删除、Fetch、Pull、Push、上游设置。
- Git 操作状态：Merge / Rebase / Cherry-pick / Revert 发生冲突后的状态识别、冲突列表、Continue / Skip / Abort。
- Stash / Shelf / Changelist：明确区分 Git 原生能力和插件自有元数据，不得把它们混为一谈。
- Worktree：列出、创建、打开和删除 worktree，并正确处理每个 worktree 独立的 HEAD、index 与工作目录。
- 文件历史、Blame、提交间比较及常用上下文菜单。

不要尝试一次性实现所有功能。先建立可靠架构和真实 Git 仓库测试，再按阶段交付。

## 2. 必读材料与研究使用规则

开始编码前，必须阅读：

1. `AGENTS.md`：项目长期工程规范和 Git 安全规则。
2. `research/README.md`：调研报告导航。
3. `research/00-研究范围与源码阅读地图.md`：理解 `detachhead/rebased` 的定位和源码阅读范围。
4. `research/01-IDEA-Git界面与交互规格.md`：界面结构与交互。
5. `research/02-Git领域模型与核心业务流程.md`：Repository、Index、Working Tree、Changelist、Shelf 和操作状态。
6. `research/03-源码架构拆解与VS-Code-API映射.md`：Git4Idea / IntelliJ VCS 与 VS Code API 的职责映射。
7. `research/04-VS-Code插件详细技术设计.md`：推荐架构、数据模型、Webview 通信、缓存与 Git Log 图。
8. `research/05-移植边界风险开发路线与验收.md`：平台局限、风险、阶段计划和测试矩阵。
9. `research/06-源码阅读记录与参考资料.md`：源码入口和参考资料。

**使用这些材料时必须遵守：**

- 报告是设计输入，不是不可质疑的实现真理。遇到 VS Code API、Git CLI、IntelliJ IDEA 或 Rebased 行为相关的事实，必须通过当前项目安装的类型定义、官方文档、源码或可重复实验核对。
- 区分三种内容：`已由源码/官方 API 确认`、`产品观察`、`本项目移植建议`。不要把建议写成上游源码已经实现的事实。
- `detachhead/rebased` 是基于 IntelliJ Platform 的 Git 客户端发行版，不等于一套独立、可直接搬到 VS Code 的 Git GUI 源码。研究重点是 Git4Idea 和 IntelliJ VCS 平台的职责与行为。
- 以复刻公开可观察的行为和交互语义为主；除非许可证审查通过且确有必要，不直接复制 JetBrains 源码、图标、文案或品牌资产。
- 如报告所引用的版本与当前运行版本不一致，优先以仓库锁定的 VS Code Engine、Git 版本和可核实的 IDEA 行为为准，并记录差异。

## 3. 开工前的仓库审查

在修改文件之前，先完成以下检查并在最终进展中汇报：

1. 查看仓库根目录、现有 `AGENTS.md`、`README`、`package.json`、锁文件、构建/测试配置和源码目录。
2. 执行 `git status --short --branch`，记录当前分支和工作区状态。不得覆盖或清理用户已有修改。
3. 检查是否已存在 VS Code Extension 项目、是否已有 Git 封装、UI 框架、测试设施或历史实现。
4. 识别项目使用的包管理器，只使用现有锁文件对应的包管理器；不要无故迁移 npm / pnpm / yarn / bun。
5. 读取当前 `vscode` 类型版本与本机 Git CLI 文档。不能凭报告中的示例自行臆造接口或命令参数。
6. 用 `git --version` 检查测试环境，并确认本机 Git 可用。
7. 对空仓库或没有现存实现的情况，采用本文件给出的默认技术路线，不要因为缺少产品细节而停在提问阶段。

完成审查后，先输出一份短的实施计划和仓库现状摘要，再继续实现第一阶段。不要只交付计划。

## 4. 产品和架构决策（默认约束）

### 4.1 产品定位

- 将本扩展定位为 VS Code 原生 Git 的增强工作台，不是替代 Git 本身，也不是另一个独立 SCM 实现。
- 不注册重复的 SCM Provider；新增 IDEA 风格 Commit、Log、Branches、Worktrees、Stashes/Shelf 工作区。
- UI 复刻 IDEA 的信息架构和操作流，不要机械复制 IntelliJ Swing 组件或强行把整个 VS Code 变成 JetBrains IDE。
- 项目暂用中性名称，例如 `Git Workbench` / `Git Workflow`。不要在插件名称、图标和商店说明中暗示 JetBrains 官方出品；正式命名前检查商标冲突。

### 4.2 技术默认值

- 语言：TypeScript，严格类型检查。
- 扩展宿主：VS Code Extension Host。
- Git 集成：只通过 Git CLI（统一 `GitRunner`）；启动时检测 Git 可执行文件与版本，并提供清晰的缺失提示。
- Git CLI：仅用于 API 未覆盖的高级操作、机器可读查询或需要更细控制的场景。所有命令必须通过统一 `GitRunner`。
- UI：优先使用 VS Code 原生 TreeView、QuickPick、InputBox、StatusBar、Notification、Diff Editor、Merge Editor；Git Log DAG、Commit 工作台等复杂多栏界面使用 Webview。
- Webview 技术栈沿用仓库已有方案；若项目为空，选用团队最小依赖、可测试、易打包的方案，不为 UI 引入过重框架。
- 数据：Git 是 Repository / HEAD / refs / index / working tree / conflict 的权威数据源。插件只持久化 Git 本身没有的用户体验元数据，例如 Changelist 分组、Shelf 索引和 UI 布局。

### 4.3 不能混淆的领域概念

- `Index / Staging Area` 是 Git 原生概念。
- `Changelist` 是 IDE 对工作区文件变化的逻辑分组，不等于 Git index，也不应悄悄运行 `git add`。
- `Stash` 是 Git 原生对象。
- `Shelf` 是插件管理的 patch/快照概念，不等于 stash。
- `Worktree` 是 Git 原生的独立工作目录，拥有独立 HEAD 和 index，并可能共享 common Git directory。
- `Merge / Rebase / Cherry-pick / Revert` 是具有持续状态的多阶段操作，不是一次命令成功/失败就结束的普通动作。

## 5. 第一阶段必须交付的纵向切片（不要先铺满所有页面）

第一阶段目标是完成从仓库发现到 Git Log 选中提交、再到文件 Diff 的完整真实工作流。

### 5.1 基础设施

- 建立清晰的模块边界：`domain`、`git`、`application`、`ui`、`webview`、`test`。
- 增加 Git CLI bootstrap、仓库注册/发现、Repository Snapshot、状态刷新协调器。
- 为每个仓库建立稳定 ID；正确区分 worktree 的 `gitDir` 与 `commonGitDir`，不可只以工作目录字符串识别仓库。
- Git 不可用时显示可操作错误；清楚区分已检测到的 Git 能力与降级能力。

### 5.2 Git Log MVP

- 能选择当前仓库（多仓库 workspace 下可切换）。
- 能分页加载提交，避免一次性加载完整历史。
- 展示基本 DAG、提交信息、作者、时间、分支/标签装饰。
- 支持基础文本过滤和分支范围过滤；过滤变化时取消过期请求。
- 选中 commit 后异步加载提交详情和文件变化列表。
- 选中变更文件时可打开 VS Code 原生 Diff Editor，支持比较 commit 与 parent / working tree。
- 对 merge commit 正确处理多个 parent；MVP 可先选择第一 parent 作为默认 Diff 基准，但 UI 必须允许用户切换 parent 或明确说明默认策略。
- 选中 commit、选择文件和过滤状态必须基于 commit hash/path 等稳定 ID，而不是列表数组下标。

### 5.3 必须提供的自动化测试

- Parser / domain 单元测试。
- DAG layout 的普通线性历史、双分支 merge、多个 parent、标签和过滤场景。
- 使用临时真实 Git 仓库做最小集成测试：init、commit、branch、merge、rename、delete、untracked。
- 手动验证：用户从外部 Terminal 执行 commit/checkout 后，扩展可以刷新并正确反映状态。

### 5.4 第一阶段验收

- `npm` / 当前仓库包管理器的 build、lint、typecheck、test 通过（具体脚本以项目配置为准）。
- 在 VS Code Extension Development Host 中可运行。
- 打开一个有分支和 merge commit 的真实仓库，Git Log 可正常加载、滚动分页、过滤和选择。
- 选中 commit 后可显示文件清单和内容 Diff。
- 大仓库不会因为全量 Log、全量 diff 或每次 status event 触发重复刷新而明显卡顿。
- 没有凭空伪造的测试结果、接口或功能声明。

## 6. 后续功能路线（按依赖逐步交付）

### Phase 2：Commit 工作台

- Index / Working Tree / Untracked / Conflicts 分组。
- Stage / Unstage / Discard；文件级操作先于 hunk 级操作。
- Commit message、历史、模板、Amend、Sign-off、Commit and Push。
- 提交前检查 Provider 接口。
- 明确 staged 范围，保证不会提交用户未选择的文件。

### Phase 3：Branches / Remotes

- 本地/远程分支树、标签、upstream、ahead/behind。
- Create / Checkout / Rename / Delete、Merge / Rebase、Fetch / Pull / Push。
- 删除未合并分支和 force push 使用额外保护。
- 默认不自动 stash，不自动改写用户配置。

### Phase 4：冲突与高级历史操作

- 识别并展示 Merge / Rebase / Cherry-pick / Revert 状态。
- Conflicts Tree、Open in Merge Editor、Stage resolved、Continue / Skip / Abort。
- File History、Blame、Compare Commits。
- Interactive Rebase 初版：pick/reword/edit/squash/fixup/drop，处理 todo list、进度、冲突和恢复。

### Phase 5：Changelist / Shelf / Worktree

- Changelist 自有元数据、文件分组与重命名迁移。
- Shelf 文本 patch 的创建/预览/应用/删除，应用失败时必须保留 Shelf。
- Stash 独立管理。
- Worktree 创建、列表、打开到新窗口、删除及 dirty 检查。
- 多窗口元数据冲突解决。

### Phase 6：完善体验

- IDEA 风格快捷键（可配置，避免覆盖 VS Code 默认快捷键）。
- Context Menu、状态栏、工具栏、设置与布局持久化。
- 诊断面板、日志脱敏、性能与可访问性。
- 可选 GitHub/GitLab 集成，不把远程托管平台功能耦合进本地 Git 核心。

## 7. 每个 Git 写操作的统一流程

任何修改仓库状态的动作都必须执行以下流程：

1. 校验当前 Repository ID 对应的实际仓库仍存在。
2. 校验目标引用、路径、操作状态和 Git capability。
3. 执行 preflight，获取会受影响的文件/refs；必要时询问用户。
4. 通过 per-commonGitDir mutation queue 串行执行写操作。
5. 记录结构化结果：command kind、repo ID、耗时、exit code、错误分类；不得默认记录凭据、remote URL 密码、文件内容或完整提交消息。
6. 操作后从 Git CLI / Git 元数据重新读取状态，不以命令成功输出直接推导最终 UI 状态。
7. 处理成功、取消、失败和冲突四种结果；失败不得清除用户输入或插件元数据。
8. 刷新受影响的 Repository Snapshot，并更新相关视图。

## 8. 绝对禁止事项

- 禁止通过拼接 shell 字符串执行 Git 命令；使用进程参数数组。
- 禁止用 `git add -A` 代替用户选中的文件集合。
- 禁止默认执行 `reset --hard`、`clean -fd`、强制删除 worktree、force push。
- 禁止自动 stash 用户修改后不明确告知和恢复策略。
- 禁止把 Changelist 当作 Git index。
- 禁止在 commit 失败、hook 拒绝或网络失败后清空输入和 staged 状态。
- 禁止在 Webview 中直接运行 shell、读取任意路径或接受任意 Git 参数字符串。
- 禁止以换行切割可能包含特殊字符的 Git 路径；机器协议优先使用 `-z` / NUL 分隔。
- 禁止忽略用户现有工作区改动；禁止自动 reset、checkout 覆盖或清理项目文件。
- 禁止为“看起来像 IDEA”而复制 JetBrains 专有图标、品牌资产或无授权源码。
- 禁止宣称未执行的测试通过、未实现的功能已完成。

## 9. 每次提交给用户的进展格式

每次阶段性汇报必须包含：

- **已完成：** 具体文件、模块、可见行为。
- **验证：** 实际执行过的命令及结果；未执行的明确写未执行。
- **当前限制：** 已知缺口、API 兼容性和平台差异。
- **下一步：** 下一项可验证的小目标。

不要只说“已完成架构”或“功能基本实现”；用实际文件、测试和可运行行为证明。

## 10. 任务启动时第一条回复

请先简要说明：

1. 仓库当前技术栈和已有实现；
2. 你读过哪些调研文件；
3. 当前 Git CLI 适配策略；
4. 第一阶段准备新增/修改的文件；
5. 第一阶段验收命令和测试方案。

随后直接开始 Phase 0 和 Phase 1 的实施，不要等待用户再次确认。除非遇到会导致数据不可逆丢失、许可证无法满足或仓库本身无法构建的阻塞问题，否则优先自行做保守决策并记录 ADR。
