# IdeaGit for VS Code

An IntelliJ IDEA-style Git workflow workbench for VS Code. It is powered
directly by the **Git CLI** and has no dependency on VS Code's built-in Git
extension API.

Status: the planned IDEA-style workflow surface is implemented (see
`checklist.txt`). Remaining items are polish and platform limits, documented in
`docs/limitations.md`. A walkthrough lives in `docs/usage.md`.

## What works today

- Discovers Git repositories from the workspace folders with `git rev-parse`.
- Stable repository identity based on the real `gitDir` and `commonGitDir`
  (linked worktrees and submodules are not mistaken for plain folders).
- `IdeaGit` activity bar view listing repositories, their HEAD and operation
  state.
- Status bar branch widget (text only; VS Code's status bar cannot render
  custom images).
- Git Log inside the **bottom panel** (the Terminal / Debug Console area):
  - repository selector;
  - branches pane (local, remote, tags) that filters the log on click;
  - paged commit loading (infinite scroll) with windowed virtual scrolling;
  - DAG graph lanes rendered as SVG;
  - branch/tag/remote/HEAD decorations;
  - message, author, branch, path, commit range, date-range and regex filters,
    first-parent and topological ordering, with removable chips and Clear All;
  - commit details, changed file list;
  - inline diff preview and "Open Diff" in the native diff editor;
  - first-parent default for merge commits, with a parent switcher;
  - commit context menu: copy hash, checkout revision (dirty preflight, no
    auto-stash), create branch, create tag, interactive rebase, reset current
    branch here (soft/mixed; hard requires typing RESET) and compare with local.
- Status refresh from Git metadata watchers, VS Code editor events, window
  focus and manual refresh. The Log reloads only when HEAD changes (or on
  demand).
- Commit workbench in the IdeaGit view container:
  - Staged / Unstaged / Untracked / Merge Conflicts groups with counts and
    windowed (virtualized) rendering;
  - collapsible groups, rename display, per-file diff preview;
  - stage / unstage a single file with a status preflight, and stage/unstage
    individual hunks or selected lines from the diff preview;
  - discard a file's changes (worktree, staged, or untracked deletion) after a
    clear confirmation; conflicts are never discarded;
  - commit message + Commit (index only; hook/signing failures keep the message
    and the index); an optional changelist scope blocks commits when staged
    files outside the selected changelist exist (no temporary index);
  - amend the last commit (with an explicit history-rewrite warning);
  - sign-off, optional GPG/SSH signing (-S) and an author override;
  - "Commit and Push";
  - commit message history and `commit.template` prefill;
  - commit checks run before committing (built-in index check; other extensions
    can register providers through the exported IdeaGit API);
  - open the selected change in the native diff editor.
- Fetch / Pull / Push:
  - fetch one or all remotes;
  - pull with an explicit strategy (merge / rebase / fast-forward only);
  - push the current branch, detecting upstream and confirming the target;
  - no force push, no automatic stash, no unrequested working-tree changes;
  - non-fast-forward pushes and pull conflicts are reported with guidance,
    never forced or silently discarded.
- Continue / Abort for an in-progress merge, rebase, cherry-pick or revert:
  Continue refuses while unmerged index entries remain and re-reads state
  afterwards; Abort asks for confirmation.
- Conflict files in the Commit view: open the native VS Code Merge Editor,
  "Mark Resolved" (the file is staged only after Git confirms that unmerged
  entries are gone), or take one side (stage 2/3) with operation-aware labels.
- Next / previous conflict navigation from the Commit view title (wraps
  around, opens each conflict in the Merge Editor).
- Branches view (native tree): local/remote/tag groups with HEAD, remote and
  ahead/behind markers; create, checkout (including remote branches as
  tracking branches), rename and delete local branches, merge into current,
  rebase current onto a selected branch, and set/unset upstream tracking.
  Checkout preflights dirty state and in-progress operations, delete refuses
  the current branch or one used by another worktree and asks before removing
  unmerged history. Merge/rebase conflicts keep Git's operation state and link
  to Continue / Skip / Abort. No automatic stash.
- Shelves view: save selected tracked changes as a plugin-managed patch
  (never a Git stash), preview or apply a whole shelf or a single file from it
  to a chosen changelist (always kept), export it as a .patch file, import a
  .patch file as a new shelf, and delete.
  Shelf data lives in the extension's global storage - not in your repository.
- Changelists view: create / rename / delete / set active changelists and move
  changed files between them. This is plugin metadata only - it never runs
  `git add` or changes the index. Assignments persist in workspace storage
  shared across windows (locked, versioned JSON) and follow Git renames.
- Worktrees view (native tree): list, create with a new or existing branch,
  open in a new window, lock/unlock, prune stale metadata, and remove only when
  clean and not open in the workspace.
- Stashes view (native tree): list (expandable into changed files), create
  (optional message, selected files, include untracked), preview, apply
  (whole stash or one file), pop and drop (drop asks first). A conflicting
  apply/pop keeps the stash, lists the conflicted files and can open the first
  one in the Merge Editor.
- File history and blame for a file (Explorer/editor context menu or the
  command palette): history follows renames and opens a revision ↔ working
  tree diff; blame opens a read-only line attribution view.
- Compare two revisions (branch/tag/HEAD): changed file list with rename
  detection and a per-file native diff.
- Interactive rebase: pick/edit/reword/squash/fixup/drop chosen through
  prompts, optional reordering with arrow buttons, executed with a fixed
  sequence editor; conflicts keep the rebase state and use Continue / Skip /
  Abort.
- Diagnostics: `IdeaGit: Show Diagnostics` (versions, repository layout, HEAD
  and operation state, recent Git commands with messages/filters/URLs redacted)
  and `IdeaGit: Export Diagnostics`.
- Draggable splitters in the Git Log (details width, diff height); sizes are
  persisted in `workspaceState`.
- IDEA-style default shortcuts for opening the Log and Commit views; they are
  normal VS Code keybindings and can be changed in Keyboard Shortcuts.
- Hosting links: open the repository or a commit on GitHub/GitLab/Bitbucket
  (or any host) from the remote URL, without an account. Credentials embedded
  in a remote URL are discarded.
- IntelliJ Platform icons for the UI (see `resources/icons/README.md`).

## Requirements

- VS Code 1.146 or newer.
- Git on `PATH` (or configured through `ideagit.git.executable`).

## Run and debug

```bash
npm install
npm run compile
```

Open this folder in VS Code and press `F5` to launch the Extension Development
Host. Open a folder containing a Git repository, then click the IdeaGit icon or
run `IdeaGit: Open Git Log`.

## Commands

| Command | Description |
|---|---|
| `IdeaGit: Open Git Log` | Focus the Git Log view in the bottom panel |
| `IdeaGit: Open Commit Workbench` | Focus the Commit view |
| `IdeaGit: Refresh Repository` | Re-read repository state and reload the Log |
| `IdeaGit: Fetch` | Fetch one or all remotes |
| `IdeaGit: Fetch All Repositories` | Fetch every repository in the workspace |
| `IdeaGit: Pull All Repositories` | Pull every repository that has an upstream |
| `IdeaGit: Push All Repositories` | Push every repository that has an upstream (never force) |
| `IdeaGit: Open Repository Page` | Open the remote's web page |
| `IdeaGit: Open Commit on Remote` | Open a commit's web page |
| `IdeaGit: Pull` | Pull the current branch with an explicit strategy |
| `IdeaGit: Push` | Push the current branch (never forced) |
| `IdeaGit: Continue Operation` | Continue a conflicted merge/rebase/cherry-pick/revert |
| `IdeaGit: Abort Operation` | Abort the in-progress operation after confirmation |
| `IdeaGit: Skip Operation` | Skip the current rebase/cherry-pick/revert step |
| `IdeaGit: Create Stash` | Stash tracked (optionally untracked) changes |
| `IdeaGit: New Worktree` | Create a worktree from a new or existing branch |
| `IdeaGit: New Changelist` | Create a metadata-only changelist |
| `IdeaGit: Shelf Changes` | Save selected changes as a shelf patch |
| `IdeaGit: New Branch` | Create a local branch (optionally checkout) |
| `IdeaGit: Compare Two Revisions` | Diff two refs file by file |
| `IdeaGit: Show Diagnostics` | Show sanitized diagnostics |
| `IdeaGit: Export Diagnostics` | Save diagnostics to a file |

## Settings

| Setting | Default | Description |
|---|---|---|
| `ideagit.log.pageSize` | `50` | Commits loaded per page |
| `ideagit.log.autoRefresh` | `true` | Reload the Log when HEAD changes |
| `ideagit.git.executable` | `""` | Git executable; empty means `git` from `PATH` |
| `ideagit.fetch.prune` | `false` | Prune deleted remote-tracking branches on fetch |
| `ideagit.issue.pattern` | `""` | Regex matching issue keys in commit messages |
| `ideagit.issue.urlTemplate` | `""` | URL template for issue links (`$1` = capture group) |

## Accessibility

- Webview controls carry `aria-label`s and are keyboard operable:
  commit/branch/file rows (`Enter`/`Space`), selectable diff lines
  (checkbox semantics), splitters (`Arrow` keys, `Shift` for larger steps),
  and the commit context menu (`Arrow` keys, `Escape`).
- Focus is always visible through VS Code's focus border.

## Keybindings

| Command | Windows / Linux | macOS |
|---|---|---|
| `IdeaGit: Open Git Log` | `Ctrl+Alt+Shift+G` | `Cmd+Alt+Shift+G` |
| `IdeaGit: Open Commit Workbench` | `Ctrl+Alt+Shift+C` | `Cmd+Alt+Shift+C` |

These avoid VS Code's default shortcuts and can be reconfigured.

## Localization

- Package contributions, both webviews (Git Log, Commit) and host messages
  are localized (English default, Simplified Chinese) through
  `package.nls.json` / `package.nls.zh-cn.json` and
  `l10n/bundle.l10n.zh-cn.json`.
- Native VS Code UI and Git's own output are outside the extension's control.
  A human review of the Chinese translations is tracked in `checklist.txt`.

## Development

```bash
npm run typecheck
npm run lint
npm test
npm run compile
npm run package
npm run test:e2e   # runs inside a real VS Code Extension Host
```

Tests use real temporary Git repositories for integration coverage; see
`docs/architecture.md` and `docs/limitations.md`.

Test remote repository for push/pull/fetch work:
<https://github.com/fireinrain/ideagit-vsc-test.git>

The shared remote is used by an opt-in test (it pushes a unique branch,
verifies it, fetches it back and deletes it in `finally`):

```bash
IDEAGIT_LIVE_REMOTE=1 npm test -- liveRemote
```

Optional environment: `IDEAGIT_TEST_REMOTE` (repository URL) and
`IDEAGIT_TEST_PROXY` (proxy used when no `https_proxy` is set).
