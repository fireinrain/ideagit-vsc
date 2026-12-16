# Usage

A walkthrough of the IdeaGit workbench. For architecture and limits see
`architecture.md` and `limitations.md`.

## Install

From a packaged VSIX:

```bash
code --install-extension ideagit-vscode-0.1.36.vsix
```

Or open this repository in VS Code and press `F5` to launch the Extension
Development Host.

Requirements: VS Code 1.146+ and Git on `PATH` (or `ideagit.git.executable`).

## First steps

1. Open a folder.
2. Click the **IdeaGit** icon in the Activity Bar.
3. With no repository yet, the Repositories view offers
   **Initialize Repository**, **Clone Repository** and **Open Folder**.
4. Open the Git Log from the view title, the status bar branch item, or
   `IdeaGit: Open Git Log` (`Cmd/Ctrl+Alt+Shift+G`).

## Views

| View | Purpose |
|---|---|
| Repositories | Detected repositories with HEAD/operation state; right-click for Log, Commit, Fetch, Pull, Push, Refresh |
| Branches | Local/remote/tag tree; create, checkout, rename, delete, merge, rebase, upstream, PR page |
| Commit | Staged/unstaged/untracked/conflict groups, diff and line selection, commit box |
| Stashes | Git stash list, expandable into files; create, preview, apply, pop, drop |
| Worktrees | Linked worktrees; create, open, lock/unlock, prune, remove |
| Changelists | IDEA-style metadata grouping of changed files |
| Shelves | Plugin-managed patch snapshots, independent of Git stash |
| Git Log (panel) | Commit graph, filters, details, changed files and diff |

## Workflows

### Inspect history

The Git Log opens in the bottom panel. Click a commit to load details; the first
parent is the default diff base and a merge commit offers a parent switcher.
Filters: message, author, branch, path, range, dates, regex, first-parent and
topological order. Active filters appear as removable chips.

Right-click a commit for: copy hash, checkout revision, create branch/tag,
interactive rebase, reset here (soft/mixed; hard needs typing `RESET`), compare
with the working tree, or open it on the hosting platform.

### Commit

The Commit view groups changes and virtualizes long lists.

- Click a file to preview its diff; click a hunk or individual diff lines and
  use the hunk button to stage/unstage exactly that selection.
- File rows offer Stage/Unstage/Discard (discard always asks; conflicts are
  never discarded).
- Write a message and press Commit (index only) or Commit and Push. Optional:
  Amend, Sign-off, Sign (`-S`), author override, changelist scope.
- A changelist scope blocks the commit when other staged files are outside it.
- Commit checks run first; failures block, warnings ask.
- History and `commit.template` help fill the message.

### Branches, remotes and operations

- Branches: create, checkout (remote branches become tracking branches),
  rename, delete (current/worktree/merged checks), merge, rebase, set/unset
  upstream, open the PR page.
- Fetch / Pull / Push are available per repository and for all repositories.
  Pull requires an explicit strategy; nothing is ever force-pushed or
  auto-stashed.
- Merge/rebase conflicts keep Git's operation state. Use Continue, Skip or
  Abort, or resolve files in the Commit view.

### Conflicts

Conflicted files appear in the Commit view with:

- **Merge**: open the native VS Code Merge Editor;
- **Take…**: take stage 2 (ours) or stage 3 (theirs), with labels that explain
  the meaning for merge vs rebase;
- **Resolve**: stage the file only after Git confirms unmerged entries are gone.

Use the view title arrows to jump between conflicts.

### Stashes and shelves

- Stash: Git-native. Create from all or selected files, preview, apply (keeps),
  pop, drop. Conflicts are listed and can open the Merge Editor.
- Shelf: plugin-managed patch in global storage. Create from tracked changes,
  preview/apply the whole shelf or one file, assign restored files to a
  changelist, export/import `.patch`, delete. The shelf is kept on apply,
  including when a 3-way fallback is needed.

### Changelists and worktrees

- Changelists are metadata only (never `git add`). Create/rename/delete, set
  active, move files. Stored in a locked JSON shared by all windows.
- Worktrees: create from a new or existing branch, open in a new window,
  lock/unlock, prune stale metadata, remove only when clean and not open.

### File history, blame, compare

Right-click a file in Explorer/editor: Show File History (follows renames) and
Show Blame. Compare two revisions from the Branches context menu or the command
palette.

## Settings

| Setting | Default | Description |
|---|---|---|
| `ideagit.log.pageSize` | `50` | Commits per page |
| `ideagit.log.autoRefresh` | `true` | Reload the Log when HEAD changes |
| `ideagit.git.executable` | `""` | Git executable (empty = `git` from PATH) |
| `ideagit.fetch.prune` | `false` | Prune deleted remote-tracking branches on fetch |
| `ideagit.issue.pattern` | `""` | Regex for issue keys in commit messages |
| `ideagit.issue.urlTemplate` | `""` | Issue URL template (`$1`, `$2`, …) |

Settings are read at activation except issue links, which are read per use;
changing `pageSize` or the executable requires a window reload.

## Keybindings

| Command | Windows/Linux | macOS |
|---|---|---|
| Open Git Log | `Ctrl+Alt+Shift+G` | `Cmd+Alt+Shift+G` |
| Open Commit Workbench | `Ctrl+Alt+Shift+C` | `Cmd+Alt+Shift+C` |

Everything else is in the Command Palette under `IdeaGit:`.

## Diagnostics

`IdeaGit: Show Diagnostics` prints versions, repository layout, HEAD/operation
state and the recent Git command history with commit messages, search filters
and remote URLs redacted. `IdeaGit: Export Diagnostics` saves the same report.

## Testing against a real remote

The shared test remote is <https://github.com/fireinrain/ideagit-vsc-test.git>.
An opt-in integration test pushes a unique branch, verifies it, fetches it back
and deletes it:

```bash
IDEAGIT_LIVE_REMOTE=1 npm test -- liveRemote
```

`IDEAGIT_TEST_REMOTE` and `IDEAGIT_TEST_PROXY` override the URL and proxy.

## Troubleshooting

- **"IdeaGit requires Git"**: install Git or set `ideagit.git.executable`.
- **Fetch/push hangs or fails**: credentials come from your Git credential
  helper or SSH agent; IdeaGit never stores them. Network commands disable
  terminal prompts so they fail instead of hanging.
- **Panel does not toggle**: the status bar item toggles the whole bottom panel
  (VS Code has no public API to hide a single view).
- **No plugin icon in the status bar**: VS Code only renders text and codicons
  there, so a branch codicon is used.
- **A temporary `.git/index.lock` error while working in this repo**: another
  Git process (including a running VS Code instance) held the index; retry.
