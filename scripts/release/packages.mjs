#!/usr/bin/env node
// Package manager manifests for a published release: winget (Windows) and a Homebrew cask
// (macOS), from the release's file names and SHA-256 digests.
//
//   node scripts/release/packages.mjs <tag> <owner/repo> <out dir>
//
// Writes `<out>/winget/<version>/*.yaml` (the three files a winget-pkgs submission holds)
// and `<out>/homebrew/Casks/arbor.rb`, the cask the release workflow commits to `Casks/` of
// this repository, which is its own Homebrew tap (ADR-057). Reads the release with `gh`, so it needs no download.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION_RE } from "./lib.mjs";

/** The winget package identifier (`Publisher.Package`). */
export const WINGET_ID = "AlexRoussel.Arbor";
const MANIFEST_VERSION = "1.10.0";

/** Windows installers in winget's architecture names, with their release file name. */
const WINDOWS = [
  ["x64", (v) => `Arbor_${v}_x64-setup.exe`],
  ["arm64", (v) => `Arbor_${v}_arm64-setup.exe`],
];
/** macOS disk images in Homebrew's `arch` names. */
const MAC = [
  ["arm", (v) => `Arbor_${v}_aarch64.dmg`],
  ["intel", (v) => `Arbor_${v}_x64.dmg`],
];

function need(digests, name) {
  const d = digests[name];
  if (!/^[0-9a-f]{64}$/.test(d ?? "")) throw new Error(`no SHA-256 for ${name}`);
  return d;
}

/**
 * The three winget manifests of a version, keyed by file name.
 * `digests` maps release file names to lowercase hex SHA-256; `date` is `YYYY-MM-DD`.
 */
export function wingetManifests({ version, repo, date, digests }) {
  if (!VERSION_RE.test(version) || version.includes("-"))
    throw new Error(`winget gets stable versions only, not ${version}`);
  const head = (type) =>
    `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${type}.${MANIFEST_VERSION}.schema.json\n\n` +
    `PackageIdentifier: ${WINGET_ID}\nPackageVersion: ${version}\n`;
  const tail = (type) => `ManifestType: ${type}\nManifestVersion: ${MANIFEST_VERSION}\n`;
  const base = `https://github.com/${repo}/releases/download/v${version}/`;

  const installers = WINDOWS.map(
    ([arch, file]) =>
      `  - Architecture: ${arch}\n` +
      `    InstallerUrl: ${base}${file(version)}\n` +
      `    InstallerSha256: ${need(digests, file(version)).toUpperCase()}\n`,
  ).join("");

  return {
    [`${WINGET_ID}.yaml`]: head("version") + "DefaultLocale: en-US\n" + tail("version"),
    [`${WINGET_ID}.installer.yaml`]:
      head("installer") +
      "InstallerType: nullsoft\n" +
      "Scope: user\n" +
      "UpgradeBehavior: install\n" +
      "Dependencies:\n  PackageDependencies:\n    - PackageIdentifier: Git.Git\n" +
      "Protocols:\n  - arbor\n" +
      `ReleaseDate: ${date}\n` +
      "Installers:\n" +
      installers +
      tail("installer"),
    [`${WINGET_ID}.locale.en-US.yaml`]:
      head("defaultLocale") +
      "PackageLocale: en-US\n" +
      `Publisher: ${repo.split("/")[0]}\n` +
      `PublisherUrl: https://github.com/${repo.split("/")[0]}\n` +
      `PublisherSupportUrl: https://github.com/${repo}/issues\n` +
      "PackageName: Arbor\n" +
      `PackageUrl: https://github.com/${repo}\n` +
      "License: MIT\n" +
      `LicenseUrl: https://github.com/${repo}/blob/main/LICENSE\n` +
      "ShortDescription: A fast, visual, open-source Git client.\n" +
      "Description: Arbor shows your Git history as a graph you can read, stages by file, hunk or line, resolves conflicts with the mouse and takes a restore point before every risky action. No account and no telemetry.\n" +
      "Moniker: arbor\n" +
      "Tags:\n  - git\n  - git-client\n  - git-gui\n  - version-control\n" +
      `ReleaseNotesUrl: https://github.com/${repo}/releases/tag/v${version}\n` +
      tail("defaultLocale"),
  };
}

/** The Homebrew cask, served from `Casks/` of the repository itself. */
export function homebrewCask({ version, repo, digests }) {
  if (!VERSION_RE.test(version) || version.includes("-"))
    throw new Error(`the cask gets stable versions only, not ${version}`);
  const [arm, intel] = MAC.map(([, file]) => need(digests, file(version)));
  const [owner, name] = repo.split("/");
  return `cask "arbor" do
  arch arm: "aarch64", intel: "x64"

  version "${version}"
  sha256 arm:   "${arm}",
         intel: "${intel}"

  url "https://github.com/${repo}/releases/download/v#{version}/Arbor_#{version}_#{arch}.dmg"
  name "Arbor"
  desc "Visual Git client"
  homepage "https://${owner.toLowerCase()}.github.io/${name}/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true

  app "Arbor.app"

  zap trash: [
    "~/Library/Application Support/dev.arbor.desktop",
    "~/Library/Caches/dev.arbor.desktop",
    "~/Library/Preferences/dev.arbor.desktop.plist",
    "~/Library/WebKit/dev.arbor.desktop",
  ]

  caveats <<~EOS
    Arbor needs Git 2.40 or later: the Xcode Command Line Tools provide it
    (xcode-select --install), or brew install git.
  EOS
end
`;
}

/** File name to hex SHA-256, from `gh release view --json assets` output. */
export function digestsFromAssets(assets) {
  return Object.fromEntries(
    assets
      .filter((a) => typeof a.digest === "string" && a.digest.startsWith("sha256:"))
      .map((a) => [a.name, a.digest.slice("sha256:".length)]),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [tag, repo, out] = process.argv.slice(2);
  if (!tag || !repo || !out) {
    console.error("usage: packages.mjs <tag> <owner/repo> <out dir>");
    process.exit(1);
  }
  const release = JSON.parse(
    execFileSync("gh", ["release", "view", tag, "--repo", repo, "--json", "assets,publishedAt"], {
      encoding: "utf8",
    }),
  );
  const version = tag.replace(/^v/, "");
  const digests = digestsFromAssets(release.assets);
  const date = release.publishedAt.slice(0, 10);
  const files = {
    ...Object.fromEntries(
      Object.entries(wingetManifests({ version, repo, date, digests })).map(([f, c]) => [
        join("winget", version, f),
        c,
      ]),
    ),
    [join("homebrew", "Casks", "arbor.rb")]: homebrewCask({ version, repo, digests }),
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(out, file)), { recursive: true });
    writeFileSync(join(out, file), content);
  }
  console.log(`packages: ${Object.keys(files).length} files for ${tag} in ${out}`);
}
