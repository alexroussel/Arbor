#!/usr/bin/env node
// Gathers the installers built by every job of the release workflow into one folder, with
// the updater manifest, checksums and release notes (ADR-053).
//
//   node scripts/release/assemble.mjs <artifacts dir> <out dir> <tag> <owner/repo>
//
// `<artifacts dir>` holds one `arbor-<target>` folder per build job. Writes into `<out dir>`:
// the files to attach, `latest.json` (when update bundles are signed), `SHA256SUMS.txt`,
// and `notes.md` next to it (not attached).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { TARGETS, isPrerelease, releaseFiles, releaseNotes, updaterManifest } from "./lib.mjs";

const [artifacts, out, tag, repo] = process.argv.slice(2);
if (!artifacts || !out || !tag || !repo) {
  console.error("usage: assemble.mjs <artifacts dir> <out dir> <tag> <owner/repo>");
  process.exit(1);
}
const version = tag.replace(/^v/, "");

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

mkdirSync(out, { recursive: true });
const published = new Map(); // lower-case name -> { name, hash }
const bundles = [];
const signatures = new Map();
for (const target of Object.keys(TARGETS)) {
  const dir = resolve(artifacts, `arbor-${target}`);
  let files;
  try {
    files = walk(dir).map((p) => relative(dir, p).split(sep).join("/"));
  } catch {
    throw new Error(`no build for ${target} in ${artifacts}`);
  }
  for (const { from, name, updaters } of releaseFiles(target, version, files)) {
    const path = join(dir, from);
    const hash = sha256(path);
    const seen = published.get(name.toLowerCase());
    if (seen) {
      // Some bundlers list the same file under two spellings.
      if (seen.hash === hash) continue;
      throw new Error(`two different files named ${name}`);
    }
    published.set(name.toLowerCase(), { name, hash });
    copyFileSync(path, join(out, name));
    if (name.endsWith(".sig")) signatures.set(name.slice(0, -4), readFileSync(path, "utf8"));
    for (const platform of updaters) bundles.push({ platform, name });
  }
}

const previous = (() => {
  try {
    return execFileSync("git", ["describe", "--tags", "--abbrev=0", "--match", "v*", `${tag}^`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
})();
const subjects = previous
  ? execFileSync("git", ["log", "--format=%s", `${previous}..${tag}`], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
  : [];
const notes = releaseNotes({ version, repo, subjects, first: !previous });
writeFileSync(join(out, "..", "notes.md"), notes);

const signed = bundles.filter((b) => signatures.has(b.name));
if (signed.length) {
  const manifest = updaterManifest({
    version,
    notes: previous ? `Arbor ${tag}` : "First public release",
    date: new Date().toISOString(),
    repo,
    tag,
    bundles: signed.map((b) => ({ ...b, signature: signatures.get(b.name) })),
  });
  writeFileSync(join(out, "latest.json"), JSON.stringify(manifest, null, 2) + "\n");
  published.set("latest.json", { name: "latest.json", hash: sha256(join(out, "latest.json")) });
} else {
  console.warn("assemble: update bundles are not signed, so this release offers no update");
}

const sums = [...published.values()]
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((f) => `${f.hash}  ${f.name}`)
  .join("\n");
writeFileSync(join(out, "SHA256SUMS.txt"), sums + "\n");

console.log(
  `assemble: ${published.size + 1} files for ${tag}${isPrerelease(version) ? " (pre-release)" : ""}`,
);
