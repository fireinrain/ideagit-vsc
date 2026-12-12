# Architecture

## Goals

Reproduce IntelliJ IDEA's observable Git workflow in VS Code while respecting
VS Code's native workbench and editor model. Git remains the single source of
truth; the extension only stores metadata Git does not have.

## Layering

```text
Webview (media/log.js)            UI only, never touches Git or the filesystem
        │ versioned messages (runtime validated)
UI controllers (src/ui)           commands, tree, status bar, webview view
        │
Application (src/application)    registry, refresh coordinator, log service
        │
Domain (src/domain)              pure models and DAG layout (no vscode import)
        ▲
Git layer (src/git)              GitRepository port + GitRunner + parsers
        │
Git executable                   the only source of repository state
```

- `src/domain` has no dependency on `vscode`.
- The webview only receives typed DTOs and can never send a `cwd`, a shell
  string or arbitrary Git arguments.
- `LogService` validates that a requested file really belongs to the selected
  commit before diffing it.

## Key decisions (ADR summary)

### ADR-1: Git CLI only

All Git access goes through the CLI: repository discovery, status, refs, log,
diff and writes. There is no second integration path, no dependency on another
extension's API and no reliance on its internals.

Why: one integration path instead of two, no dependency on another extension's
API surface or enabled state, full access to plumbing commands, and identical
behavior in local/remote/extension-host environments where only Git is present.

Cost: repository discovery, status, refs, operation detection and change
watching are ours. They are implemented with Git's stable machine formats and
covered by real-repository tests.

### ADR-2: One GitRunner

Every CLI call goes through `GitRunner`:

- `spawn(executable, args[])`, never a shell string;
- Buffer stdout/stderr, exit code, duration, cancellation, timeout;
- `LANG=C`/`LC_ALL=C` so diagnostics are stable and not localized;
- per-`commonGitDir` mutation queue.

`GitRepository` builds on it as the repository-scoped port
(`status`, `refs`, `logPage`, `showCommit`, `changedFiles`, `diffPatch`,
`showFile`, `operationState`, `worktrees`).

### ADR-3: Repository identity != folder path

`RepositoryId = ${commonGitDir}:${gitDir}`. Linked worktrees share the common
directory but have distinct git dirs; submodules are nested repositories. Paths
are canonicalized with `realpath` without changing case. Identity comes from
`git rev-parse --show-toplevel --absolute-git-dir --git-common-dir`.

### ADR-4: Immutable snapshots with generations

`RefreshCoordinator` builds a `RepositorySnapshot` per repository with a
monotonic generation and a request sequence that drops stale async results.
Git-dir watchers drop events for internal data (`objects/`, `logs/`, `*.lock`,
…) so the extension's own commands cannot retrigger a refresh loop, and a
snapshot is only broadcast when its observable content changed. Status
refreshes are debounced and separate from Log refreshes: a file edit never
reloads the whole Log. Change signals are Git metadata watchers, VS Code
document/file events, window focus and manual refresh.

### ADR-5: Incremental DAG layout in the host

`DagLayout` is a pure, stateful lane allocator in `src/domain`. Because it is
incremental, pagination can append commits without re-laying-out existing rows.
It is unit tested for linear history, merges, octopus merges, duplicate awaits
and lane reuse.

### ADR-6: Lightweight webview in the bottom panel

The Git Log is a `WebviewView` registered in a `panel` view container, so it
lives next to Terminal, Debug Console and Output instead of opening an editor
tab. The webview is plain TypeScript + SVG, bundled by esbuild. There is no UI
framework: the UI is a graph table plus detail panes, and avoiding a framework
keeps the bundle small and the rendering explicit. All Git-provided text is
written with `textContent`, never `innerHTML`.

Icons come from the IntelliJ Platform icon catalog
(<https://intellij-icons.jetbrains.design/>) and are stored in
`resources/icons/` with their license headers. The webview switches between the
light and dark SVG variants using VS Code's theme classes.

### ADR-7: Versioned, validated message protocol

Every message has `{ v, requestId, type, repoId?, payload }`. The host validates
all incoming webview messages at runtime (`parseWebviewMessage`), rejects
unknown versions/types and never trusts a repository id without looking it up.

## Directory map

```text
src/
├── extension.ts                 activation and wiring
├── common/                      Logger, path safety
├── domain/                      pure models, DagLayout, filters
├── git/
│   ├── gitRunner.ts             process execution + mutation queue
│   ├── gitRepository.ts         repository-scoped CLI port
│   ├── identity.ts              root/gitDir/commonGitDir + kind
│   ├── repositoryIdentity.ts    identity type
│   ├── logOptions.ts            safe `git log` argument builder
│   └── parsers/                 porcelain v2, for-each-ref, log, worktree
├── application/                 RepositoryRegistry, RefreshCoordinator, LogService
├── protocol/messages.ts         shared webview protocol
├── ui/                          status bar, trees, views, diff providers
└── webview/
    ├── shared/                  icons, layout helpers, base.css
    ├── log/                     Git Log client
    └── commit/                  Commit workbench client
resources/icons/                 IntelliJ Platform icons (+ provenance README)
test/
├── unit/                        parsers, DAG, protocol, filters, paths
├── integration/                 real temporary Git repositories
└── e2e/                         Extension Host smoke test
```
