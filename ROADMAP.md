# Arbor Roadmap

Each phase ends with **acceptance criteria (AC)**. A phase is done only when every AC is
checked (green tests + visual check). Deviations are noted inline with `> Note:`.

Legend: `[x]` done · `[ ]` to do · `[~]` partially done (see note)

---

## Phase 0 — Foundations

- [x] Monorepo: `apps/desktop` (Tauri + React), `crates/arbor-core`, `crates/arbor-tauri`
      (in `apps/desktop/src-tauri`), `packages/ui`, `scripts/fixtures`
- [x] Fixture generators: linear, 50 branches, criss-cross merges, 100k commits, conflicts,
      submodules, LFS, worktrees, renames
- [x] CI: lint + tests on `ubuntu-latest`, `windows-latest`, `macos-latest`
- [x] CI: release build matrix incl. ARM runners (`macos-15`, `windows-11-arm`, `ubuntu-24.04-arm`)
- [x] CI: "no French outside `i18n/fr`" guard
- [x] Frontend "mock IPC" mode working in a plain browser
- [x] Git detection at startup (min 2.40) + help screen with per-OS install links
- [x] `git_exec` module: `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, timeout, cancellation, progress streaming
- [x] SQLite store for recent repositories
- [x] Welcome screen (new tab): open, clone, init, recent repos with search (`Ctrl/Cmd + Alt + F`)
- [x] i18n (English + French), bundled Inter + JetBrains Mono, dark/light/high-contrast tokens

**AC**

- [x] `pnpm tauri build` produces a native artifact for all 6 targets in CI > Note: release workflow run 47075781052 built every target (macOS aarch64, x86_64 and > universal; Windows x64 and ARM64; Linux x64 and ARM64), unsigned.
- [x] Cold start < 1.5 s on an average machine > Note: release build on Windows 11 x64: 340–349 ms from process start to the first > IPC call of the mounted frontend (3 runs). Binary 6.4 MB, NSIS installer 2.6 MB.
- [x] `cargo test` and `pnpm test` are green > Note: 18 Rust tests (unit + integration on generated repos), 34 frontend tests, > clippy `-D warnings`, rustfmt, ESLint, Prettier, tsc and the language guard all pass.

---

## Phase 1 — Core: graph, staging, commit, sync

### 1.1 Repositories and tabs

- [x] Open (folder picker, drop a folder on the window, CLI argument `arbor /path`)
- [x] Clone (URL, folder, optional shallow depth, live progress)
- [x] Init (with `.gitignore` and license templates)
- [x] Tabs: one tab = one repo; reorder by drag; dropdown of all open repos; hover = full path
- [x] Tab context menu: rename (alias), close others, open in file manager / terminal / editor
- [x] `Ctrl/Cmd + T` new tab, `Ctrl/Cmd + W` close, `Ctrl/Cmd + 1…9` go to tab
- [x] Restore tabs on relaunch
- [x] Repository manager: sortable list (resizable columns), project folders, scan a parent folder (`Ctrl/Cmd + Shift + O`)

### 1.2 Commit graph

- [x] Stable lane algorithm in Rust; first-parent straight; lane 0 = current or pinned branch
- [x] Bézier curves for merges/forks; stable color per branch; freed lanes reused
- [x] Incremental load: first 2,000 commits immediately, rest in background > Note: the full layout is computed once in Rust (~360 ms for 100k commits), rows are > then streamed in chunks of 500 as the user scrolls.
- [x] Nodes: commit with avatar (initials by default), smaller merge node, dashed WIP node with
      file counters, rounded-square stash node, one WIP node per dirty worktree > Note: other dirty
      worktrees show a dashed "WIP · name" label with their change count on the commit they have
      checked out (counts refresh every 15 s, other worktrees are not watched).
- [x] Columns: Branch/Tag, Graph, Message (+ Author, Date, SHA, Changes); show/hide, reorder,
      resize; persisted per repo; author filter > Note: the author filter is "Show commits by …" in
      the commit menu; Changes is off by default (it asks git for line counts of visible rows).
- [~] Ref labels: lane-colored pills, local/remote icons, ✓ checked-out, ahead/behind badges,
  PR icon, tag icon, "+N" overflow on hover > Note: PR icon comes with phase 3 integrations.
- [x] Interactions: click, Shift+click range (combined diff), Ctrl/Cmd+click compare,
      double-click checkout, ghost branch on hover, branch highlight on hover,
      hide/solo branch or remote, pin to lane 0, "Go to HEAD", dim merges,
      hide tags/remotes/stashes, comfortable (28 px) / compact (22 px) density, keyboard nav > Note: done: click, Shift/Ctrl selection, branch highlight on hover, Go to HEAD, > keyboard nav, density and dim-merges settings, hide/solo branch, pin to lane 0, Ctrl/Cmd+click compare, hiding all > tags/remotes/stashes, double-click checkout, ghost branch on hover.
- [x] Search `Ctrl/Cmd + F` with `@me`, `message:`, `author:`, `sha:`, `file:`, `change:`,
      `type:stash`, `after:`, `before:`; highlight + counter; filter mode
- [x] Commit context menu (checkout, branch here, worktree here, tag, cherry-pick, revert,
      reset soft/mixed/hard with preview, rebase, interactive rebase, compare with HEAD/WIP,
      copy SHA/message/remote link, create patch) > Note: checkout, branch here, worktree here, tag here, reset soft/mixed/hard with preview (journaled,
      restore point before hard), compare with HEAD and WIP, copy SHA/message/remote link and save as patch done. Cherry-pick,
      revert and rebase come with their phase 2.2/2.3 UI; compare with WIP lists the tracked files that differ from the working tree.
- [~] Branch context menu (checkout, merge, rebase, interactive rebase, push, pull, set
  upstream, rename, delete local/remote/both, create PR, copy name, hide, solo, pin) > Note: everything but create PR (phase 3) works.
  Push and pull also work on a branch that is not checked out (pull is a fast-forward only, refused when the branch
  diverged); "delete both" removes the local branch (with a restore point) and its upstream after one typed confirmation.

### 1.3 Left panel (List mode)

- [x] Filter (`Ctrl/Cmd + Alt + F`), fuzzy, `origin/` or `origin:` remote filter
- [~] Sections: Local, Remote, Pull Requests, Issues, Teams (phase 3), Tags, Stashes,
  Submodules, Worktrees; collapsible, resizable, hideable, maximize on double-click, counters > Note: Local, Remote, Worktrees, Tags, Stashes, Submodules (shown when there are some) with
  counters, collapsible; worktrees can be created, opened in a tab, removed or pruned; submodules
  initialized/updated or opened. PRs, Issues and Teams sections came with phase 3.
- [x] Folder tree for `/` branches, collapsed state persisted
- [x] Multi-select delete with confirmation listing the branches (Ctrl/Cmd or Shift + click in the left panel; undone in one step)
- [x] "+" button on each section header
- [x] `Ctrl/Cmd + J` toggle, resizable

### 1.4 Commit panel (right)

- [x] WIP mode: Unstaged / Staged lists, stage/unstage all, per-file hover button, `S`/`U`,
      `Ctrl/Cmd + Shift + S`; path/tree view toggle; discard via trash icon with
      `arbor-backup` safety stash (7 days); renames as one entry > Note: the tree view (shared by
      commit and range file lists) merges single-folder chains and stages a whole folder on hover.
- [x] Message: Summary with 72-char soft warning, Description, draft per branch
- [x] Options: Amend, Sign, Skip hooks, Push after commit, Co-authors autocomplete > Note: co-authors are suggested from the authors of the last 5,000 commits.
- [x] Main button "Commit changes to `<branch>`" (`Ctrl/Cmd + Enter`)
- [x] Commit mode: short SHA, author, dates, clickable parents, Markdown message, files with
      stats, quick actions > Note: quick actions: branch, checkout, tag, reset, compare with HEAD,
      copy link, save as patch.
- [x] Range mode: commit list + combined files
- [x] `Ctrl/Cmd + K` toggle, resizable

### 1.5 Diff viewer (Monaco)

- [x] Hunk / Inline / Split modes (persisted); syntax highlight, word diff, minimap, wrap,
      prev/next change, search, ignore whitespace
- [x] Stage / unstage / discard per hunk and per line
- [x] Images: side-by-side, slider, difference; binaries: metadata (SVG can switch between the image and text views)
- [x] Edit in built-in editor (`Ctrl/Cmd + S`); open in external editor / diff tool > Note: from the file context menu and the diff header; the diff tool is chosen in
      Preferences (see ADR-016).

### 1.6 Sync and branches

- [x] Pull menu (fetch all, ff if possible, ff only, rebase) — choice becomes default
- [x] Push (offer upstream creation; force only with lease, double confirmation)
- [x] Inline branch creation in the graph; Stash / Pop buttons > Note: the ghost "+ Branch" label of a hovered commit opens an inline name field.
- [x] Auto-fetch (off, 1, 5, 10, 30 min) + "last fetch X min ago" > Note: off by default (ADR-013).
- [x] Remote branch checkout creates tracking branch; auto-stash on checkout
- [x] Stash: create (message, include untracked), apply, pop, drop, diff, rename > Note: selecting a stash lists its changes, untracked files included.
- [x] Tags: create, push, delete local/remote
- [x] Remotes: add, rename, edit URL, remove, fetch one > Note: from the Remote section of the left panel (+ button and context menu).
- [x] Auth via credential helpers / SSH agent; clear auth error screen with "Configure"

### 1.7 Undo / Redo

- [x] Operation journal (reflog + ref snapshots) for checkout, commit, amend, branch
      create/delete/rename, merge, rebase, reset, cherry-pick, drop, discard > Note: reset is journaled (a hard reset's restore point comes back on undo); merge, rebase and
      cherry-pick get their entries with their phase 2 UI; > pulls are journaled as branch moves. The journal lives for the session.
- [x] Toolbar buttons + `Ctrl/Cmd + Z` / `Ctrl/Cmd + Shift + Z` (not in text fields)
- [x] Undo tooltip names the exact action; non-undoable ops flagged in confirmations

### 1.8 Command palette and shortcuts

- [x] `Ctrl/Cmd + P` fuzzy palette: actions, branches, files, repos, tabs, preferences,
      "Open in…" detected IDEs; frequency ranking
- [x] Shortcuts screen (`Ctrl/Cmd + /`) with rebinding > Note: in Preferences › Shortcuts; conflicts offer to take the key over.

### 1.9 Status bar and preferences

- [x] Status bar: Launchpad summary slot, running op with progress + cancel, zoom selector > Note: the summary slot shows the inbox (phase 3).
- [~] Preferences: General, Profiles, Appearance, Editor, Git, Terminal, External tools,
  Integrations, AI, Shortcuts, Language, Advanced; search > Note: screen, search and the
  General, Appearance, Editor, Git, Language, Shortcuts and Advanced sections
  done; Profiles, Terminal, External tools, Integrations and AI arrive with their features.

**AC Phase 1**

- [x] 100k commits / 300 branches fixture: graph visible < 1 s, scrolling at 60 fps > Note: release build, Windows 11 x64, `arbor <fixture>`: first rows requested 894 ms after > process start without a commit-graph, 636 ms once Arbor has written it (ADR-012); layout > 354 ms / 102 ms. Scrolling measured on the production frontend with 100,200 synthetic > rows (`?mock-large`): every frame at the display rate (8.3 ms, 120 Hz), max 8.5 ms, even > at 900 px per frame.
- [x] Clone, branch, edit, stage one line, commit, push, undo everything — no terminal > Note: done in the Windows desktop app against a local bare remote, and covered by > `crates/arbor-core/tests/workflow.rs`. The pass fixed a stale line selection after staging > and "Never fetched" shown for a fresh clone.
- [~] Visually checked in dark and light themes, at 100 % and 200 % zoom > Note: checked in Chromium (the WebView2 engine) on the mock backend, with an automated > contrast and overflow audit of every visible text. Fixed: tertiary text and light-theme > untracked files under 3:1 (now guarded by `contrast.test.ts`), graph header painted over > the right panel, file lists running under the commit form, side panels squeezing the > diff, and dialogs sized in `vh`, which CSS zoom does not scale (now guarded by > `viewportUnits.test.ts`). Re-checked in the Windows desktop app (WebView2), which also fixed the graph keeping > the previous theme until the next redraw and the diff header and hunk bar overflowing at > 200 %. Still to do: the WebKit webviews (macOS, Linux).

---

## Phase 2 — Advanced operations, all visual

- [x] 2.1 Drag & drop: branch→branch menu (merge, rebase, interactive rebase, fast-forward,
      create PR, reset), local→remote (push, force with lease, ff), commits→branch
      (cherry-pick), stash→WIP (apply), file→terminal (insert path)
      _"Create PR" came with the integrations of phase 3 (ADR-026)._
- [x] 2.2 Merge (commit / ff / squash) with dry-run conflict prediction badge; rebase with
      pause banner (step n/m — continue, skip, abort); multi cherry-pick; single-file
      cherry-pick; revert incl. merge commits (parent choice explained)
- [x] 2.3 Visual interactive rebase: Pick/Reword/Squash/Fixup/Drop (`P R S F D`), drag to
      reorder, reword modal, squash message preview, live result graph, start/reset/cancel,
      undo afterwards; disabled on merge commits with explanation
- [x] 2.4 Merge tool: conflict list with "2/5 resolved", take all ours/theirs, 3-pane view
      (ours, theirs, editable output), per-hunk/per-line checkboxes, take both (order),
      prev/next conflict, base toggle, mark resolved, open in external tool
- [x] 2.5 File history (rename-aware) and blame (age color bar, jump to commit); folder history
- [x] 2.6 Submodules, Git LFS, worktrees (grouped tabs), Git Flow, GPG/SSH signing with
      verified badge, hooks output panel, `.gitignore` actions, patches, profiles, SSH key generation > Note: Git Flow is native (git-flow settings compatible), LFS goes through `git lfs`, > profiles override the identity with `-c` (ADR-021 to ADR-023). Checked in the mock and, > through IPC and screenshots, in the desktop app on a generated repository.
- [x] 2.7 Integrated terminal (`Alt/Option + T`): multiple tabs per repo/worktree, OS shell,
      dimmed when unfocused, graph refresh after git commands, simple git completion (bonus) > Note: checked in the mock and in the Windows desktop app (PowerShell): a branch created > in the terminal appears in the graph, Tab completes branch names (ADR-024).

**AC Phase 2**

- [x] Beginner resolves 3 conflicts on the "conflicts" fixture with the mouse only
- [x] 10-commit interactive rebase (reorder + squash + reword + drop) by drag & drop, then Undo
- [x] Every context menu of section 1.2 works > Note: every entry checked in the mock; the new ones (pull/push a branch that
      is not checked out, delete local and remote, rebase onto a commit) in the Windows desktop app too. Create PR waits on phase 3.

---

## Phase 3 — Hosting integrations, PRs, issues, Launchpad

- [~] Providers: GitHub (+ Enterprise), GitLab (+ self-managed), Bitbucket Cloud, Azure DevOps,
  Gitea/Forgejo (bonus); OAuth device flow (no embedded client secret) or PAT; tokens in OS keyring > Note: accounts for all five providers in Preferences > Integrations (ADR-025): device
  flow for GitHub and GitLab, tokens everywhere, credentials in the OS keyring only. Checked in the Windows app
  against a local fake provider and api.github.com. Arbor's own GitHub OAuth application is built in; browser sign-in to
  github.com checked with a real account.
- [x] Connected account: real avatars, remote repo list to clone, add SSH key, provider icons > Note: avatars and in-house
      provider monograms; the clone dialog lists the account's repositories (search, HTTPS or SSH) on all five providers,
      checked with a real GitHub account; Preferences > Integrations and the SSH key dialog send a `~/.ssh` public key to
      GitHub, GitLab, Gitea or Bitbucket (tested against a fake provider). Azure DevOps has no public API for SSH keys:
      they are added on its website.
- [x] Pull requests: filtered list, CI status, reviewers, labels, drafts; create from drag & drop
      / menu / after push; PR view (description, commits, files, comments, approve, request
      changes, merge/squash/rebase); one-click checkout; "merged" pill + cleanup > Note: GitHub
      and GitHub Enterprise (ADR-026): left-panel section, creation from drag & drop, branch
      menu, "+" and the post-push toast (pushes first), checkout (forks into `pr/N`), PR view in
      place of the graph, review, comment, merge with the head guard, "merged" pill and branch
      cleanup. Listing and the PR view checked with a real account; writes (create, review,
      merge) tested against a fake GitHub and the mock only. Other providers come later.
- [x] Stacked PRs on GitHub > Note: ADR-027: stacks read from open PRs (left panel indents them,
      the PR view lists them), new PRs target the nearest PR branch, "Restack" after the PR below
      merged (rebase --onto, push with lease, base change), cleanup moves PRs stacked on a merged
      branch. Checked in the mock and against a fake GitHub; a real restack still to try.
- [x] Issues: GitHub, GitLab, Jira Cloud (+ Linear, Trello bonus); create; branch from issue
      (`feature/123-short-title`); branch ↔ issue link > Note: GitHub and GitLab (ADR-028), Jira
      Cloud (ADR-029): left-panel section, creation, branch from an issue, link in the branch
      config, `#N` / `ORC-12` pill, `Closes #N` in the pull request. GitHub listing checked with a
      real account; creation, GitLab and Jira against fake providers and the mock (no Jira
      account to try). Linear and Trello (bonus) not done.
- [x] Launchpad: PRs and issues across repos grouped by state, filters, pin, snooze, status-bar summary > Note: called "Inbox" in the app (ADR-030). GitHub, GitLab and Jira Cloud; GitHub query > checked with a real account (no item to show), groups against fake providers and the mock.
- [x] Local workspaces: group repos, status table, fetch/pull all, clone all
      (ADR-031: a workspace is a repository-manager project folder)
- [x] Teams: who works on what, overlapping-files warning
      (ADR-033: read from the fetched remote branches; Teams section in the left panel,
      warning banner in the commit panel)

**AC Phase 3**

- [x] GitHub device-flow sign-in with no secret written to disk > Note: real github.com account; the token is only in the Windows
      Credential Manager, `arbor.db` holds none.
- [x] PR created by drag & drop in < 15 s > Note: real github.com account, a throwaway private
      repository: branch dropped on `main`, prefilled dialog, PR open 13.9 s after the drag
      started (driven over CDP); the inbox then listed it with its local clone.
- [x] Launchpad shows PRs from 3 different repos > Note: the mock inbox shows pull requests
      from 4 GitHub repositories and 1 GitLab project.

---

## Phase 4 — 100 % local AI (Ollama) and agent sessions

- [x] Provider: Ollama (configurable URL) + local OpenAI-compatible servers; host must be
      local/private (warning otherwise); no cloud AI calls
- [x] Setup screen: detection, installed models, pull recommended model with progress,
      model per task, latency test, RAM-based recommendations; global AI toggle
- [x] Features: commit message (Conventional Commits aware), explain commit / branch,
      stash message, PR title & description, conflict resolution suggestion per hunk,
      Commit Composer (drag hunks between proposed commits, undoable)
- [x] Large diffs: exclude lockfiles/generated, chunking, streaming, cancel
- [x] Agents view (`List | Agents`): worktree cards with status; new agent session creates
      worktree, runs setup commands, launches detected agent CLI in a terminal tab; start from
      issue; sort/filter/search; card menu; live status via opt-in Claude Code hooks

**AC Phase 4**

- [x] Commit message generated in < 10 s with a small model, zero non-localhost requests (tested)
- [x] Three parallel agent sessions visible in the Agents view (tested in the app: three
      worktrees, Claude Code hooks reporting "waiting" and "working", one OpenCode session)

---

## Phase 5 — Onboarding and polish

- [x] First-run onboarding: language, theme, Git identity, git & SSH detection, optional
      provider sign-in, 5–7 step guided tour on a generated demo repo
- [x] Learning mode: richer explanations, animated diagrams, equivalent git command shown
- [x] Human error messages for common git errors + fix button
- [x] Accessibility: full keyboard nav, visible focus, screen-reader panels (parallel
      accessible list for the graph), AA contrast
- [x] Performance budgets enforced in CI (open time, memory < 400 MB on 100k, binary < 40 MB)
- [x] Native OS menus, per-OS shortcuts, custom title bar with correct drag regions

---

## Phase 6 — Distribution

- [x] Installers: `.dmg` (Universal, aarch64, x86_64), NSIS `.exe` + `.msi` (x64, ARM64),
      AppImage, `.deb`, `.rpm` (x64, aarch64), Flatpak (bonus)
- [x] Auto-update via Tauri updater + GitHub Releases, signed updates > Note: ADR-053: `pnpm run release` and a tag push publish the release, its > `latest.json` and checksums from one job; see `docs/releasing.md`.
- [x] Code-signing docs (Apple notarization, Windows signing) with CI secrets; unsigned dev builds still work
- [x] `arbor://` URL scheme; "Open with Arbor" in file explorers
- [x] `CONTRIBUTING.md`, MIT license, third-party license list (`cargo about` + `license-checker`)
- [x] Showcase README: logo, tagline, badges, hero GIF, per-OS download buttons, package
      manager commands, feature grid with GIFs/screenshots, Why Arbor?, honest comparison,
      quick start, shortcuts, build from source, contributing, license
- [x] Reproducible media: `scripts/screenshots/` demo repo generator, Playwright captures in
      mock IPC mode (1440×900, dark + light, @2x), scripted GIFs (< 5 MB) + MP4/WebM,
      single `pnpm media` command, assets in `docs/media/`, no real personal data > Note: ADR-051: the mock's demo data stands in for a demo repository generator.

---

## Cross-cutting requirements (tracked continuously)

- [x] Never lose work: restore points before destructive ops + "Recovery" screen > Note: ADR-052: Repository > Restore points lists them and brings each back as a stash, a > new branch or copied file content. Checked in the mock; integration tests cover each kind.
- [x] Strict CSP, minimal Tauri permissions per window, sanitized Markdown > Note: the webview may only listen to events, open https links and reveal a file; > folder pickers open from Rust. Commit messages render as React elements, never HTML.
- [x] No telemetry
- [x] Performance budgets: cold start < 1.5 s, 100k repo graph < 1 s, 60 fps scroll,
      refresh < 200 ms after file change, memory < 400 MB > Note: ADR-055: refresh measured
      in CI (173 ms on the 100k fixture). ADR-056: the whole app peaks at 249 MB after
      scrolling the 100k-commit history to its first commit.
