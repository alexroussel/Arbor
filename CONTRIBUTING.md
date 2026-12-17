# Contributing to Arbor

Thanks for helping. Arbor is MIT-licensed; by sending a contribution you agree that it is
released under the same license.

## Before you start

- For a bug, open an issue with the steps to reproduce it, what you expected, your OS,
  the Arbor version you installed and `git --version`.
- For a feature, open an issue first so we can agree on the behaviour before you write
  code. [ROADMAP.md](ROADMAP.md) shows what is planned; work goes one phase at a time.
- Security problems: do not open a public issue. Use GitHub's "Report a vulnerability"
  (Security tab of the repository).

## Set up

Requirements: Node ≥ 22, pnpm, Rust stable, Git ≥ 2.40, and the
[Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```sh
pnpm install
pnpm dev:mock        # the interface in a browser, with a fake backend (no Rust needed)
pnpm tauri dev       # the full desktop app
pnpm fixtures        # test repositories in target/fixtures/
```

`pnpm dev:mock` is the quickest way to work on the interface: it serves fixture data from
`apps/desktop/src/ipc/mock.ts`.

## Where things are

| Folder                   | What                                                             |
| ------------------------ | ---------------------------------------------------------------- |
| `crates/arbor-core`      | Git logic, no UI: reads with `gix`, writes through the `git` CLI |
| `apps/desktop/src-tauri` | IPC commands, events, windows                                    |
| `apps/desktop/src`       | React app: `features/` (one folder per feature), `app/`, `lib/`  |
| `apps/desktop/src/i18n`  | All user-facing text, English and French                         |
| `packages/ui`            | Design system: tokens, themes, components                        |
| `docs/DECISIONS.md`      | Why things are the way they are (ADRs)                           |

## Rules

- **English everywhere** in code, comments, commits, docs and logs. The only exception is
  `apps/desktop/src/i18n/fr/*.json`. `pnpm check:lang` checks it.
- **User-facing text** goes in `src/i18n/en/*.json`, with the French version in
  `src/i18n/fr/*.json`.
- **IPC types** are written once in Rust and exported to TypeScript: after changing a
  command, run `cargo test -p arbor-tauri export_bindings`. Never edit
  `src/ipc/bindings.ts` by hand, and add the new command to the mock.
- **Git commands** in Rust get an integration test against a fixture repository.
- **Destructive operations** create a restore point first; force pushes use
  `--force-with-lease`.
- **No telemetry**, and no network request without an explicit user action.
- **Dependencies** must be under a license we can ship (`pnpm run licenses --check`).
- **Design**: no assets, names or text from other Git clients; icons come from Lucide or
  are drawn for Arbor.
- An open design question: choose the simplest option for the user and record it as an
  ADR in `docs/DECISIONS.md`.

## Before you open a pull request

```sh
pnpm format          # from the repository root
pnpm lint
pnpm typecheck
pnpm test
pnpm check:lang
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

For an interface change, add a screenshot (dark theme) to the pull request.

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), small and
atomic: `feat(graph): …`, `fix(staging): …`, `docs: …`, `chore(ci): …`.

## Releases

Maintainers release with `pnpm run release <version>` and a tag push: see
[docs/releasing.md](docs/releasing.md).

## Licenses

Arbor is under the [MIT license](LICENSE). The software it ships and their licenses are
listed in Help > Third-party licenses; `pnpm run licenses` writes that list to
`apps/desktop/public/third-party-licenses.txt`, and release builds do it on their own.
