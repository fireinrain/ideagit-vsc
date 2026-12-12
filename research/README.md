# Rebased / IntelliJ IDEA Git 工作流源码调研与 VS Code 复刻规格

> 研究基线：2026-12-11  
> 目标：以 `detachhead/rebased` 为入口，理解 IntelliJ IDEA Git 集成的真实架构与核心交互，并设计一款将 IDEA Git 工作流移植到 VS Code 的扩展。

## 文档导航

| 文档 | 内容 | 适合谁 |
|---|---|---|
| [00-研究范围、仓库定位与源码阅读地图](00-研究范围与源码阅读地图.md) | Rebased 是什么、源码证据边界、关键模块和阅读顺序 | 架构设计、源码阅读 |
| [01-IDEA Git 界面与交互规格](01-IDEA-Git界面与交互规格.md) | 工具窗口、Commit、Log、Branch、Diff、History、Shelf、Worktree 的布局与交互 | UI/UX、前端 |
| [02-Git 领域模型与核心业务流程](02-Git领域模型与核心业务流程.md) | Repository、Change、Changelist、Commit、Ref、操作状态机和业务流程 | 核心逻辑、Git 工程师 |
| [03-源码架构拆解与 VS Code API 映射](03-源码架构拆解与VS-Code-API映射.md) | Git4Idea、VCS Log、ChangeListManager、Git CLI 执行层与 VS Code API 对应关系 | 插件架构、后端 |
| [04-VS Code 插件详细技术设计](04-VS-Code插件详细技术设计.md) | 推荐架构、目录结构、数据类型、命令、消息协议、缓存和并发设计 | 实际实现 |
| [05-移植边界、风险、开发路线与验收](05-移植边界风险开发路线与验收.md) | 能力差异、不可等价项、规避方案、版本计划、测试矩阵 | 项目负责人、测试 |
| [06-源码阅读记录与参考资料](06-源码阅读记录与参考资料.md) | 阅读过的源码入口、关键实现观察、官方文档及依据 | 复核与继续深入 |

## 最重要的结论

1. **Rebased 不是一个独立从零实现的 Git 客户端。** 它是基于 IntelliJ Platform 的 IDE 发行版，官方 README 将其描述为保留 Git 集成、移除其他捆绑插件并做少量 UI 调整的 JetBrains Git 客户端重制版。因此，应阅读它背后的 `plugins/git4idea` 与 `platform/vcs-*`，而不是只寻找 Rebased 自己的几百行业务代码。
2. IDEA 的 Git GUI 不是一个面板。它依赖平台级 VCS 模型、ChangeList 管理、异步 Log 数据、图表、Diff/Merge、历史、后台任务和动作系统。VS Code 复刻时应按“领域模型 + Git 适配层 + 工作台 UI”设计。
3. VS Code 复刻应以 Git CLI 作为仓库状态来源：使用稳定机器格式（porcelain v2、for-each-ref、log --format）获取 Repository、HEAD、refs、index、working tree、conflict 等数据，并自行维护快照与刷新。
4. Changelist、Shelf、IDE Commit Checks、项目模型联动等功能依赖 JetBrains 平台抽象，不能直接照搬为 Git 命令；必须在 VS Code 扩展中设计独立模型或明确降级。

## 研究方法和边界

- 阅读了 Rebased 的公开仓库 README、发行定位和自定义行为说明。
- 阅读了 IntelliJ Community 中 Git4Idea 的 Git 工具代码、VCS Log 主视图实现、VCS ChangeList 管理 API，并对照 IntelliJ IDEA 2026.3 官方帮助文档。
- 对照 VS Code 官方 Source Control API、Webview 扩展指南与 Git CLI 文档。
- 当前执行环境无法解析 `github.com`，匿名 `git clone` 未能成功；因此本轮不是本地完整 checkout、IDEA 构建或运行时调试。源码审阅依据为 GitHub 可访问的具体源码文件与仓库页面。对于 Rebased Fork 与 JetBrains 上游之间的细微提交差异，应在真正开发前把 Rebased 当前 HEAD 固定下来，使用相同 SHA 对关键文件做一次 diff。
- 本报告对“源码能确认的实现”和“根据官方行为给出的移植建议”分别描述；建议部分不会伪装成 Rebased 已经实现的事实。

## 建议的项目定位

建议产品名暂用 `IdeaGit for VS Code`（正式发布前应检查商标与名称冲突）。它应是一个**增强 VS Code 原生 Git 的 IDE 风格工作流插件**，而非另做一个与 VS Code SCM 完全割裂的 Git 客户端：

- 原生 Source Control 继续作为轻量入口；
- 自定义 Commit / Log / Branch / Worktree 面板提供 IDEA 风格的高密度操作；
- 原生 Diff Editor / Merge Editor 尽量承担文件比较和冲突编辑；
- 所有 Git 写操作通过统一服务与任务队列执行；
- 用户可选择“原生 Git 状态模式”或“增强工作流模式”，避免重复显示两套互相竞争的状态。

