# Signing

Release builds are produced by `.github/workflows/release.yml`. Every kind of signing is
optional: without the secrets below the workflow still builds working, unsigned installers.

## Signed updates

Arbor updates itself only from release builds that carry the updater's public key (ADR-047).
Each update bundle is signed with the matching private key, and the app refuses an update
whose signature does not match.

1. Generate the key pair once, on your own machine (choose a password when asked):

   ```sh
   pnpm tauri signer generate -w ~/.tauri/arbor-updater.key
   ```

   Keep `~/.tauri/arbor-updater.key` private and backed up: an app installed with this
   public key only accepts updates signed with it. Losing it means users must reinstall.

2. Give the repository the private key and its password as secrets, and the public key as
   a variable:

   ```sh
   gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/arbor-updater.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   gh variable set UPDATER_PUBKEY < ~/.tauri/arbor-updater.key.pub
   ```

   In PowerShell, which has no `<` redirection:

   ```powershell
   gh secret set TAURI_SIGNING_PRIVATE_KEY --body (Get-Content -Raw "$HOME\.tauri\arbor-updater.key").Trim()
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   gh variable set UPDATER_PUBKEY --body (Get-Content -Raw "$HOME\.tauri\arbor-updater.key.pub").Trim()
   ```

3. Push a `v*` tag. The workflow builds the installers with the updater enabled, signs the
   update bundles and attaches them with `latest.json` to a draft release. Publishing the
   release makes it the one installed apps are offered: they read
   `https://github.com/<owner>/<repo>/releases/latest/download/latest.json`.

Installed apps look for updates only when the user chooses Help > Check for updates, or
after turning on "Check for updates at startup" in Preferences > General.
