# Changelog

All notable changes to IdeaGit for VS Code. Newest first.

## [0.1.36] - 2026-12-16

### Added

- Shelf: a 3-way apply fallback (`git apply --3way`) after confirmation; the
  shelf is always kept.
- Stash entries expand into their changed files and can be previewed before
  applying.
- Changed Files menu: open the file at its revision, open file, show history,
  copy path and open on the hosting platform.

### Changed

- Webview styles are shared (`webview/shared/base.css`); total CSS dropped from
  1139 to 968 lines.
- Repository refresh no longer loops on its own Git commands: internal `.git`
  events are filtered and unchanged snapshots are not broadcast.

## [0.1.25] - 2026-12-16

### Changed

- Changelist metadata moved to a locked, versioned JSON document shared by all
  windows (atomic writes, stale-lock recovery, migration from `workspaceState`).

## [0.1.14] - 2026-12-15

### Added

- Full English/Simplified-Chinese localization: package contributions, both
  webviews and host notifications (`package.nls*.json`,
  `l10n/bundle.l10n.zh-cn.json`).
- Git capability detection with version-gated fallbacks (restore, pull
  autostash, stash pathspec).

## [0.1.0] - 2026-12-11

### Added

- Initial release of the Git CLI workbench: repository discovery and snapshots,
  Git Log in the bottom panel (DAG, paging, filters, details, diffs), commit
  workbench (staging, hunk/line staging, discard, commit/amend/sign-off/sign,
  commit checks), branches and remotes (fetch/pull/push, merge/rebase,
  continue/skip/abort), stash, shelf, changelists, worktrees, file
  history/blame and revision comparison.

Earlier 0.1.x patch releases contained incremental UI fixes (icons, layout,
button sizing) and the features listed above as they landed.
