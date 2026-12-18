# Signing

Release builds are produced by `.github/workflows/release.yml`. Every kind of signing is
optional: without the secrets below the workflow still builds working, unsigned installers,
and local builds (`pnpm tauri build`) never need them.

| What                         | Repository secrets (variables in _italics_)                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| macOS signing + notarization | `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` |
| Windows signing              | `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD`                                                                      |
| Signed updates               | `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, _`UPDATER_PUBKEY`_                                      |

Each secret is given only to the workflow step that needs it. Set a secret from a file
with `gh secret set NAME < file` (bash) or, in PowerShell,
`gh secret set NAME --body (Get-Content -Raw file).Trim()`; `gh secret set NAME` alone asks
for the value without echoing it.

## Unsigned builds

Without signing, the installers work but the operating system warns before the first run:

- **macOS**: the bundle is signed ad hoc (`bundle.macOS.signingIdentity` is `-`), and the
  release job refuses a bundle that fails `codesign --verify --deep --strict`. Gatekeeper
  still blocks the first launch: on macOS 15 and later, System Settings > Privacy &
  Security > Open Anyway; on earlier versions, right-click > Open. A bundle that is not
  signed at all (Arbor 0.1.0) is reported as "damaged" instead, with no Open Anyway:
  only `xattr -dr com.apple.quarantine /Applications/Arbor.app` opens it.
- **Windows**: SmartScreen shows "Windows protected your PC". Choose More info > Run anyway.
- **Linux**: no signature is checked; AppImages need `chmod +x`.

## macOS: signing and notarization

Needs a paid Apple Developer Program membership.

1. In Xcode (Settings > Accounts > Manage Certificates) or on developer.apple.com, create a
   **Developer ID Application** certificate. Export it from Keychain Access as a `.p12`
   file with a password.
2. Store it in base64 and note its name:

   ```sh
   base64 -i DeveloperID.p12 | gh secret set APPLE_CERTIFICATE
   gh secret set APPLE_CERTIFICATE_PASSWORD
   security find-identity -v -p codesigning   # e.g. "Developer ID Application: Jane Doe (TEAMID1234)"
   gh secret set APPLE_SIGNING_IDENTITY
   ```

3. Notarization uses an Apple ID with an app-specific password (appleid.apple.com > Sign-In
   and Security > App-Specific Passwords) and the 10-character team ID:

   ```sh
   gh secret set APPLE_ID
   gh secret set APPLE_PASSWORD
   gh secret set APPLE_TEAM_ID
   ```

The macOS jobs then sign the app with the hardened runtime, send it to Apple's notary
service and staple the ticket to the `.dmg`. Notarization can take several minutes.

## Windows: code signing

Needs a code-signing certificate from a certificate authority, as a `.pfx` file with its
private key. An EV certificate removes the SmartScreen warning at once; an OV certificate
builds reputation over downloads. (Certificates sold only on hardware tokens cannot be
exported to a `.pfx`; use the CA's cloud signing service instead, see below.)

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\arbor.pfx")) | gh secret set WINDOWS_CERTIFICATE
gh secret set WINDOWS_CERTIFICATE_PASSWORD
```

The Windows jobs import the certificate into the runner's store, delete the file, and the
bundler signs `arbor.exe`, the NSIS installer and the `.msi` with SHA-256 and a DigiCert
timestamp, so signatures stay valid after the certificate expires.

Cloud signing (Azure Artifact Signing, a CA's key vault) works through Tauri's
`bundle.windows.signCommand`: replace the "Windows signing available" step with one that
writes that setting, as in the Tauri documentation on Windows code signing.

## Signed updates

Arbor updates itself only from release builds that carry the updater's public key (ADR-047).
Each update bundle is signed with the matching private key, and the app refuses an update
whose signature does not match.

1. Generate the key pair once, on your own machine (choose a password when asked):

   ```sh
   pnpm tauri signer generate -w "$HOME/.tauri/arbor/arbor-updater.key"
   ```

   Keep `~/.tauri/arbor/arbor-updater.key` private and backed up: an app installed with this
   public key only accepts updates signed with it. Losing it means users must reinstall.

2. Give the repository the private key and its password as secrets, and the public key as
   a variable:

   ```sh
   gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/arbor/arbor-updater.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   gh variable set UPDATER_PUBKEY < ~/.tauri/arbor/arbor-updater.key.pub
   ```

   In PowerShell, which has no `<` redirection:

   ```powershell
   gh secret set TAURI_SIGNING_PRIVATE_KEY --body (Get-Content -Raw "$HOME\.tauri\arbor\arbor-updater.key").Trim()
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   gh variable set UPDATER_PUBKEY --body (Get-Content -Raw "$HOME\.tauri\arbor\arbor-updater.key.pub").Trim()
   ```

3. Release as described in [releasing.md](releasing.md). The workflow builds the
   installers with the updater enabled, signs the update bundles and publishes them with
   `latest.json`. Installed apps read
   `https://github.com/<owner>/<repo>/releases/latest/download/latest.json`, so they are
   offered the newest release that is not a pre-release.

Installed apps look for updates only when the user chooses Help > Check for updates, or
after turning on "Check for updates at startup" in Preferences > General.
