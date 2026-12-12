# Limitations

Current milestone: Phase 1 (Git Log MVP). Items below are real gaps, not
planned work presented as done.

## Not implemented yet

- Commit workbench: grouped changes, file diff, file-level stage/unstage,
  hunk-level stage/unstage, discard, index-only commit, amend, sign-off,
  commit-and-push and commit checks are implemented; line-level staging
  remains (Phase 2).
- Commit checks: the built-in check validates message, staged files and
  conflicts. The provider API is exported for other extensions, but no
  language-specific providers (ESLint, gofmt, ...) are shipped.
- Branch/remote operations: create/checkout/rename/delete, merge/rebase and
  upstream set/unset are available for local branches. Fetch, Pull and Push are
  available; Push never forces and Pull always requires an explicit strategy.
- Conflict workflow: Continue / Abort / Skip are available (Skip for rebase,
  cherry-pick and revert), and conflicted files can be opened in the native
  Merge Editor or marked resolved. Richer conflict navigation remains
  (Phase 4).
- **Merge Editor entry point**: VS Code exposes it through the internal
  `_open.mergeEditor` command (verified against VS Code 1.149.0). If a future
  VS Code version changes it, the extension shows an error and the file can
  still be opened manually.
- Shelf: patches are stored under the extension's global storage and applied
  with `git apply` (working tree only). Apply is not a three-way merge and does
  not move files into a target changelist; the shelf is always kept.
- Interactive rebase is an initial version: pick/edit/squash/fixup/drop via
  prompts; reword and reordering (drag or explicit order) are not available.
  It requires a clean working tree and never auto-stashes.
- Hunk/line-level staging.
- A dedicated history view; history and blame currently open as a native diff
  / read-only document. Comparing two revisions is available as a file list
  plus per-file diff.

## Phase 1 limitations

- **No Source Control Provider integration**: the extension does not register a
  `SourceControl` provider and does not feed VS Code's native Source Control
  view. It has its own discovery, state and watchers.
- **Merge commit diff**: defaults to the first parent; other parents are
  selectable in the details pane.
- **Operation state**: detected from Git metadata (`MERGE_HEAD`,
  `CHERRY_PICK_HEAD`, `REVERT_HEAD`, rebase directories) plus unmerged index
  entries. Bisect is not modelled yet.
- **Text filter**: searches the commit message only (`git log --fixed-strings
  --grep`). Author and branch filters are available in the UI; path/date/regex
  filters are not surfaced yet.
- **Pagination**: uses `--skip`/`--max-count`. If history changes while the user
  is scrolling, a page can shift; the Log is reloaded on HEAD changes.
- **No virtual scrolling**: loaded rows are all in the DOM. Pages are small, but
  very long scroll sessions accumulate nodes.
- **Non-UTF-8 paths**: Git paths are byte sequences. The string-based VS Code
  API decodes them as UTF-8; repositories with non-UTF-8 path bytes may display
  incorrectly.
- **Settings are read at activation**: changing `ideagit.log.pageSize` or
  `ideagit.git.executable` requires a window reload.
- **Diff preview**: text preview is capped at 400k characters; binary files
  show a notice. "Open Diff" serves blob contents through a custom
  `TextDocumentContentProvider`.
- **Status bar icons**: `StatusBarItem` cannot render custom images, so the
  branch widget is text only.
- **Commit view conflicts**: a conflicted file has no stage-0 index entry, so
  "Open Diff" shows the working tree (with conflict markers) against an empty
  document for now; the native Merge Editor flow arrives with Phase 4.
- **Untracked diff**: produced with `git diff --no-index`, whose exit code 1
  ("files differ") is treated as success.
- **Remote operations**: force push and `fetch --prune` are not exposed. Pull
  requires an upstream and an explicitly chosen strategy (`--no-autostash` is
  always passed). Network commands use `GIT_TERMINAL_PROMPT=0`; credentials
  must come from the user's credential helper or SSH agent.

## Watching and external changes

- Git metadata (`commonGitDir`) is watched, so external Git commands that
  touch the index/refs are noticed.
- Working-tree edits made outside VS Code are not watched with a full-tree
  watcher (deliberately, for large-repository performance). They are picked up
  on window focus, manual refresh, or the next editor save/file event.
- A debounce of 200 ms aggregates bursts of change events.

## Platform differences vs IDEA

- VS Code has no unified Project/Module model; Changelists and Commit Checks
  must be modeled by the extension (see research/05).
- The Merge Editor is VS Code's native one; the extension cannot customize its
  internals like an IntelliJ action system.
- Opening another worktree normally means a new VS Code window.

## Testing gaps

- Unit and integration tests run against real Git repositories (parsers, CLI
  port, identity, worktrees, operations).
- The e2e smoke test runs in a real Extension Host and checks activation,
  command registration and opening the Log view. Individual webview
  interactions are not asserted automatically yet.
