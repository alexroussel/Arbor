<p align="center">
  <img src="apps/desktop/public/arbor.svg" width="88" alt="Arbor logo" />
</p>

<h1 align="center">Arbor</h1>

<p align="center">
  <strong>See your Git history as a living tree.</strong><br />
  A fast, visual, open-source Git client for Windows, macOS and Linux, on x64 and ARM64.
</p>

<p align="center">
  <a href="https://github.com/alexroussel/Arbor/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/alexroussel/Arbor/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-3b82f6" /></a>
  <img alt="Windows, macOS, Linux" src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-64748b" />
  <img alt="No telemetry" src="https://img.shields.io/badge/telemetry-none-22c55e" />
</p>

<p align="center">
  <img src="docs/media/tour.gif" width="900" alt="Browsing the commit graph, opening a change, staging it and writing a commit message" />
</p>

> **Status: first release (0.1).** Every phase of [ROADMAP.md](ROADMAP.md) is built; expect
> rough edges and please [report them](https://github.com/alexroussel/Arbor/issues).

## Download

Get the installer for your system from **[the download page](https://alexroussel.github.io/Arbor/)**, or pick a file below.

<p>
  <a href="https://github.com/alexroussel/Arbor/releases/latest"><img alt="Download for Windows" src="https://img.shields.io/badge/Windows-.exe%20%C2%B7%20.msi-0078d4?style=for-the-badge" /></a>
  <a href="https://github.com/alexroussel/Arbor/releases/latest"><img alt="Download for macOS" src="https://img.shields.io/badge/macOS-.dmg-111827?style=for-the-badge" /></a>
  <a href="https://github.com/alexroussel/Arbor/releases/latest"><img alt="Download for Linux" src="https://img.shields.io/badge/Linux-AppImage%20%C2%B7%20.deb%20%C2%B7%20.rpm-f59e0b?style=for-the-badge" /></a>
</p>

| System  | Installers                        | Processors                      |
| ------- | --------------------------------- | ------------------------------- |
| Windows | `-setup.exe` (per user) or `.msi` | x64, ARM64                      |
| macOS   | `.dmg`                            | Apple silicon, Intel, Universal |
| Linux   | `.AppImage`, `.deb`, `.rpm`       | x64, ARM64                      |

On macOS, Homebrew can install it:

```sh
brew tap alexroussel/arbor https://github.com/alexroussel/Arbor
brew install --cask alexroussel/arbor/arbor
```

winget and Flathub are not available yet. Installers may be
unsigned until code-signing certificates are set up: see [docs/signing.md](docs/signing.md)
for what your system will ask. Arbor needs Git 2.40 or later on your `PATH`.

## Features

<table>
  <tr>
    <td width="50%">
      <b>A graph you can read</b><br />
      Colored lanes, avatars, branch and tag pills, stashes and other worktrees' changes
      in place. Smooth on 100,000-commit histories.
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/media/graph-light@2x.png" />
        <img src="docs/media/graph-dark@2x.png" alt="Commit graph" />
      </picture>
    </td>
    <td width="50%">
      <b>Every commit, one click away</b><br />
      Message, author, parents and changed files of any commit; search the history with
      <kbd>Ctrl/⌘ F</kbd>.
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/media/commit-light@2x.png" />
        <img src="docs/media/commit-dark@2x.png" alt="Commit details" />
      </picture>
    </td>
  </tr>
  <tr>
    <td>
      <b>Stage by file, hunk or line</b><br />
      A diff editor with hunk, inline and split views; amend, sign or push right from the
      commit box.
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/media/diff-light@2x.png" />
        <img src="docs/media/diff-dark@2x.png" alt="Diff and staging" />
      </picture>
    </td>
    <td>
      <b>Conflicts without fear</b><br />
      Arbor predicts conflicts before a merge, then lets you pick lines from each side
      with the mouse. Everything is undoable.
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/media/conflict-light@2x.png" />
        <img src="docs/media/conflict-dark@2x.png" alt="Merge tool" />
      </picture>
    </td>
  </tr>
  <tr>
    <td>
      <b>Keyboard first</b><br />
      A command palette for every action, branch and file (<kbd>Ctrl/⌘ P</kbd>), and
      shortcuts you can change.
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/media/palette-light@2x.png" />
        <img src="docs/media/palette-dark@2x.png" alt="Command palette" />
      </picture>
    </td>
    <td>
      <b>Agents in their own worktrees</b><br />
      Run coding agents side by side, each on its own branch, and follow them from one
      view.
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/media/agents-light@2x.png" />
        <img src="docs/media/agents-dark@2x.png" alt="Agents view" />
      </picture>
    </td>
  </tr>
</table>

And also: visual interactive rebase, cherry-pick and revert, file history and blame,
submodules, Git LFS, worktrees, Git Flow, GPG/SSH signing, an integrated terminal, pull
requests and issues from GitHub, GitLab, Bitbucket, Azure DevOps and Jira, an inbox across
repositories, and AI help (commit messages, explanations) that runs **only on your
machine** through Ollama or another local server.

## Why Arbor?

- **Visual first.** The graph is the heart of the app, not a side panel.
- **Approachable.** Merge, rebase or resolve a conflict without knowing a command. Risky
  actions say what they will do, take a restore point first, and can be undone.
- **Fast and native.** Tauri and Rust; a small download, a cold start well under a second,
  native ARM64 builds on all three systems.
- **Private.** No telemetry, no account needed, no network request you did not ask for.
  Secrets live in your OS keyring.
- **Open.** MIT-licensed, built in the open, every design decision written down in
  [docs/DECISIONS.md](docs/DECISIONS.md).

## How it compares

Arbor is young. Here is where it stands, honestly:

|                         | Arbor today                                                       |
| ----------------------- | ----------------------------------------------------------------- |
| Price and license       | Free, MIT, for any use                                            |
| Accounts                | None needed; hosting accounts only for pull requests and issues   |
| Telemetry               | None                                                              |
| AI                      | Optional, local only; nothing leaves your machine                 |
| Maturity                | First release: expect rough edges, and report them                |
| Signed installers       | Not yet                                                           |
| Hosting providers       | GitHub is tested against a real account; the others against fakes |
| Very large repositories | Graph tested to 100,000 commits                                   |

If you need a mature client with signed builds today, or deep integration with a hosting
service, a long-established client may suit you better for now.

## Quick start

1. Install Git 2.40 or later, then Arbor.
2. Open a folder, clone a URL, or start a new repository from the welcome screen. On
   Windows, **Open with Arbor** is also in the context menu of folders; on macOS, drop a
   folder on Arbor's Dock icon or run `open -a Arbor <folder>`.
3. Click a commit to see it; click **Work in progress** to stage and commit.
4. Not sure what an action does? Turn on learning mode in Preferences, or take the tour
   from the Help menu.

## Shortcuts

<kbd>Ctrl</kbd> on Windows and Linux, <kbd>⌘</kbd> on macOS. All of them can be changed in
Preferences > Shortcuts (<kbd>Ctrl/⌘ /</kbd>).

| Action                           | Keys                                                          |
| -------------------------------- | ------------------------------------------------------------- |
| Command palette                  | <kbd>Ctrl/⌘ P</kbd>                                           |
| Open a repository                | <kbd>Ctrl/⌘ O</kbd>                                           |
| New tab / close tab              | <kbd>Ctrl/⌘ T</kbd> / <kbd>Ctrl/⌘ W</kbd>                     |
| Search commits                   | <kbd>Ctrl/⌘ F</kbd>                                           |
| Undo / redo                      | <kbd>Ctrl/⌘ Z</kbd> / <kbd>Ctrl Y</kbd>, <kbd>⌘ Shift Z</kbd> |
| Stage all                        | <kbd>Ctrl/⌘ Shift S</kbd>                                     |
| New branch from HEAD             | <kbd>Ctrl/⌘ Shift B</kbd>                                     |
| Go to HEAD                       | <kbd>Ctrl/⌘ Shift H</kbd>                                     |
| Toggle left panel / commit panel | <kbd>Ctrl/⌘ J</kbd> / <kbd>Ctrl/⌘ K</kbd>                     |
| Terminal                         | <kbd>Alt/⌥ T</kbd>                                            |
| Inbox                            | <kbd>Ctrl/⌘ Shift I</kbd>                                     |
| Refresh                          | <kbd>F5</kbd>, <kbd>⌘ R</kbd> on macOS                        |
| Zoom in / out / reset            | <kbd>Ctrl/⌘ +</kbd> / <kbd>-</kbd> / <kbd>0</kbd>             |

## Build from source

Requirements: Node ≥ 22, pnpm (`npm install -g pnpm`: Node 25 and later no longer ship
Corepack), Rust stable, Git ≥ 2.40, and the
[Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system.

```sh
pnpm install
pnpm tauri dev       # run the desktop app
pnpm tauri build     # build an installer for this machine
pnpm dev:mock        # the interface alone, in a browser, with demo data
```

The screenshots and the animation above come from `pnpm media`, which drives the demo
data with Playwright: no real repository or person appears in them.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has
the setup, the rules and the checks to run; [CLAUDE.md](CLAUDE.md) describes the
architecture.

## License

[MIT](LICENSE). The third-party software Arbor ships, and their licenses, are listed in
Help > Third-party licenses.
