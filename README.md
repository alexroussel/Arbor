<p align="center">
  <img src="apps/desktop/public/arbor.svg" width="96" alt="Arbor logo" />
</p>

<h1 align="center">Arbor</h1>

<p align="center">A fast, highly visual, open-source Git client for Windows, macOS and Linux — x64 and ARM64.</p>

> **Status: early development (phase 0 — foundations).** Nothing to download yet.
> See [ROADMAP.md](ROADMAP.md) for what is planned and what is done.

![Welcome screen (dark theme)](docs/screenshots/phase-0/welcome-dark.png)

## Goals

- **Visual first** — the colored commit graph is the heart of the app.
- **Approachable** — merge, rebase or resolve a conflict without knowing a single command;
  every destructive action is explained and undoable.
- **Fast and native** — Tauri 2 + Rust, native ARM64 builds on all three platforms.
- **Private** — no telemetry, AI features run 100 % locally (Ollama).

## Develop

Requirements: Node ≥ 22, pnpm, Rust stable, Git ≥ 2.40, and the
[Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```sh
pnpm install
pnpm dev:mock        # frontend only, in a browser, with a fake backend
pnpm tauri dev       # full desktop app
pnpm test            # frontend tests
cargo test --workspace
pnpm fixtures        # generate test repositories in target/fixtures/
```

See [CONTRIBUTING.md](CONTRIBUTING.md) to contribute. More in [CLAUDE.md](CLAUDE.md)
(conventions, architecture) and
[docs/DECISIONS.md](docs/DECISIONS.md) (design decisions).

## License

[MIT](LICENSE)
