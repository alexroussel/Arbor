// Pure helpers of the release scripts (ADR-053): versions, the files of a release, the
// updater manifest and the release notes. No I/O here, so they are tested directly.

/** `1.2.3` or `1.2.3-beta.1`. */
export const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** A version with a pre-release part is published as a GitHub pre-release. */
export const isPrerelease = (version) => version.includes("-");

/** Files that carry the app version, relative to the repository root. */
export const VERSION_FILES = [
  "Cargo.toml",
  "apps/desktop/src-tauri/tauri.conf.json",
  "apps/desktop/package.json",
];

/** Reads the version of one of `VERSION_FILES` from its text. */
export function readVersion(file, text) {
  if (file.endsWith(".json")) return JSON.parse(text).version;
  const section = /\[workspace\.package\][^[]*?\nversion\s*=\s*"([^"]+)"/.exec(text);
  return section?.[1];
}

/** Returns `text` with the version of one of `VERSION_FILES` replaced. */
export function writeVersion(file, text, version) {
  if (file.endsWith(".json")) {
    // Replace only the top-level field, keeping the file's own formatting.
    const next = text.replace(/^(\s{2}"version":\s*")[^"]*(")/m, `$1${version}$2`);
    if (JSON.parse(next).version !== version) throw new Error(`no version field in ${file}`);
    return next;
  }
  const next = text.replace(
    /(\[workspace\.package\][^[]*?\nversion\s*=\s*")[^"]*(")/,
    `$1${version}$2`,
  );
  if (readVersion(file, next) !== version) throw new Error(`no workspace version in ${file}`);
  return next;
}

/** Where each build target's files go, and the updater platforms its update bundle serves. */
export const TARGETS = {
  "x86_64-pc-windows-msvc": { arch: "x64", updaters: ["windows-x86_64"] },
  "aarch64-pc-windows-msvc": { arch: "arm64", updaters: ["windows-aarch64"] },
  // One app for every Mac, which also updates both kinds (ADR-059).
  "universal-apple-darwin": { arch: "universal", updaters: ["darwin-aarch64", "darwin-x86_64"] },
  "x86_64-unknown-linux-gnu": { arch: "amd64", updaters: ["linux-x86_64"] },
  "aarch64-unknown-linux-gnu": { arch: "aarch64", updaters: ["linux-aarch64"] },
};

/** Installers people download, by file name. */
const INSTALLER_RE = /(-setup\.exe|\.msi|\.dmg|\.AppImage|\.deb|\.rpm)$/;
/** The bundle the updater installs on each system (signed with a `.sig` next to it). */
const UPDATE_BUNDLE_RE = /(-setup\.exe|\.app\.tar\.gz|\.AppImage)$/;

/**
 * Picks the files of one build to publish and the name each gets. `files` are paths
 * relative to the build's artifact folder, with `/` separators. Returns
 * `[{ from, name, updaters }]`, where `updaters` are the platforms an update bundle serves
 * (none for other files).
 */
export function releaseFiles(target, version, files) {
  const info = TARGETS[target];
  if (!info) throw new Error(`unknown target ${target}`);
  const picked = [];
  for (const from of files) {
    // The inside of a macOS `.app` folder is not a file to download.
    if (/\.app\//.test(from)) continue;
    const base = from.split("/").pop();
    const sig = base.endsWith(".sig");
    const file = sig ? base.slice(0, -4) : base;
    // The macOS build names its update bundle `Arbor.app.tar.gz`: give it the version.
    const name = file.endsWith(".app.tar.gz") ? `Arbor_${version}_${info.arch}.app.tar.gz` : file;
    if (sig) {
      if (UPDATE_BUNDLE_RE.test(file)) picked.push({ from, name: `${name}.sig`, updaters: [] });
    } else if (INSTALLER_RE.test(file) || UPDATE_BUNDLE_RE.test(file)) {
      picked.push({
        from,
        name,
        updaters: UPDATE_BUNDLE_RE.test(file) ? info.updaters : [],
      });
    }
  }
  return picked;
}

/** Every updater platform a release must serve once updates are signed. */
export const UPDATER_PLATFORMS = Object.values(TARGETS).flatMap((t) => t.updaters);

/**
 * The updater manifest (`latest.json`). `bundles` are `{ platform, name, signature }`.
 * Throws when a platform is missing or served twice, so a release never ships a manifest
 * that leaves some installed apps without updates.
 */
export function updaterManifest({ version, notes, date, repo, tag, bundles }) {
  const platforms = {};
  for (const b of bundles) {
    if (platforms[b.platform]) throw new Error(`two update bundles for ${b.platform}`);
    platforms[b.platform] = {
      signature: b.signature.trim(),
      url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(b.name)}`,
    };
  }
  const missing = UPDATER_PLATFORMS.filter((p) => !platforms[p]);
  if (missing.length) throw new Error(`no signed update bundle for ${missing.join(", ")}`);
  return { version, notes, pub_date: date, platforms };
}

const SECTIONS = [
  ["feat", "New"],
  ["fix", "Fixed"],
  ["perf", "Faster"],
];

/**
 * Release notes from Conventional Commit subjects since the previous release. Without a
 * previous release, the notes only introduce the first one.
 */
export function releaseNotes({ version, repo, subjects, first }) {
  const lines = [];
  if (first) {
    lines.push(
      `First public release of Arbor. See the [README](https://github.com/${repo}#readme) for what it does.`,
    );
  } else {
    for (const [type, title] of SECTIONS) {
      const items = subjects
        .map((s) => new RegExp(`^${type}(?:\\(([^)]+)\\))?!?: (.+)$`).exec(s))
        .filter(Boolean)
        .map(([, scope, text]) => `- ${scope ? `**${scope}**: ` : ""}${text}`);
      if (items.length) lines.push(`### ${title}`, "", ...items, "");
    }
    if (!lines.length) lines.push("Maintenance release: no change you will notice.");
  }
  lines.push(
    "",
    "### Install",
    "",
    "Pick the installer for your system below; `SHA256SUMS.txt` lists the checksum of every file.",
    `Unsigned installers make your system ask before opening them: see [docs/signing.md](https://github.com/${repo}/blob/v${version}/docs/signing.md).`,
    "Arbor needs Git 2.40 or later.",
  );
  return (
    lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}
