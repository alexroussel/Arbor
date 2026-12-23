# Releasing Arbor

A release is a `v<version>` tag on `main`. Pushing the tag builds every installer and
publishes the GitHub Release on its own (ADR-053); nothing is uploaded by hand.

## Steps

1. Make sure `main` is green in CI and up to date with `origin/main`.
2. Choose the version ([semantic versioning](https://semver.org): `0.2.0`, `1.0.0`;
   `1.0.0-beta.1` for a pre-release) and run:

   ```sh
   pnpm run release 0.2.0
   ```

   It sets the version in `Cargo.toml`, `apps/desktop/src-tauri/tauri.conf.json`,
   `apps/desktop/package.json` and `Cargo.lock`, commits `chore(release): v0.2.0` and creates
   the annotated tag `v0.2.0`. When the files already carry that version (the first
   release), it only creates the tag. It refuses to run outside a clean `main`, and it
   never pushes.

3. Push the commit and the tag:

   ```sh
   git push origin main v0.2.0
   ```

4. Follow the "Release build" workflow in the Actions tab (about 20 minutes). Its jobs:
   - **Version** checks that the tag matches the version in every file.
   - **Build** makes the installers of the seven targets, signed when the secrets of
     [signing.md](signing.md) are set.
   - **Publish release** runs only when every build succeeded. It gathers the installers,
     writes `latest.json` for the updater (all six platforms, or it fails),
     `SHA256SUMS.txt` and the release notes, then publishes the release. A version with a
     `-` (`1.0.0-beta.1`) is published as a pre-release, which the updater and the README's
     download buttons skip.

Once published, the release workflow also rebuilds the
[download page](https://alexroussel.github.io/Arbor/) (`site/`, ADR-054), which then
links to the new files. A pre-release leaves it unchanged.

## What a release contains

| System  | Files                                                                    |
| ------- | ------------------------------------------------------------------------ |
| Windows | `Arbor_<v>_x64-setup.exe`, `Arbor_<v>_x64_en-US.msi`, the same in arm64  |
| macOS   | `Arbor_<v>_universal.dmg`, for Apple silicon and Intel                   |
| Linux   | `.AppImage`, `.deb` and `.rpm`, for x86_64 and aarch64                   |
| All     | `latest.json` and the update bundles with their `.sig`, `SHA256SUMS.txt` |

The notes list the `feat`, `fix` and `perf` commits since the previous tag, so commit
subjects are written for users (see [CONTRIBUTING.md](../CONTRIBUTING.md)).

## Package managers

After a stable release is published, the **Package managers** job writes the winget manifests
with `scripts/release/packages.mjs` (ADR-057) and keeps them as the `packages` artifact of
the run. The package is `AlexRoussel.Arbor`: the per-user installers of both processors, with
Git as a dependency.

The winget pull request to [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs)
is opened from a fork of it when the `PACKAGES_TOKEN` secret is set: a classic personal
access token with the `public_repo` scope (it forks winget-pkgs, pushes to the fork and
opens the pull request), stored with `gh secret set PACKAGES_TOKEN`. winget reviews each
pull request, usually within a few days.

Homebrew needs nothing here: [alexroussel/homebrew-tap](https://github.com/alexroussel/homebrew-tap)
holds the cask and looks for new releases every four hours (ADR-061). To publish one right
away: `gh workflow run update.yml --repo alexroussel/homebrew-tap`.

Users then install with:

```sh
winget install AlexRoussel.Arbor

brew tap alexroussel/tap
brew trust alexroussel/tap # Homebrew 7 and later
brew install --cask arbor
```

To write the manifests of an existing release by hand:
`node scripts/release/packages.mjs v0.1.0 alexroussel/Arbor out/`.

## When something fails

- **A build failed**: nothing was published. Fix the cause on `main`, then delete the tag
  (`git push origin :refs/tags/v0.2.0` and `git tag -d v0.2.0`) and release again; or, for
  a runner hiccup, re-run the failed jobs of the same workflow run.
- **A published release is broken**: publish a new patch version. Do not replace the
  files of a published release: installed apps may already have checked their signatures.
