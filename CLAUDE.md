# CLAUDE.md — Arbor

Arbor is an open-source (MIT) desktop Git client with a highly visual commit graph.
Layout, flows and features are inspired by GitKraken Desktop 12.x; **no assets, names,
logos or marketing text from it may ever be used**. The product name lives in a single
constant: `APP_NAME` in `apps/desktop/src/app/brand.ts` and `arbor_core::APP_NAME`.

## Hard rules

- **Everything committed is in English**: code, comments, commits, branches, PRs, docs,
  logs, error messages, CI job names. The only exception is `apps/desktop/src/i18n/fr/*.json`.
  `pnpm check:lang` enforces it (runs in CI).
- One phase at a time (see `ROADMAP.md`). Do not start phase N+1 until every acceptance
  criterion of phase N is checked.
- Conventional Commits, small and atomic: `feat(graph): …`, `fix(staging): …`, `chore(ci): …`.
- Every Rust Git command gets an integration test against a fixture repo.
- Undecided matters: pick the simplest option for the end user, record a short ADR in
  `docs/DECISIONS.md`, keep going.
- Icons: Lucide + in-house SVG only. Never a kraken, octopus or tentacle.
- No telemetry. No network request without an explicit user action or a user-connected integration.
- Destructive operations create a restore point first (`refs/arbor/backup/…` or safety stash).
- Force push is always `--force-with-lease`.

## Layout

```
apps/desktop/            Tauri 2 + React 19 app
  src/app/               shell, layout, routing of views, brand constants
  src/features/          one folder per feature (welcome, graph, staging, …)
  src/ipc/               generated bindings (bindings.ts, do not edit) + mock backend
  src/i18n/{en,fr}/      UI strings (all user-facing text goes here)
  src/lib/               small framework-free helpers (fuzzy match, commands registry)
  src-tauri/             crate `arbor-tauri`: IPC commands, events, windows
crates/arbor-core/       pure Git logic, no Tauri dependency (git_exec, repo, store, …)
packages/ui/             design system: CSS tokens, themes, styled Radix components
scripts/fixtures/        fixture repository generators (Node, uses the git CLI)
scripts/check-lang.mjs   "no French outside i18n/fr" guard
docs/                    DECISIONS.md, architecture.md, reference/ (user screenshots)
```

## Commands

| Task                                | Command                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| Install                             | `pnpm install`                                                                          |
| Frontend in a browser with mock IPC | `pnpm dev:mock` (http://localhost:1420)                                                 |
| Desktop app (dev)                   | `pnpm tauri dev`                                                                        |
| Desktop build                       | `pnpm tauri build`                                                                      |
| Frontend tests                      | `pnpm test`                                                                             |
| Lint + format check (TS)            | `pnpm lint` / `pnpm format:check`                                                       |
| Typecheck                           | `pnpm typecheck`                                                                        |
| Rust tests                          | `cargo test --workspace` (or `cargo nextest run --workspace`)                           |
| Rust lint                           | `cargo clippy --workspace --all-targets -- -D warnings` / `cargo fmt --all --check`     |
| Regenerate TS bindings              | `cargo test -p arbor-tauri export_bindings` (writes `apps/desktop/src/ipc/bindings.ts`) |
| Fixture repos                       | `pnpm fixtures [name…]` (output in `target/fixtures/`)                                  |
| Language guard                      | `pnpm check:lang`                                                                       |

## Architecture summary

- **Reads** (graph, refs, diff, status) use `gix`; **writes and network** use the system
  `git` binary through `arbor_core::git_exec` only (`LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`,
  timeout, cancellation, `--progress` streaming).
- One write operation at a time per repository; reads stay concurrent. Operations emit
  `op:start | op:progress | op:done | op:error` events.
- IPC types are defined once in Rust (`serde` + `specta`) and exported to TypeScript via
  `tauri-specta`. Never hand-write an IPC type in TS.
- Frontend state: Zustand for UI state, TanStack Query for backend data.
- The frontend runs in a plain browser when `window.__TAURI_INTERNALS__` is absent (or with
  `VITE_MOCK_IPC=1`): `src/ipc/mock.ts` serves fixture data. Keep the mock in sync with every
  new command — it powers visual regression and README media.
- Persistence: SQLite (`rusqlite`) in the OS config dir. Secrets: OS keyring only.

## Style

- TypeScript strict, no `any`. Rust edition 2021, `clippy -D warnings`.
- UI: dark theme first, 13 px base, radius 6 px, surfaces separated by background shades.
  Fonts are bundled (Inter, JetBrains Mono) — never fetched at runtime.
- Animations 120–220 ms via Motion, honour `prefers-reduced-motion`.
- Prefer skeletons to spinners, toasts for success, banners for states to resolve.
- After each UI feature: run the app, screenshot, compare with `docs/reference/` and the spec.
