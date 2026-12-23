# Architecture Decision Records

Short ADRs. Format: context → decision → consequences.

## ADR-001 — Tauri crate lives in `apps/desktop/src-tauri`

- **Context**: the spec lists both `crates/arbor-tauri` and `apps/desktop/src-tauri`.
- **Decision**: the crate is named `arbor-tauri` and lives in `apps/desktop/src-tauri`,
  which is where the Tauri CLI expects it. It is a member of the root Cargo workspace.
- **Consequences**: `pnpm tauri …` works with no extra config; `crates/` holds only
  Tauri-free crates.

## ADR-002 — Fixture generators are Node scripts driving the git CLI

- **Context**: fixtures must be generated identically on Windows, macOS and Linux in CI.
- **Decision**: `scripts/fixtures/*.mjs` (plain Node ≥ 22, no dependencies) drive `git`.
  The 100k-commit fixture uses `git fast-import` to stay under a few seconds.
- **Consequences**: no Bash/PowerShell divergence; Rust tests build their own tiny repos
  in temp dirs and do not depend on the Node fixtures.

## ADR-003 — Mock IPC is selected at runtime

- **Context**: the frontend must run in a browser with a fake backend.
- **Decision**: `src/ipc/index.ts` uses the real Tauri bindings when
  `window.__TAURI_INTERNALS__` exists, otherwise the mock; `VITE_MOCK_IPC=1` forces the mock.
  The mock implements the same `Commands` type as the generated bindings, so drift is a
  type error.
- **Consequences**: one build serves both modes; Playwright media/regression tests run
  against `pnpm dev:mock`.

## ADR-004 — Optional crates are added when their phase starts

- **Context**: the target architecture lists `arbor-integrations` and `arbor-ai`.
- **Decision**: they are created at the start of phases 3 and 4 respectively, not as empty
  stubs in phase 0.
- **Consequences**: smaller workspace and faster CI until they are needed.

## ADR-005 — Recent repositories are keyed by canonical path

- **Context**: the same repo can be opened via different paths (symlinks, case on Windows).
- **Decision**: paths are canonicalized (`dunce` on Windows to avoid `\\?\` prefixes) before
  being stored in SQLite; the row is updated (not duplicated) on reopen.
- **Consequences**: recent list never shows duplicates; missing folders are flagged, not deleted.

## ADR-006 — Global zoom uses CSS `zoom` on the root element

- **Context**: zoom must go from 80 % to 300 % and scale text, icons and borders alike.
  Scaling only the root font size leaves pixel-sized icons and borders unchanged.
- **Decision**: set `document.documentElement.style.zoom`. It is supported by WebView2,
  WKWebView and WebKitGTK, and also works in the browser mock mode.
- **Consequences**: layout sees a smaller CSS viewport when zoomed in, so responsive rules
  and container queries adapt naturally. The canvas graph (phase 1) must multiply its
  backing-store size by `devicePixelRatio * zoom` to stay sharp.

## ADR-007 — TypeScript pinned to 6.0.x

- **Context**: TypeScript 7 (native compiler) is out, but `typescript-eslint` 8 supports
  `<6.1`.
- **Decision**: pin `typescript@~6.0`; revisit when `typescript-eslint` supports 7.
- **Consequences**: identical type-checking semantics; slower `tsc` than TS 7.

## ADR-008 — Status and diffs read through the git CLI

- **Context**: the rule is "reads through gix". gix is fast for history and refs, but its
  status and tree-diff APIs do not yet match git on rename detection, submodules, sparse
  checkouts and `.gitattributes` filters, and their API is still moving.
- **Decision**: history, refs and the commit graph use gix. Working-tree status
  (`status --porcelain=v2 -z`) and diffs (`diff-tree`, `diff`) go through `git_exec`,
  which is the reference implementation.
- **Consequences**: identical results to the command line; one process spawn per status
  or diff (a few ms). Revisit once gix status covers renames.

## ADR-009 — IPC types derived in `arbor-core` behind a `specta` feature

- **Context**: graph, status and commit types are large; mirroring each one in the Tauri
  crate doubles the code and risks drift.
- **Decision**: `arbor-core` derives `specta::Type` under an optional `specta` feature,
  enabled only by `arbor-tauri`. The core crate still has no Tauri dependency.
- **Consequences**: core structs are the IPC contract; renaming a field is a breaking
  change caught by the bindings diff in CI.

## ADR-010 — Discard keeps restore points outside the stash list

- **Context**: discarding must be recoverable for 7 days, without cluttering the user's
  stashes.
- **Decision**: discard runs `git stash push` (with `--keep-index` for tracked files and
  `--include-untracked` for untracked ones, in two steps because git rejects the
  combination with an untracked pathspec), moves the result to
  `refs/arbor/backup/discard[-untracked]-<unix time>`, then drops it from the stash list.
  Restore points older than 7 days are pruned when a repository is opened.
- **Consequences**: backups are ordinary refs (kept by `gc`) and invisible in the graph.

## ADR-011 — Lean Monaco build without language services

- **Context**: the full `monaco-editor` entry bundles TypeScript, CSS, HTML and JSON
  language services; their workers alone weigh about 9 MB. A diff viewer needs syntax
  colors and the diff worker, not IntelliSense.
- **Decision**: `scripts/monaco-core.mjs` generates `src/features/diff/monaco-core.js`
  from `editor.main.js`, keeping the editor contributions and the Monarch grammars and
  dropping the language services. Only `editor.worker` is bundled. The diff view is loaded
  lazily. Monaco is always served from the app bundle, never a CDN.
- **Consequences**: about 4.5 MB of lazily loaded assets instead of ~14 MB. Regenerate the
  entry after each Monaco upgrade.

## ADR-012 — Write git's commit-graph cache for large histories

- **Context**: walking 100k commits takes ~360 ms with a warm disk cache and over 1.3 s cold,
  because every commit object is decoded. Git's commit-graph file stores parents and dates
  in a compact form; with it the walk takes ~120 ms. Many repositories never get one unless
  `git gc` or `git maintenance` runs.
- **Decision**: after laying out a graph of 5,000+ commits, Arbor runs
  `git commit-graph write --reachable` once per session in the background when the
  repository has no commit-graph, unless `core.commitGraph` is `false`.
- **Consequences**: one extra file in `.git/objects/info/`, the same one git itself maintains
  and keeps up to date on `gc`/`fetch` when configured. Writing it takes ~0.4 s for 100k
  commits and never blocks the UI. Later loads are about 3× faster.

## ADR-013 — Auto-fetch is off by default

- **Context**: frequent background fetches keep the graph current, but the project rule is
  "no network request without an explicit user action".
- **Decision**: auto-fetch (1, 5, 10 or 30 minutes) is opt-in from Preferences › General.
  It only runs for the repository shown in the active tab, skips a tick while another
  operation runs, and reports a failure once until a fetch succeeds again. The "last fetch"
  time comes from the mtime of `FETCH_HEAD`, so fetches made outside Arbor count too.
- **Consequences**: a fresh install never touches the network on its own; the status bar
  shows how stale the remote view is and links to the setting.

## ADR-014 — Native file drop, pointer-based drag inside the app

- **Context**: opening a folder dropped on the window needs its absolute path, which only
  Tauri's native drop handler provides. On Windows that handler swallows HTML5 drag and drop
  events inside the webview, so HTML5 drag and drop cannot be used for in-app dragging.
- **Decision**: keep `dragDropEnabled` (the default) and implement in-app dragging (tab
  reordering now, branches and commits in phase 2) with pointer events and pointer capture.
- **Consequences**: dropped folders open on every platform; in-app drags behave the same on
  all three webviews. Never use the HTML5 `draggable` attribute in the app.

## ADR-015 — Repository manager: project folders and folder scans

- **Context**: the repository manager groups repositories into project folders and can scan a
  parent folder. Both need rules: where folders live, how deep a scan goes, what it skips.
- **Decision**: a project folder is a nullable `folder` column on `recent_repos` (one level,
  no nesting); empty folders live in the persisted UI state until a repository moves in. A
  scan walks at most 4 levels below the picked folder, stops at the first 1000 repositories,
  never descends into a repository, a hidden folder, `node_modules`, `target`, `vendor`,
  `bower_components` or a symbolic link, and lists only working-tree repositories. Scanned
  repositories are stored with `last_opened = 0`: they show in the manager, not in the
  welcome screen's recent list, until opened once.
- **Consequences**: a scan of a home folder stays fast and never loops; submodules and nested
  repositories are not listed (they open from their parent). Bare repositories must be opened
  directly.

## ADR-016 — External diff tools

- **Context**: a changed file can be opened in an external diff tool. Arbor must decide which
  tools it knows, how it hands them two versions, and what happens to edits made there.
- **Decision**: Arbor detects a fixed list of diff tools (VS Code and Cursor with `--diff`,
  Meld, Beyond Compare, WinMerge, KDiff3, P4Merge, Kaleidoscope) on `PATH`, in the Windows
  program folders and in `/Applications`, like editors and terminals; Preferences picks one.
  It does not read git's `diff.tool` setting. Committed and staged versions are written to
  `<app cache>/diff/<unique>/{old,new}/<file name>` (per user, never the shared temp folder); for unstaged changes the new side is the
  working tree file itself. Copies older than a day are deleted when the next diff opens.
- **Consequences**: edits saved in the tool on an unstaged file land in the working tree and
  show in Arbor; edits to a temporary copy are discarded. Tools installed elsewhere are not
  found until a setting for a custom command exists.

## ADR-017 — Diffs in a narrow repository view

- **Context**: at 200 % zoom or in a small window, the branch list and the commit panel left
  a diff about 300 px of code, too little to read a hunk.
- **Decision**: while a diff is open and the repository view is narrower than 960 CSS px, the
  branch list is hidden (a container query, no stored state). The commit panel stays, since
  staging and the commit form work beside the diff. Closing the diff, or a wider view, brings
  the branch list back.
- **Consequences**: no setting changes behind the user's back; the left-panel toggle keeps its
  meaning. Diffs get about 60 % more width at 200 % in a 1440 × 900 window.

## ADR-018 — Phase 2 starts with one Phase 1 check open

- **Context**: every Phase 1 acceptance criterion is met except the visual check in the
  WebKit webviews (macOS, Linux), which needs those machines. The release build now produces
  installers for both.
- **Decision**: the project owner chose to start Phase 2. The criterion stays `[~]` in
  `ROADMAP.md` and is checked with the release installers when a Mac and a Linux desktop
  are at hand.
- **Consequences**: WebKit-specific layout bugs may surface later; fixes for them are
  Phase 1 work and take priority over Phase 2 features when found.

## ADR-019 — The merge tool starts from git's diff3 regions

- **Context**: the merge tool needs ours, base and theirs for each conflict, and a result the
  user can pick lines into or edit freely.
- **Decision**: the backend re-runs `git merge-file --diff3` on the three index stages and
  sends parsed regions (same / conflict), not the working file with markers. The result
  editor starts with the unchanged lines and an empty slot per conflict; checkboxes fill the
  slot, typing in it counts as resolving it. Mark resolved writes the editor text and stages
  it. Binary files and files deleted on one side are settled by keeping a whole side.
- **Consequences**: edits made to the working file before opening the tool are not shown
  (the user can still open the file in an external tool). Marker lines inside the content
  cannot be mistaken for conflicts, since the marker size grows past the longest run.

## ADR-020 — History and blame read through the git binary

- **Context**: reads normally use `gix`, but following a file across renames and blaming
  it are subtle (rename detection limits, boundary commits, working-tree changes) and
  `gix` has no stable blame yet.
- **Decision**: file and folder history use `git log --follow` / `git log -- <folder>`,
  one page of 200 commits at a time; blame uses `git blame --porcelain`, of the working
  tree (uncommitted lines marked) or of a commit. Paths are passed literally
  (`GIT_LITERAL_PATHSPECS=1`). The blame view colors code with Monaco's colorizer and
  renders only the visible lines.
- **Consequences**: same results as the command line, rename following included. Blame of
  a very large file takes as long as `git blame` does; it can move to `gix` once its blame
  is stable.

## ADR-021 — Profiles override the identity with `-c`, for Arbor only

**Context.** Phase 2.6 asks for profiles. Users with a work and a personal identity want to
switch between them without editing their `.gitconfig`.

**Decision.** A profile stores a label, an author name, an author e-mail and an optional
signing key, in SQLite. The active profile is applied as `-c user.name=… -c user.email=…
[-c user.signingkey=…]` to every git command Arbor runs. These flags sit above every
configuration file, so the profile also wins over a repository's own `user.*` settings.
With no active profile ("Git configuration"), git's own configuration decides. Arbor never
writes the profile into a config file, so git in a terminal is not affected.

**Consequences.** Switching is instant and reversible. Commits keep the author they were made
with. Signing format (`gpg.format`) is still taken from git's configuration.

## ADR-022 — SSH keys are generated in-process; hook output is shown as text

- SSH keys are generated with the `ssh-key` crate rather than `ssh-keygen`, so a passphrase
  never appears in a process's arguments and no extra binary is needed on Windows.
- Signing is set up through git's own configuration (`gpg.format`, `user.signingkey`,
  `commit.gpgsign`). The verified badge reads `git show --format=%G?`.
- Hooks are never run by Arbor itself: git runs them. Arbor shows what they printed (stdout
  and stderr of the commit) in a panel. A failing commit hook replaces the error toast.

## ADR-023 — Git Flow natively, Git LFS through its extension, worktree tabs grouped

- **Git Flow** is implemented in Arbor (start = `switch -c` from the base branch; finish =
  `merge --no-ff`, tag, delete with a restore point) instead of requiring the `git flow`
  extension, which most installs lack. It reads and writes the extension's settings
  (`gitflow.branch.*`, `gitflow.prefix.*`), so both work on the same repository. Finishing
  needs a clean working tree and stops on the first conflict; running it again after the
  conflict is committed resumes, since merging an already merged branch is a no-op.
- **Git LFS** goes through `git lfs` (it has its own protocol and transfer agents). Setting it
  up uses `git lfs install --local`, so the user's global configuration is not touched. When
  the extension is missing, LFS actions are simply not offered.
- **Removing a submodule** runs `submodule deinit` (refused with local changes) then `git rm`.
  Its repository stays in `.git/modules`: that is the restore point.
- **Worktree tabs** carry the repository they belong to (`worktreeOf`, from gix's common dir).
  They open next to that repository's tabs, take its colour and share an underline.

## ADR-024 — Integrated terminal: a detected shell in a pseudo-terminal

- **Engine**: `portable-pty` (ConPTY on Windows) in `arbor-core`, xterm.js in the UI. Output is
  sent as UTF-8 text events; a sequence split across reads is held until it completes.
- **Which shell**: the system default (PowerShell 7, else Windows PowerShell; `$SHELL`
  elsewhere) or one picked in Preferences among the shells detected on the backend. The
  webview cannot name any other program, and a terminal only opens in a repository or
  worktree, so the IPC command cannot be turned into "run this executable".
- **Graph refresh**: the panel follows the typed line; after a line that runs `git` (or a
  line it could not follow, such as one recalled from history) and once output settles, the
  repository is refreshed. The file watcher covers the rest.
- **Completion** is deliberately small: on Tab after `git `, a unique subcommand or branch
  name is inserted by Arbor; otherwise Tab goes to the shell, so its own completion still
  works.
- Sessions live outside React: switching tabs or hiding the panel keeps shells and their
  scrollback. Closing the last terminal hides the panel.

## ADR-025 — Hosting accounts: device flow or token, tokens in the OS keyring

- **Sign-in**: the OAuth device flow (RFC 8628) for GitHub and GitLab, a personal access token
  for every provider (Bitbucket Cloud needs the user name too: Basic authentication). No
  client secret is embedded anywhere: device-flow clients are public.
- **OAuth application**: Arbor's own GitHub OAuth application (device flow enabled, tokens
  that do not expire, since refreshing needs a client secret) has its public client ID in
  the source; `ARBOR_GITHUB_CLIENT_ID` / `ARBOR_GITLAB_CLIENT_ID` at compile time replace or
  add one (forks, GitLab). Enterprise and self-managed servers ask for the client ID of the
  user's own application; tokens always work.
- **Storage**: the account (provider, server, login, name, avatar URL) goes to SQLite; the
  credential (token, GitLab refresh token and expiry) only to the OS keyring (service `Arbor`,
  key `provider:server:login`). Disconnecting deletes both. The device code never leaves the
  backend and the webview never sees a token.
- **Network**: `ureq` with the system TLS stack and certificate store (corporate CAs of
  Enterprise servers work), 30 s timeout, `https://` only (plain `http://` is accepted for
  the loopback interface, for tests). Requests happen only on a user action.
- **Look**: providers are shown with in-house two-letter monograms, never their logos.
  Avatars load from `https:` (the image CSP allows it), without a referrer.

## ADR-026 — Pull requests: GitHub first, GraphQL list, push before create

- **Scope**: the repository is matched to a connected GitHub account through its remotes
  (`origin` first, then the others; `ssh.github.com` counts as `github.com`). Other providers
  come later behind the same `PullRequest` type.
- **List**: one GraphQL request returns the 50 most recently updated open pull requests with
  labels, requested reviewers, latest reviews and the combined CI state of the head commit.
  It runs when the repository opens, then every 5 minutes and on demand (refresh button): a
  user-connected integration, no request without an account.
- **Create**: from the left panel "+", a local branch's menu, dropping a branch on another one,
  or the toast after a push. The dialog pushes the branch first when the remote lacks it or is
  behind (setting the upstream when there is none), then calls the REST API. A branch that
  already has an open pull request offers to open it instead.
- **Checkout**: a pull request from the same repository checks out its branch (tracking the
  remote one); a fork's is fetched from `refs/pull/N/head` into a local `pr/N` branch, never
  forced, so an existing `pr/N` that diverged is reported instead of overwritten.
- **View**: clicking a pull request shows it in place of the graph (conversation, commits,
  files), read with one GraphQL request. Reviews and comments use the REST API; Markdown is
  shown as plain text (no HTML rendering of remote content in the webview). Line comments
  stay on the website.
- **Merge**: on the provider, with a method the repository allows, after a confirmation, and
  only if the head is still the commit the user saw (`sha` guard). Nothing is merged locally.
- **Cleanup**: the list also brings the 30 most recently merged pull requests; a local branch
  whose pull request is merged gets a "merged" pill and a "Delete branch" action, offered
  again after a merge. It deletes the local branch (restore point first, leaving it for the
  base branch when checked out) and its branch on the remote, after one confirmation. Only a
  branch still at the merged head (or behind it) counts: a name reused for new work keeps
  its pill off and stays. The remote branch is deleted with
  `--force-with-lease=<branch>:<merged head>`, before the local one, and `main`, `master`,
  `develop` and `trunk` are never offered.

## ADR-027 — Stacked pull requests: inferred from branches, restacked with `rebase --onto`

- **Context**: GitHub has no "stack" object: a pull request is stacked when its base is the
  branch of another open pull request. After the one below is squash- or rebase-merged, the
  one above still carries the old commits and still targets a branch that is about to go.
- **Decision**: no extra metadata. A stack is read from the open pull requests of the same
  repository (fork branches never take part); the left panel keeps a stack together and
  indents it, the pull request view lists it. A new pull request targets the nearest
  ancestor among the default branch and open pull request branches, so a branch built on
  another one is stacked by default. When a merged pull request's head is still in a local
  branch but not in the branch it merged into, the view offers "Restack": fetch, replay the
  branch's own commits on that base with `rebase --onto <base> <merged head>` (restore point,
  usual conflict pause), push with `--force-with-lease`, then change the pull request's base
  on GitHub, after one confirmation listing those steps. Deleting a merged branch first moves
  the pull requests stacked on it to its base.
- **Consequences**: works with any branch naming and with stacks made outside Arbor. Only
  GitHub for now; a merge-commit merge needs no restack, only the base change.

## ADR-028 — Issues: the hosting account's tracker first, links in the branch config

- **Context**: issues live in the repository's host (GitHub, GitLab) or in a separate
  tracker (Jira, Linear). A branch started for an issue should stay tied to it.
- **Decision**: the Issues section uses the first remote that reaches a connected GitHub or
  GitLab account (GitLab subgroups included); pull requests stay GitHub-only. GitHub issues
  come from GraphQL (its REST list counts pull requests in each page), GitLab's from REST;
  the 50 most recently updated open ones, plus creation (title and description). A click on
  an issue offers `feature/<number>-<up to five title words>` from HEAD, checks it out and
  records `branch.<name>.arbor-issue = <number>` in the local git config: no database, it
  follows renames done with `git branch -m`, and other tools ignore it. A branch named
  `…/<number>-…` counts as linked when that issue is open. Linked branches get a `#N` pill
  and their pull request description starts as `Closes #N`.
- **Consequences**: Jira Cloud needs its own account type (site, email, API token) and a
  per-repository project key; it comes next, behind the same `Issue` type.

## ADR-029 — Jira Cloud: an issue-only account, the project chosen per repository

- **Context**: Jira holds issues but no repositories, uses keys such as `ORC-12` instead of
  numbers, and nothing in a remote URL says which project a repository belongs to.
- **Decision**: Jira Cloud is one more account kind in Integrations (site, e-mail address,
  API token; Basic authentication; the site keeps only its origin). It does not host code:
  no repository picker, no SSH keys. A repository shows a Jira project's issues once one is
  picked in the Issues section, kept as `arbor.jiraSite` and `arbor.jiraProject` in its
  local Git config; it wins over the GitHub or GitLab repository and can be undone. Issues
  are identified by a text key everywhere (`28`, `ORC-12`): branches become
  `feature/ORC-12-short-title`, links keep the key, and a link made for the other kind of
  tracker is ignored. Issues come from `POST /rest/api/3/search/jql` (open status
  categories, 50 most recently updated); creation uses the project's "Task" type, else its
  first non-sub-task type, with the description as an Atlassian document.
- **Consequences**: Jira Data Center (personal tokens, Bearer) is not covered. A pull
  request description is not prefilled for Jira issues. Linear and Trello would follow the
  same pattern: an issue-only account and a per-repository choice.

## ADR-030 — The inbox: one search per account, marks kept locally

- **Context**: the roadmap's cross-repository view of pull requests and issues needs data
  from every repository the user works in, not only the ones open in Arbor, without polling
  each repository. Its name in the roadmap belongs to another product, so it is called
  "Inbox" in Arbor.
- **Decision**: one request per connected account, on demand and then every 10 minutes while
  a GitHub, GitLab or Jira Cloud account is connected (a user-connected integration):
  GitHub runs four GraphQL searches in one query (review requested, authored, assigned
  issues, involved); GitLab lists merge requests to review, created merge requests and
  assigned issues; Jira runs `assignee = currentUser()` over open statuses. Items are sorted
  into groups by what they wait for: needs your review, changes requested, checks failing,
  ready to merge, waiting for review, drafts, assigned to you, you took part. The backend
  points each item to a known local clone by matching the remotes (or the Jira project
  chosen) of recent repositories, so a row opens the repository tab, and a GitHub pull
  request's view there. Pins and snoozes (a day, a week) are a small settings document in
  SQLite keyed by a stable item id; expired snoozes are dropped. The status bar shows the
  reviews waiting and a dot when one of the user's pull requests is blocked.
- **Consequences**: an account that fails shows a banner and the others still load. Only
  50 items per search; Bitbucket, Azure DevOps and Gitea have no inbox yet.

## ADR-031 — Local workspaces are the repository manager's project folders

- **Context**: the roadmap asks for groups of repositories with a status table and batch
  fetch, pull and clone. The repository manager already groups recent repositories into
  named project folders (ADR-015).
- **Decision**: a workspace is a project folder, opened as its own tab (from the repository
  manager or the command palette). One backend command reads a summary of every repository
  in parallel (six at a time): branch or detached commit, upstream with ahead/behind,
  changed files, conflicts, last fetch; it never fails, a missing or unreadable folder is a
  row. Fetch all and pull all reuse the existing fetch and pull operations, three
  repositories at a time, so each one keeps its single-writer lock, its progress events and
  its error messages. Pull all is fast-forward only: repositories without an upstream, with
  conflicts or missing are skipped with the reason, and a diverged branch fails on its row
  without touching it. Clone repositories picks several repositories of a connected
  account, clones them into one chosen folder (two at a time) and files them under the
  workspace.
- **Consequences**: no new storage. A workspace never runs merges or rebases on its own;
  the user opens the repository to resolve a diverged branch. Renaming or deleting a folder
  renames or closes its workspace tabs.

## ADR-032 — No native title bar: the tab bar is the title bar

- **Context**: the native Windows title bar took a row above the tab bar for nothing but the
  window title and its three buttons.
- **Decision**: the main window has no decorations on Windows and Linux. The tab bar is the
  title bar: its empty parts move the window (WebView2 `app-region` on Windows, so Windows
  itself drags, maximizes on double-click and snaps; Tauri's `data-tauri-drag-region`
  elsewhere), and the app draws minimize, maximize/restore and close on its right. To keep
  Windows 11 snap layouts on the maximize button, a small native child window sits over the
  drawn button: it answers `WM_NCHITTEST` with `HTMAXBUTTON`, maximizes or restores on click
  and reports hover to the page. The page sends the button's box whenever the layout or the
  zoom changes. macOS keeps its traffic lights over the tab bar (overlay title bar style), with
  room left for them.
- **Consequences**: about 30 px of height given back. The overlay is Windows-only code
  (`snap.rs`, `windows-sys`), no third-party plugin. With many tabs the free area to grab the
  window can shrink to about 48 px. macOS and Linux were not tried on a machine yet.

## ADR-033 — Teams are read from the remote branches, not from a service

- **Context**: the roadmap asks to see who works on what and to warn about files being
  changed in parallel. Hosting services have no common "team activity" API, and Arbor sends
  no network request without a user action.
- **Decision**: team activity is computed locally from the fetched remote branches. Each
  remote branch updated in the last 30 days (60 at most) that has commits not in the base
  branch (the remote's `HEAD`, else `main` or `master`) belongs to the author of most of
  those commits, merges left out. Its files are the files those commits touch. The user's
  own files are the uncommitted changes plus the files the current branch changed since the
  base. A file the user changes that a teammate's branch also changes is an overlap: the
  left panel's Teams section marks the branch and the commit panel shows a warning. The
  user's own branches (by `user.email`) are listed but never warn, nor does the branch the
  current one tracks.
- **Consequences**: the data is as fresh as the last fetch (auto-fetch keeps it current)
  and costs one `git log` per branch, four at a time. Work that was never pushed is
  invisible, and the same person with two emails shows twice.

## ADR-034 — AI providers are local or private hosts only

- **Context**: phase 4 brings AI features that must run 100 % locally: Ollama or a local
  server with an OpenAI-compatible API (LM Studio, llama.cpp, vLLM…). A typo or a pasted
  URL must never send code to a cloud service.
- **Decision**: the provider is a kind (Ollama or OpenAI-compatible) and a base URL, kept
  with the other preferences; AI is off until the user turns it on. Before every request
  the backend resolves the host and refuses the call unless every address is loopback or
  private (10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, fc00::/7, fe80::/10). The
  connection is then pinned to those checked addresses (ureq gets a resolver that only
  returns them), so DNS cannot answer differently between the check and the call, over HTTP
  or HTTPS; the name is still used for TLS and the `Host` header. Names ending in
  `localhost` always mean 127.0.0.1. Environment proxies are ignored and redirects are not
  followed. The settings show a warning for a name that is not obviously local and an error
  for a public address.
- **Consequences**: no setting can reach a public AI service. A private server reached
  through a public address (a VPN that hands out public IPs, a tunnel) is refused.

## ADR-035 — Suggested models follow the computer's memory

- **Context**: the AI setup screen offers to install a model. Users rarely know which size
  their machine can run, and a model that does not fit in memory is unusably slow.
- **Decision**: a short built-in catalog of code models of growing size
  (`qwen2.5-coder` 1.5b, 3b, 7b, 14b), each with the memory it needs. The largest one that
  fits the physical memory is marked as recommended (8 GB is assumed when it is unknown).
  Downloads go through Ollama's own `/api/pull`, only on a click, with progress and cancel.
  OpenAI-compatible servers load models themselves: no install there.
- **Consequences**: the catalog is updated by hand when better small models appear. Any
  other Ollama model still works: everything installed is listed and selectable.

## ADR-036 — What the AI model sees of a diff

- **Context**: local models have small context windows and slow prompt processing. Lock files
  and generated files are long and tell nothing about intent; one huge file can crowd out
  every other change.
- **Decision**: lock files (`Cargo.lock`, `pnpm-lock.yaml`, …), generated files (`*.min.js`,
  `*.map`, `node_modules/`, …) and binary files are only named in the prompt. The rest shares
  a fixed budget of 24 000 characters: small patches are sent whole, the largest ones get
  equal shares cut at line boundaries, with a "N more lines not shown" marker. This is the
  chunking strategy: one request, no summarise-then-merge passes, which would multiply the
  wait on a local model. The answer streams into the fields (`ai-text` events) and can be
  stopped; stopping or failing puts back what the user had written, and a finished answer
  can be undone from its toast. The toast names files the model did not fully see.
- **Consequences**: on very large changes the message may miss details of cut files; the
  user is told which ones. Commit style follows the repository: Conventional Commits types
  and scopes are read from the 20 latest subjects.

## ADR-037 — AI conflict suggestions fill the result, the user marks resolved

- **Context**: Phase 4 asks for a suggested resolution per conflict. Local models tend to
  repeat the surrounding lines, add a leading space or wrap code in a fence.
- **Decision**: one conflict at a time, from the merge tool's conflict header. The prompt
  holds 20 lines before and after, then base, ours and theirs, and asks for the replacement
  lines only. The answer loses a wrapping fence, any context lines it repeats at its start
  or end, and one leading space when that breaks the indentation of the conflict's lines;
  an answer with conflict markers is refused. The lines replace that conflict's part of the
  editable result (undoable with Ctrl+Z), the conflict shows an "AI suggestion" badge, and
  nothing is staged until the user presses "Mark resolved".
- **Consequences**: the user always reviews the merged file before it is staged. Other
  conflicts in the context are shown from our side only, so the prompt stays small.

## ADR-038 — Lane focus starts on the ref labels only

- **Context**: hovering anywhere on a row that carries a branch or tag faded the other
  lanes of the graph. Moving the pointer down the list made the graph flicker, and only the
  graph faded while the rest of the row stayed bright.
- **Decision**: the focus starts only while the pointer is over the labels in the
  BRANCH / TAG column. Rows off the hovered label's lane fade as a whole: graph, other
  labels, message, author and date. A row belongs to the branch when it is on the same lane
  (same colour), the rule the graph already used. The "Work in progress" row never fades.
- **Consequences**: hovering a commit message no longer changes the graph. Commits of the
  branch drawn on another lane (merged-in history) fade too.

## ADR-039 — Commit Composer: hunks as units, one undo for the whole plan

- **Context**: Phase 4 asks for a Commit Composer that splits uncommitted work into several
  commits, with an AI proposal the user reshapes by dragging, and that can be undone.
- **Decision**: the units are the diff hunks of modified files against HEAD, cut byte for
  byte; added, deleted, renamed, binary and untracked files are one unit each. The plan is
  checked against a fingerprint of the changes, so a stale plan is refused. Before writing,
  the current index is saved as a tree under `refs/arbor/backup/compose-<millis>`; each
  commit is built from an index reset to HEAD plus its units (`git apply --cached`), and the
  working tree is never touched. A failure (hook, conflict) rolls back to the starting
  HEAD and index. The whole plan is one journal entry: undo moves HEAD back with
  `reset --soft` and restores the saved index, redo moves it forward again. Units left out
  stay uncommitted. Dragging uses pointer events, not HTML5 drag and drop, which the
  Windows webview hands to the window's file drop.
- **Consequences**: hunks cannot be split further (no line-level selection in the
  composer); the staging view is the place for that. The AI sees each unit trimmed to a
  share of the diff budget, so very large changes get coarser proposals.

## ADR-040 — Agent sessions: one worktree each, status through opt-in hooks

- **Context**: Phase 4 asks for an Agents view where several coding agents work side by
  side, started from a title or an issue, with a live status for each.
- **Decision**: a session is a new branch in its own worktree next to the repository
  (`<repo>-<branch>`), remembered in SQLite under the repository's canonical path. Setup
  commands and the agent CLI are typed into a terminal tab opened in the worktree; the CLI
  is found on the absolute PATH folders only, and the launch line quotes every value for
  the tab's shell, with leading dashes stripped from free text so a title or prompt never
  becomes an option. Status hooks are opt-in and only for Claude Code: Arbor writes a
  settings file into the worktree's git folder (`.git/worktrees/<name>`) and passes it
  with `--settings`; its hooks `echo` the state into a file next to it, a command that
  reads the same in sh and cmd. Nothing is added to the worktree itself. Without hooks,
  a card shows "working" while the terminal printed something in the last seconds, "idle"
  otherwise, and "stopped" without a terminal. Removing a session never deletes its
  branch; removing its worktree goes through git, which refuses one with unsaved work.
- **Consequences**: other agents get no precise state until they offer hooks. A session
  whose terminal was closed shows its last hook state for ten minutes, then "stopped";
  "Resume" starts the agent again with its continue option where it has one.

## ADR-041 — First-run onboarding and a guided tour on a generated demo repository

- **Context**: Phase 5 asks for a first-run flow (language, theme, Git identity, git and
  SSH detection, optional sign-in) and a short guided tour on a demo repository.
- **Decision**: a full-window setup of six steps shows while the persisted UI flag
  `onboarded` is false. Settings saved by a version without the flag count as onboarded,
  so only fresh installs see it; "Skip" ends it at any step, and the command palette can
  show it again. Language and theme apply as they are picked. The identity form writes
  `git config --global user.name/user.email` only when a field changed, after checks for
  empty, overlong or control characters; an unchanged form writes nothing. The SSH and
  accounts steps reuse the existing key dialog and the Integrations preferences. The demo
  repository is built by `arbor-core` with the git CLI in the app data folder
  (`orchard-demo`): fixed authors, commit dates relative to now, signing and hooks off,
  four branches, two tags, a merge and some work in progress. It is reused when it
  already exists, and a non-empty folder is never overwritten. The tour is seven cards
  pointing at `data-tour` anchors, with the rest of the window dimmed; it needs no network.
- **Consequences**: the tour depends on those anchors staying on the layout; a stop
  whose anchor is missing shows its card in the middle of the window. The demo folder
  stays in the app data folder until the user deletes it.

## ADR-042 — Learning mode: a lesson card after each operation

- **Context**: Phase 5 asks for a learning mode with richer explanations, animated
  diagrams and the equivalent git command.
- **Decision**: learning mode is a persisted UI preference, off by default, offered on
  the first screen of the setup, in Preferences and in the command palette. When it is on,
  each operation that changed something (commit, amend, branch, checkout, merge,
  fast-forward, squash, rebase, cherry-pick, revert, reset, stash, stash apply, fetch,
  pull, push, force push, tag) shows a card at the bottom left: a short explanation, a
  small diagram that plays the "before" state into the "after" one, and the git command a
  user would type for the same result, with a copy button. The card never blocks: it
  stays until closed or replaced by the next lesson. Diagrams are fixed illustrations of
  the concept, not the user's own graph, so they stay readable at any repository size.
  The commands are built in the frontend from the operation's arguments and mirror the
  porcelain Arbor runs (`git switch`, `git merge --squash`, `git push --force-with-lease`…),
  with values shell-quoted. Every lesson is also in the palette ("Learn: …") with the
  general form of its command.
- **Consequences**: a new operation needs its lesson added by hand; the test checks that
  every diagram is consistent, not that every operation has a lesson. Commands are
  equivalents, not a log: options Arbor adds for its own needs (`--progress`, `-q`) are
  left out.

## ADR-043 — Recognized git failures: plain words and a one-click fix

- **Context**: Phase 5 asks for human error messages for common git errors, with a fix
  button. Until now a failed command showed "Git reported an error." and git's last line.
- **Decision**: `arbor_core::diagnose` reads a failed git's output (git runs with
  `LC_ALL=C`, so its messages are stable English) and names the problem: local or
  untracked changes a checkout would overwrite, a leftover `index.lock`, unresolved
  conflicts, no identity, a branch that exists, a detached HEAD, nothing to commit, an
  unknown SSH host key, an unreachable server, a missing remote repository, a missing
  Git LFS, a folder owned by another user, a path that matches nothing. The IPC error
  carries it as an optional `problem`; the frontend turns it into a sentence that says
  what happened and what to do. A fix button is offered only where the fix is safe and
  reversible: stash the changes (untracked files included), remove an `index.lock`
  older than 10 seconds, reopen the first-run setup for the identity, add the folder to
  `safe.directory`, open the Git LFS website. Fixes never retry the failed operation: the
  user does, once they have read what changed. When git prints nothing on stderr, the
  error now carries its stdout ("nothing to commit" goes there).
- **Consequences**: recognizing a problem depends on git's wording; an unrecognized
  failure keeps the previous message, so a wording change in a future git only loses
  the explanation. The integration tests make git fail for real wherever a fixture can.

## ADR-044 — Accessibility: the graph as a listbox, one tab stop per list, AA tokens

- **Context**: Phase 5 asks for full keyboard navigation, visible focus, screen-reader
  panels (a parallel accessible list for the graph) and AA contrast. The graph is drawn
  on a canvas, which a screen reader cannot read.
- **Decision**: the graph's scroll area is a `listbox` (multi-select) whose rendered rows
  are `option`s, each named by a sentence: message, merge commit or not, author, date,
  short SHA, branches (checked out, local, remote) and tags. The canvas is hidden from
  assistive technology; the option list is the parallel accessible list. Focus stays on
  the list and `aria-activedescendant` names the active row, so virtualization keeps
  working; `aria-posinset`/`aria-setsize` give the position in the whole history. Enter
  opens a commit like a double click; Shift+F10 or the context-menu key opens its menu.
  Every list is one tab stop: the repo tabs and the terminal tabs use a roving tab index
  (arrows, Home, End, Delete closes), and the file lists are grids whose rows take focus
  with the arrows (Enter selects, Left/Right fold a folder). Close buttons inside a tab
  and the PR/issue pills inside a branch become pointer targets, not controls, since a
  control cannot sit inside another; the keyboard reaches the same actions through
  Delete or the menus. The theme tokens meet WCAG AA (4.5:1 for text, 3:1 for focus) in
  every theme, and `contrast.test.ts` fails the build if one stops meeting it. The
  terminal asks xterm for a 4.5:1 minimum contrast, as programs choose their own colours.
  axe-core is a dev dependency to audit screens by hand.
- **Consequences**: axe still reports a label/content mismatch on graph rows: their name
  is a description that starts with the visible message, which is what a screen reader
  user needs, so it is accepted. Toolbar buttons are named by their visible word, with
  the tooltip's detail read after it.

## ADR-045 — Performance budgets checked in CI

- **Context**: Phase 5 asks for performance budgets enforced in CI: open time, memory
  under 400 MB on a 100k-commit repository, binary under 40 MB.
- **Decision**: a `Performance budgets` CI job on Linux, built in release as users get it.
  The `perf_budget` example opens the generated 100k-commit fixture the way a repository
  tab does (discover, lay out the whole history, serialize the first 500 rows, read the
  working tree) and fails above 1.5 s for the best of three opens, or above 150 MB of
  peak backend heap. Memory is counted by a counting allocator rather than the resident
  set size: it gives the same number on every machine and leaves out memory-mapped pack
  files, which the OS can drop. 150 MB is the backend's share of the 400 MB app budget;
  the web view keeps only the rows it has fetched (500 at a time), so its share does not
  grow with history. The job then builds the app (`tauri build --no-bundle`) and fails
  if the binary reaches 40 MB. The fixture is opened without git's commit-graph file,
  which the app writes after a first large open (ADR-012): the worst case is measured.
- **Consequences**: on a developer machine the open takes about 0.7 s and 64 MB, so the
  budgets leave room for slower CI runners; they catch large regressions, not small
  ones. The web
  view's own memory is not measured in CI. The job costs a release build per push,
  shortened by the Rust cache.

## ADR-046 — Native menus built from the command registry; shortcuts that follow each OS

- **Context**: Phase 5 asks for native OS menus, per-OS shortcuts and a custom title bar
  with correct drag regions. The title bar is done (ADR-032); the app had no menu.
- **Decision**: one menu model (`app/menuModel.ts`), built from the command registry so a
  command, its title and its shortcut are declared once, and turned into a native menu
  with Tauri's menu API from the page. macOS gets a full menu bar: the app menu (About,
  Preferences, Services, Hide, Quit), File, Edit with the native text-editing entries,
  View, Repository, Window and Help; it is rebuilt when commands, shortcuts or the
  language change. Windows and Linux keep the window free of a menu bar row: a menu
  button at the left of the tab bar opens the same menu as a native pop-up, with
  Preferences and Exit under File. Entries show their shortcut, including the user's
  rebinding; a command that is not available (no repository open) is shown disabled.
  Shortcuts follow the platform where conventions differ: redo is ⌘⇧Z on macOS and
  Ctrl+Y (or Ctrl+Shift+Z) elsewhere, refresh is ⌘R on macOS and F5 elsewhere, Ctrl+F4
  also closes a tab on Windows and Linux. On macOS ⌘Z belongs to Edit > Undo so text
  fields keep their undo; the page sees the key first and undoes the last repository
  action outside a text field. The webview may only create menus, pop them up and set
  the app menu (`core:menu` permissions).
- **Consequences**: the pop-up was checked on Windows; the macOS menu bar and Linux were
  not tried on a machine yet. Menu entries are a fixed selection; commands that only make
  sense in context stay in context menus and the command palette.

## ADR-047 — Installers from one release workflow; updates signed and checked on request

- **Context**: Phase 6 asks for installers on every platform and auto-update through the
  Tauri updater and GitHub Releases, with signed updates. The project rule is that no
  network request happens without an explicit user action.
- **Decision**: `release.yml` builds every installer with `tauri-action` on native runners:
  `.dmg` for Apple silicon, Intel and Universal; NSIS `.exe` and `.msi` for Windows x64 and
  ARM64; AppImage, `.deb` and `.rpm` for Linux x64 and aarch64. A `v*` tag attaches them
  to a draft release; a manual run keeps them as workflow artifacts. Flatpak (a bonus) is
  left out: it needs a manifest kept in a separate Flathub repository. Updates use the
  Tauri updater plugin behind three app commands (whether this build updates, check,
  install) so the web view gets no updater permission and the mock can play the flow.
  The updater is configured at release time only, when the repository holds the private
  key (secret) and the public key (variable): development builds and forks without the
  key report updates as unavailable instead of failing. An update is checked only from
  Help > Check for updates or the Preferences button, or at startup once the user turns
  on "Check for updates at startup" (off by default). A newer version opens a dialog with
  its release notes; installing downloads it, verifies its signature, installs it and
  restarts. Installed apps read `latest.json` from the latest published release, so a
  draft release reaches nobody until it is published.
- **Consequences**: users who keep the startup check off must ask for updates themselves.
  Losing the private key means existing installs can no longer be updated; the key
  setup is documented in `docs/signing.md`.

## ADR-048 — Optional code signing from repository secrets

- **Context**: Phase 6 asks for documented Apple notarization and Windows signing driven
  by CI secrets, while unsigned development builds keep working. Both need paid
  certificates the project may not have.
- **Decision**: every kind of signing is switched on by the presence of its secrets and
  skipped otherwise. macOS uses the bundler's built-in signing and notarization
  (`APPLE_*` secrets, Developer ID certificate, app-specific password). Windows imports a
  base64 PFX (`WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD`) into the runner's
  user store, deletes the file, and passes the thumbprint to the bundler through a
  generated `--config` file, with SHA-256 and a DigiCert timestamp. Cloud signing services
  are documented as a variant (`signCommand`) rather than built in. `docs/signing.md`
  lists every secret and what users see from an unsigned build.
- **Consequences**: until certificates are bought, installers show Gatekeeper and
  SmartScreen warnings; `docs/signing.md` says how to open them anyway.

## ADR-049 — `arbor://` links and "Open with Arbor"

- **Context**: Phase 6 asks for an `arbor://` URL scheme and "Open with Arbor" in file
  explorers. Links can come from any web page, so what they may do must stay harmless.
- **Decision**: two links only. `arbor://open?path=<absolute folder>` asks the user, showing
  the full path, then opens that repository in a tab like File > Open; network paths
  (`\\server\share`, `//server`) are refused before anything touches the disk, since
  Windows would sign in to that server. `arbor://clone?url=<remote>` only fills the clone
  dialog; nothing is downloaded until the user picks a folder and confirms, and only
  `https://`, `ssh://` and `user@host:path` remotes are accepted (no `file://`, no `ext::`,
  nothing starting with `-`). Any other link is ignored. Folders and links also work as
  command-line arguments (`arbor .`); a launch carrying an `arbor:` link reads only its
  links, and network paths are refused in every form. A single-instance plugin hands a second launch's
  arguments to the running window. The scheme is declared through the deep-link
  configuration, which the bundler turns into the Info.plist URL type, the Windows
  registry key and the Linux `x-scheme-handler`; the app reads links itself (arguments, or
  `RunEvent::Opened` on macOS), so the deep-link crate is not needed. File explorers:
  Windows installers (NSIS hook, MSI fragment) add "Open with Arbor" to folders and folder
  backgrounds, removed on uninstall; macOS declares folders (`public.folder`) so Finder's
  Open With and the Dock icon accept them. Linux gets no folder MIME type, because some
  desktops would then open every folder in Arbor; the command line covers it.
- **Consequences**: only one Arbor window runs at a time. The Explorer entry is in
  English on every system. Tested on macOS: Finder shows no Open With for folders, so
  folders reach Arbor through the Dock icon and `open -a Arbor`; a Finder service would
  need native code and is left for later.

## ADR-050 — Third-party licenses from cargo metadata and pnpm, checked in CI

- **Context**: Phase 6 asks for a contributing guide and a list of the third-party
  software Arbor ships, suggesting `cargo about` and `license-checker`.
- **Decision**: one script, `scripts/licenses.mjs`, reads what the toolchains already
  know: `cargo metadata` for the crates the workspace depends on (normal dependencies, on
  every platform; build and dev dependencies are not shipped) and
  `pnpm licenses list --prod` for the npm packages. It needs no extra tool to install;
  `license-checker` is no longer maintained. Each license expression must be satisfiable
  with an allow-list of permissive licenses (plus MPL-2.0, used unmodified, and OFL-1.1
  for the fonts); anything else fails `pnpm run licenses --check` in CI. The release build
  writes `third-party-licenses.txt` (each distinct license text once, after the packages
  it covers) into the app, shown in Help > Third-party licenses. The file is generated,
  not committed, so it never goes stale.
- **Consequences**: a dependency under a copyleft or unknown license blocks the build
  until it is replaced or the allow-list is consciously extended here.

## ADR-051 — README media made from the mock, frame by frame

- **Context**: Phase 6 asks for a showcase README with screenshots and an animation that
  anyone can regenerate, without real personal data.
- **Decision**: `pnpm media` (`scripts/screenshots/media.mjs`) starts the mock frontend on
  its own port, drives it with Playwright and writes `docs/media/`: six scenes in dark and
  light at 1440×900 @2x, plus a short tour as GIF, MP4 and WebM. The mock's made-up
  repositories and people are the demo data, so no separate demo repository generator is
  needed; `?mock-media` hides the "mock backend" badge. The clock and time zone are fixed,
  so a run with an unchanged interface gives the same files and adds nothing to the
  history. The tour is recorded as screenshots taken in a loop rather than as a screen
  video: the video's compression noise made every GIF frame different (7 MB); clean frames
  give a 0.6 MB GIF. The animation needs ffmpeg and is skipped without it. The README shows
  the light or dark image to match the reader's theme. Its comparison table describes only
  Arbor, including its gaps, rather than making claims about other clients.
- **Consequences**: after a visible interface change, run `pnpm media` and commit the
  images that changed.

## ADR-052 — Restore points window, restoring without overwriting

- **Context**: every destructive operation already saves a restore point under
  `refs/arbor/backup/`, but only undo could bring one back, and undo only covers the
  current session. The cross-cutting "never lose work" requirement asks for a Recovery
  screen.
- **Decision**: Repository > Restore points (also in the command palette) lists the
  restore points of the open repository, newest first, read from their ref names: what
  was lost, when, the files touched and when Arbor prunes it (7 days). Bringing one back
  never touches the working tree or an existing branch: saved changes (discard, hard
  reset, dropped stash) go back on top of the stash list, from where the usual apply or
  pop takes over; saved commits (deleted branch, the commit before a merge, rebase,
  cherry-pick or revert, the index before the Commit Composer) become a new branch, named
  after the deleted branch when it is free; file content saved before discarding some
  lines is copied to the clipboard, since its ref does not record the path. A restore
  point stays after being restored and can be deleted by hand, after a confirmation.
  Pruning now reads composer points, named in milliseconds, which it used to keep
  forever.
- **Consequences**: recovering never needs a conflict resolution step; the user applies
  the restored stash or checks out the branch when ready.

## ADR-053 — A tag publishes the whole release from one job

- **Context**: the release workflow built every installer, but each of the seven build
  jobs attached its files to a draft release on its own. Parallel jobs could open
  duplicate drafts and overwrite each other's `latest.json`, a draft never becomes
  `releases/latest` (where the README's buttons and the updater look), and nothing kept
  the version of the three files that carry it in step with the tag.
- **Decision**: `pnpm run release <version>` sets the version in `Cargo.toml`,
  `tauri.conf.json`, `apps/desktop/package.json` and `Cargo.lock`, commits and tags
  `v<version>` on a clean `main`; the maintainer pushes. On the tag, the workflow first
  checks that the tag matches the files, builds every target as workflow artifacts only,
  then a single publish job, run when all builds succeeded, gathers the installers, names
  each macOS update bundle after its processor, writes `latest.json` itself (failing unless
  all six updater platforms are signed), `SHA256SUMS.txt` and notes made from the `feat`,
  `fix` and `perf` commits since the previous tag, and publishes the release. Versions with
  a `-` become pre-releases. The steps are in `docs/releasing.md`.
- **Consequences**: a release is all or nothing; a failed build leaves no partial release
  behind. Fixing a published release means a new patch version.

## ADR-054 — A static download page on GitHub Pages

- **Context**: the README is written for developers; people who only want the app need one
  page that offers the right installer for their system and explains the first-run
  warnings of unsigned builds.
- **Decision**: `site/index.html` is one self-contained HTML file (inline CSS, a small
  script, no framework, no external font or request) published to GitHub Pages by
  `.github/workflows/pages.yml`. `scripts/site/build.mjs` fills in the version and
  repository of the latest release, copies the README media, and fails if the page links
  to a file the release does not contain. The release workflow starts the page workflow
  once a release is published; changes to the page or the media on `main` redeploy it.
  The main button detects the system and processor in the browser; nothing is tracked.
- **Consequences**: download links point at the exact files of a tag, so a renamed build
  breaks the page build instead of a visitor's download. Pre-releases are never offered.

## ADR-055 — Refresh after a file change measured in CI; a 100 ms watcher window

- **Context**: the budgets ask for a refresh under 200 ms after a file change, which CI did
  not measure (ADR-045). Measured on the 100k-commit fixture (Windows 11, release build),
  a new file took 223 ms to show up in the status: 150 ms of quiet period before the
  watcher reported it, about 40 ms to check it against `.gitignore`, 35 ms of status.
- **Decision**: the watcher reports after 100 ms of quiet instead of 150 ms. Bursts of
  events (a checkout, a build) still arrive as one notification, since the window restarts
  with each event. The `perf_budget` example now also edits an untracked file five times
  (three in CI) and times the write to the end of the status read the notification
  triggers; CI fails above 250 ms for the median, leaving room for slower runners.
- **Consequences**: 173 ms on the same machine. The time the web view takes to fetch and
  draw the new status is not included; it does not grow with the size of the repository.

## ADR-056 — The whole app's memory measured by hand, the backend's in CI

- **Context**: the 400 MB budget covers the whole app, but CI measures only the backend
  heap (ADR-045). The web view runs in separate WebView2 (or WebKit) processes.
- **Decision**: the whole app is measured by hand before a release that touches the graph
  or the web view: the release build opens the 100k-commit fixture, a script drives the web
  view through its DevTools port to scroll the graph from the newest commit to the first
  one, and the private working set (what Task Manager shows as memory) of the app and all
  its child processes is summed. CI keeps checking the backend heap, which grows with the
  repository; the web view's share depends on the rows on screen, not on the history.
- **Consequences**: Windows 11 x64, release build of 0.1.0, seven processes: 188 MB once
  the repository is open, 249 MB right after scrolling the whole history, 227 MB ten
  seconds later; the JavaScript heap was 89 MB. A regression in the web view is caught
  only when someone measures, not on every push.

## ADR-057 — winget and a Homebrew cask in this repository, written from each release

- **Context**: Phase 6 lists package managers; none was set up, and users had to pick an
  installer by hand.
- **Decision**: `scripts/release/packages.mjs` writes the winget manifests
  (`AlexRoussel.Arbor`, the per-user NSIS installers of both processors, Git.Git as a
  dependency) and a Homebrew cask (both disk images) from the release's file names and the
  SHA-256 digests GitHub records, so nothing is downloaded. After a stable release, a job
  checks the cask with `brew style` and commits it to `Casks/` on `main`: the repository
  is its own tap (`brew tap alexroussel/arbor https://github.com/alexroussel/Arbor`), so
  there is no second repository or token to keep. With a `PACKAGES_TOKEN`, it also opens
  the winget pull request. Homebrew's main repositories are not an option yet: casks there
  must be notarized and well known, and `homebrew-core` takes no GUI apps. A formula built
  from source would avoid the first-launch warning but costs each user a Rust and Node
  toolchain and a ten-minute build, cannot install into `/Applications`, and fights the
  updater. Flathub is left for later: it needs its own app ID, Git inside the sandbox and
  the updater turned off.
- **Consequences**: a release reaches Homebrew at once and winget after its review. Until
  the app is notarized, macOS still asks to confirm the first launch after `brew install`.
  Tested on a Mac: the cask's Git dependency installed a second Git next to Apple's and let
  Homebrew's cleanup remove unrelated formulae, so the cask no longer depends on Git; a
  caveat says how to get it, and Arbor explains a missing or old Git itself.

## ADR-058 — Large chunks are split only where startup pays for them

- **Context**: the production build warned about chunks over 500 kB. The main chunk was
  1 MB because it carried the mock backend's demo data and xterm, which the desktop app
  either never uses or uses only once a terminal opens; Monaco (~4 MB) already loaded with
  the first diff.
- **Decision**: the mock and xterm are imported on demand, which brings the main chunk to
  about 700 kB. The rest is React, Radix, Motion and the app itself, read from disk by the
  webview rather than downloaded, so splitting it per view would add loading states for
  little gain. The warning limit is raised to 4.5 MB to sit above Monaco.
- **Consequences**: the build is quiet again. The warning now only fires for a chunk larger
  than Monaco, so watching the main chunk's size is a review matter.

## ADR-059 — One universal build for macOS

- **Context**: releases built three macOS apps: Apple silicon, Intel and universal. The
  universal one already holds the other two, so the download page asked people to pick a
  processor that a browser cannot detect (Safari reports Intel on Apple silicon), and the
  release needed three macOS runners, which GitHub sometimes lacks.
- **Decision**: only the universal app is built. Its disk image is the one macOS download
  and the Homebrew cask's only file, and its update bundle serves both `darwin-aarch64`
  and `darwin-x86_64` in `latest.json`, so installs of either earlier build keep updating.
- **Consequences**: downloads and updates are about twice as large on macOS (14 MB instead
  of 7 MB for 0.1.0), and a release has one macOS job instead of three. Intel Macs remain
  supported for as long as Rust and Tauri target them.

## ADR-060 — Very large rewrites are shown side by side

- **Context**: tested on a Mac, a file with 150,000 rewritten lines froze Arbor. The hunk and
  inline views draw every deleted line at once, on screen or not; the side-by-side view only
  draws the visible ones.
- **Decision**: above 2,000 deleted lines the diff opens side by side and the other two views
  are disabled, with a line saying why. The preferred view is kept for other files. A "file too
  large, show anyway" screen was rejected: it adds a click and still freezes afterwards.
- **Consequences**: staging, editing and searching work the same on these files. Above that
  size the word-level highlight may be missing, because its computation stops after a second.

## ADR-061 — One Homebrew tap for all the apps

- **Context**: this repository was its own Homebrew tap (ADR-057). With a second app doing the
  same, each app repeated the cask workflow, and users had to tap a URL per app.
- **Decision**: the cask lives in
  [alexroussel/homebrew-tap](https://github.com/alexroussel/homebrew-tap), which looks for new
  releases every four hours and updates it. The release workflow only handles winget and no
  longer needs a Mac for it. `tap_migrations.json` stays here to send installs made from the
  earlier tap to the new one.
- **Consequences**: `brew tap alexroussel/tap` needs no URL and serves every app. A release
  reaches Homebrew within a few hours instead of at once, and needs no token.
