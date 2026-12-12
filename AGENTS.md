# AGENTS.md — VS Code IDEA 风格 Git GUI 项目规范

本文件适用于整个仓库。子目录可以添加更具体的 `AGENTS.md`，但不得削弱本文列出的 Git 数据安全、命令执行安全和测试要求。

## 1. 项目目标

本项目是一个 VS Code Extension，目标是把 IntelliJ IDEA 的 Git 工作流移植到 VS Code：Commit / Local Changes、Git Log Graph、Branches、Remotes、Diff、Merge Conflict、Stash、Shelf、Changelist、Worktrees、File History 和常用 Git 操作。

产品必须是 **增强 VS Code 原生 Git 的工作台**：

- Git 集成只使用 Git CLI（统一 `GitRunner`）。
- 不与 VS Code 原生 SCM 重复注册 SourceControl Provider；本扩展提供独立的工作台视图。
- 复杂 Git Log / Commit UI 使用 Webview；常规菜单、树、提示、Diff 和 Merge 尽量使用原生 API。
- Git 是仓库状态的权威来源；插件自有数据只保存 Git 不具备的 UI/工作流元数据。
- 目标是复刻用户可观察的工作流，而不是复制 JetBrains 内部类或整个平台架构。
- 图标使用 https://intellij-icons.jetbrains.design/

详细产品目标、阶段计划与验收标准见根目录 `任务启动说明.md`。IDEA / Rebased 调研资料位于 `research/`；如果目录位置不同，先搜索仓库中的报告索引再继续。

## 2. 工作前必须执行

每个 Agent 开始任务前：

1. 阅读本文件以及当前任务相关的设计文档。
2. 查看仓库状态：`git status --short --branch`。
3. 查看当前分支、未提交变更、包管理器、锁文件和现有测试命令。
4. 阅读当前 `package.json`、`tsconfig`、lint/test/build 配置以及相关模块源码。
5. 查阅项目实际安装的 VS Code API 类型，以及本机 `git --version` 对应的 Git CLI 文档；不得依赖记忆臆造 API 或命令参数。
6. 先理解现有实现，再做最小必要变更；不允许无理由重写项目结构或替换技术栈。

如果仓库是空项目，按 `任务启动说明.md` 的默认架构开始。如果仓库已有实现，先适配现有架构，不要机械创建重复模块。

## 3. 技术和模块边界

### 3.1 语言和类型

- 使用 TypeScript。
- 优先开启 `strict`、`noImplicitAny`、`strictNullChecks` 等严格选项；如已有配置，不要随意降低。
- 领域对象使用明确的 discriminated union 表示状态，避免通过多个可选字段组合出非法状态。
- 对外部输入（Webview message、Git stdout、配置、路径）进行运行时校验，TypeScript 类型本身不等于运行时校验。

### 3.2 推荐模块职责

按仓库规模可以调整目录，但边界必须清楚：

- `domain/`：Repository、HEAD、Ref、Commit、FileChange、OperationState、Changelist 等纯模型和规则。
- `git/`：Git CLI Runner、Repository 端口、输出解析器、能力检测、错误分类。
- `application/`：Commit、Log、Branch、Remote、Conflict、Stash、Shelf、Worktree 等用例服务。
- `state/`：仓库注册、快照、刷新协调器、操作状态持久化。
- `ui/`：TreeView、QuickPick、StatusBar、Commands、Webview Controller。
- `webview/`：前端组件、Graph renderer、消息协议、主题与样式。
- `test/`：单元、集成、Extension Host 和真实 Git 仓库 fixture。

不要把 Git 命令、业务规则和 UI 回调混在 `extension.ts` 或 React 组件内。

### 3.3 依赖方向

推荐依赖方向：

```text
Webview / VS Code UI
        ↓ typed commands / application DTO
Application Services
        ↓ domain interfaces
Domain Models & Policies
        ↑ implemented by
Git CLI Adapter / Persistence
```

- Domain 不依赖 `vscode` API。
- Webview 不直接访问本机文件系统或执行 Git。
- Git Adapter 不依赖具体 Webview 组件。
- Application Service 负责操作流程、权限/安全校验和刷新协调。
- 不允许通过循环依赖共享状态。

## 4. Git 状态与领域语义

必须始终保持以下语义正确：

| 概念 | 类型 | 规则 |
|---|---|---|
| Repository | Git 原生 | 一个 workspace 可有多个 repo；需识别子模块和 worktree |
| HEAD | Git 原生 | attached、detached、unborn 三种状态都要考虑 |
| Index / Staging Area | Git 原生 | 描述 HEAD 到 index 的变化 |
| Working Tree | Git 原生 | 描述 index 到工作目录的变化 |
| Changelist | 插件元数据 | 工作区逻辑分组，不是 index，不自动 stage |
| Stash | Git 原生 | 以 Git stash 对象为准 |
| Shelf | 插件元数据/patch | 不等于 stash；Apply 失败不得删除 Shelf |
| Worktree | Git 原生 | 每个 worktree 有独立 root、gitDir、HEAD、index；可能共享 commonGitDir |
| Conflict | Git 原生状态 | 从 unmerged index / operation 元数据重新读取，不靠 UI 猜测 |

### 4.1 Repository 身份

- 不可仅使用工作目录路径作为仓库身份。
- 应同时区分 `rootUri`、`gitDir`、`commonGitDir`；需要时区分 submodule 和 linked worktree。
- 不要假设 `.git` 必然是目录：worktree / submodule 常通过 `.git` 文件指向真实 Git dir。
- 通过 Git CLI plumbing（如 `git rev-parse --show-toplevel --absolute-git-dir --git-common-dir`）获取事实。
- 所有写命令必须使用选定 Repository 的实际 root 作为 `cwd`。

### 4.2 文件状态

不要只用 `modified: boolean`。应保留 index 与 worktree 的差异，至少识别：added、modified、deleted、renamed、copied、untracked、ignored、conflicted。

- rename 要保留 old path 和 new path。
- Git path 是字节序列语义，显示层才转成字符串；不要用换行分割路径。
- 对机器解析优先使用 `-z` NUL 分隔格式。
- 文件 URI、Git 相对路径、系统绝对路径要明确区分并集中转换。
- 处理空格、tab、换行、Unicode、大小写敏感性和符号链接。

### 4.3 Git 操作状态机

Merge、Rebase、Cherry-pick、Revert、Bisect 和 Sequencer 都可能跨越多个命令、多个 VS Code 会话。

- 每次刷新从 Git 状态重新检测当前操作。
- UI 显示 Idle / Running / Conflicted / ReadyToContinue / Failed 等状态。
- Continue / Skip / Abort 只能在对应操作上下文出现。
- 用户解决冲突后，必须重新读取 index 和 status，确认 unmerged entries 消失，不能因为用户点击了“已解决”就直接清空冲突。
- Continue 失败或有新冲突时，保留原操作上下文和错误详情。
- 不要根据一次 Git 命令的退出码推断所有最终状态。

## 5. Git CLI 规则

### 5.1 Git CLI 是唯一集成方式

- 所有 Git 操作必须经由统一 `GitRunner`；仓库发现、状态、refs、log、diff、stage、commit、branch、fetch/pull/push、stash、merge/rebase、worktree 等能力都由 CLI 实现。
- Git 不可用或版本过低时显示清晰说明和恢复入口；不要崩溃或静默失败。
- 仓库发现使用 `git rev-parse`；状态使用 `git status --porcelain=v2 -z --branch`；refs 使用 `git for-each-ref`；日志使用稳定 `--format` 机器协议。
- 不使用 Git 的人类可读、随语言变化的输出作为机器协议。
- 每次写操作完成后重新读取统一状态快照，不根据命令输出推断最终 UI 状态。

### 5.2 GitRunner

所有 CLI 调用必须经由一个统一执行层，负责：

- 使用 `spawn(executable, args, options)` 或等价的参数数组形式；禁止拼接 shell 命令字符串。
- 明确 `cwd`、环境变量、编码、超时、取消信号和 stdin。
- 捕获 stdout、stderr、exit code、duration、cancelled。
- 支持二进制输出；不要假设 stdout 总是 UTF-8 文本。
- 机器解析格式与人类日志分开。
- 对并发写操作进行 per-commonGitDir 串行化；只读操作可有限并发。
- 错误分类不应只靠本地化 stderr 字符串；结合 exit code、Git operation state、status 和可验证元数据。
- 不记录 credential、SSH 密钥、remote URL 中的 token、文件内容或完整隐私数据。

### 5.3 命令执行限制

- 不允许将用户输入直接拼入命令参数表达式之外的 shell 文本。
- 路径参数使用 `--` 分隔选项和路径；需要时用 `--pathspec-from-file` / NUL 分隔方案。
- 使用 `git status --porcelain=v2 -z` 等稳定机器格式时，必须实现完整 parser 并添加 fixture。
- 不要以 `split('\n')` 解析文件名。
- 不通过解析 `git status` 人类可读输出管理状态。
- 不要自行修改 `.git` 内部文件；Git CLI/plumbing 是操作元数据的入口。

## 6. Git 写操作安全规范（最高优先级）

每个可能修改仓库的命令必须有 preflight 和 postflight。

### 6.1 必须确认或限制的高风险操作

| 操作 | 默认策略 |
|---|---|
| Stage / Unstage | 只操作用户明确选中的文件/hunk |
| Discard / Revert working tree changes | 显示目标文件/范围和将丢失的修改，需确认 |
| Checkout / Switch branch | 检查 dirty 状态；禁止悄悄覆盖；不自动 stash |
| Reset --soft / --mixed | 明示 HEAD/index/worktree 影响 |
| Reset --hard | 默认不暴露为一级操作；高级菜单 + 明确二次确认 |
| `git clean` | 默认不提供；如果未来提供，必须列出将删除路径并二次确认 |
| Delete branch | 检查是否未合并/是否当前分支，说明影响 |
| Force push | 默认关闭；仅提供明确高级入口，优先 `--force-with-lease` 并显示目标 ref |
| Drop stash | 显示 stash 项目并确认；不得自动 drop |
| Apply Shelf | 失败时保留 Shelf；冲突走统一冲突流程 |
| Remove worktree | 检查 dirty、untracked 和当前打开状态；默认禁止强制删除 |
| Rebase / Amend | 提示可能改写已发布历史；不自动触发 |

### 6.2 Commit 正确性

- MVP 先实现明确的 Git Staging Area 提交。
- Commit 必须只提交 index 中实际 staged 的内容。
- 如果产品后续提供 Changelist 提交，必须处理未选中的 staged 文件；不能直接 `git commit` 后宣称只提交所选 Changelist。
- 首选安全策略：提交前检测并阻止含非选中 staged 变更的提交，指导用户先 unstage；高级版本经过充分测试后才考虑临时 index。
- 不建议通过 stash 未选中改动再提交的方式模拟 Changelist commit。
- Hook / GPG / 签名 / pre-commit 失败时，保留 message 和 staged 状态。
- Amend 必须提示 commit hash 将变化，并提醒已推送提交属于历史重写。

### 6.3 自动 stash 禁止

任何 checkout、merge、rebase 等动作都不能默认替用户自动 stash。若提供“自动暂存并恢复”偏好，必须明确列出 stash 的内容、恢复失败处理、何时保留 stash，并由用户主动开启。

## 7. 并发、刷新与缓存

- 每个 repo 维护不可变 `RepositorySnapshot`，带 `generation` / `version`。
- 旧 generation 的异步结果不得覆盖新状态。
- status refresh 与 Log refresh 必须分离；文件变化不应触发全量 Log 重载。
- Git 写操作同一 `commonGitDir` 需要串行，避免共用 index/refs 的并发 mutation。
- 用户切换仓库/过滤条件后取消过期查询。
- Log 使用分页和虚拟滚动；commit detail、changed files、diff patch 分别懒加载和缓存。
- 以 commit hash、repo ID、path 作为稳定 key，不用列表 index 关联选择。
- 自行监听 Git 元数据变化（common dir 文件 watcher）、VS Code 文档/文件事件、窗口聚焦与手动刷新，并考虑外部 Terminal、其他 Git 客户端、其他窗口的操作。
- Webview 重建/刷新后能够从 Extension Host 重新取 snapshot，不依赖 Webview 自己保存权威状态。

## 8. Webview 与 UI 安全

- Webview 仅负责展示和收集用户意图；所有 Git 操作由 Extension Host 执行。
- 消息采用带版本的 discriminated union，例如 `{ version, requestId, type, repoId, payload }`。
- 对所有消息做运行时 schema 校验；未知版本、未知动作和非法枚举拒绝执行。
- `repoId` 必须从 Host 端注册表解析，Webview 不得提供任意 `cwd`。
- 文件路径必须确认属于选定仓库（对 worktree / submodule 例外做显式验证）。
- 不接受 Webview 传来的任意命令字符串或任意 args。
- 配置严格 CSP，使用 nonce，限制 `localResourceRoots`，禁止不必要的远程脚本。
- 对 commit message、branch name、文件名和远端返回文本进行 HTML escaping；禁止用 `innerHTML` 渲染未经转义的 Git 数据。
- 支持 Light / Dark / High Contrast；关键操作可键盘访问，焦点清楚，提供 aria label。
- 图标统一使用 IntelliJ Platform Icons（https://intellij-icons.jetbrains.design/），存放于 `resources/icons/`；暗色变体命名 `<name>_dark.svg`。
- 复制图标时保留 SVG 头部的许可证声明（多数为 Apache 2.0），并在 `resources/icons/README.md` 记录来源。
- VS Code 平台不支持自定义图片的位置（例如 `StatusBarItem`）使用文本或 codicon，并在 `docs/limitations.md` 说明。

## 9. UI/UX 约束

- 复刻 IDEA 的信息架构：Commit / Local Changes、Git Log、Branches、Diff/History、Shelf/Stash、Worktrees。
- 统一使用 VS Code 的主题变量和交互习惯，不硬编码浅色主题色值。
- 使用清楚的状态词：Staged、Unstaged、Untracked、Conflicted；不要把它们全部叫“Changes”。
- 对当前选择项和操作目标提供明显但不过度的视觉反馈。
- Log 主视图至少包括提交图/列表、过滤器、提交详情、变更文件和 Diff 预览的联动。
- 图表不能仅靠颜色区分分支；还应有文本/形状/选中态辅助。
- 空状态、加载状态、错误状态、取消状态和不可用状态都要设计，不只做成功路径。
- Webview 面板布局和 splitter 位置可以持久化，但不能将 Git 状态缓存作为事实来源。
- 原生 Git 操作应该能从上下文菜单或命令面板访问；重要操作提供快捷键但避免覆盖 VS Code 默认快捷键。

## 10. 测试规范

### 10.1 每个功能至少包含

- Domain / parser 单元测试。
- 正常路径测试。
- 错误、取消和冲突路径测试。
- 状态刷新测试。
- 对破坏性操作做安全回归测试。

### 10.2 真实 Git fixture 必须覆盖

- 无提交的 unborn repository、普通单分支。
- 多分支、merge commit、多 parent。
- rename、delete、copy、untracked、ignored。
- 特殊文件名：空格、Unicode、tab、换行。
- binary file、symlink、submodule。
- linked worktree 和 detached HEAD。
- shallow clone、多个 remote、无 upstream。
- merge conflict、rebase conflict、cherry-pick conflict。
- stash apply conflict。
- 空提交、签名提交（环境支持时）。

测试必须使用临时目录和真实 Git 命令创建仓库，不要只 mock Git 输出。

### 10.3 验证命令

以仓库实际脚本为准。至少在适当阶段运行：

```bash
npm run typecheck
npm run lint
npm test
npm run compile
npm run package
```

如果某个脚本不存在，不得伪报通过；说明缺失并使用仓库已有等价命令。测试前后检查 `git status`，不能把临时产物或 fixture 污染到源码目录。

## 11. 代码质量与变更纪律

- 优先小步、垂直切片交付；每个 PR/任务尽量对应一个可验证能力。
- 不为了“架构完整”提前创造大量没有使用者的抽象。
- 不允许大文件承载所有业务；也不要把每个简单函数拆成过度碎片。
- 对 Git CLI、parser、operation state、持久化格式和 Webview 协议写注释说明不直观的约束。
- 保持错误可定位：用户提示简洁，OutputChannel 保留必要诊断详情。
- 不吞异常；可以恢复的错误给出恢复动作。
- 新依赖必须说明必要性、体积、许可证和维护状态；能使用 VS Code 原生 API 时不要重复引入库。
- 更新依赖时同步更新锁文件；不无故升级所有依赖。
- 不覆盖用户改动、不格式化无关文件、不重写无关模块。
- 不要自动创建 Git commit、push 或 release，除非用户明确要求。

## 12. 文档和交付

每个阶段更新：

- `README.md`：用户能安装、运行、调试什么。
- `docs/architecture.md` 或 ADR：重要架构决策及原因。
- `docs/limitations.md`：VS Code 与 IDEA 不可等价部分、当前已知问题。
- 对用户可见的新功能，补命令列表、设置项和快捷键说明。

每次完成任务时，最终回复只报告：

1. 实际完成的功能和关键文件；
2. 实际运行的检查/测试及结果；
3. 未完成项、限制和风险；
4. 下一项最小可执行任务。

严禁把计划中的内容写成已完成内容。

## 13. 许可证与品牌

- 主要复刻行为、工作流、布局与交互语义，独立编写实现。
- 不宣称本扩展是 JetBrains / IntelliJ IDEA 官方产品或受其背书。
- 不把本地仓库内容、提交消息、remote 地址、认证信息上传到外部服务；任何遥测必须显式选择加入并默认关闭。
