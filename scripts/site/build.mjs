#!/usr/bin/env node
// Builds the download page (site/index.html) for GitHub Pages:
//   node scripts/site/build.mjs <out dir> <version> <owner/repo> <assets list file>
// The assets list holds the file names of the release, one per line. Every installer the
// page links to must be in it, so a renamed build fails here instead of on a visitor.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { downloadFiles, fillPage, localAssets } from "./lib.mjs";

const [out, version, repo, assetsList] = process.argv.slice(2);
if (!out || !version || !repo || !assetsList) {
  console.error("usage: build.mjs <out dir> <version> <owner/repo> <assets list file>");
  process.exit(1);
}

const html = fillPage(readFileSync("site/index.html", "utf8"), {
  VERSION: version.replace(/^v/, ""),
  REPO: repo,
});

const released = new Set(readFileSync(assetsList, "utf8").split(/\r?\n/).filter(Boolean));
const missing = downloadFiles(html).filter((f) => !released.has(f));
if (missing.length) {
  console.error(`site: the release has no ${missing.join(", ")}`);
  process.exit(1);
}

// Where each page asset comes from in the repository.
const sources = { "assets/icon.svg": "apps/desktop/public/arbor.svg" };
mkdirSync(join(out, "assets"), { recursive: true });
for (const asset of localAssets(html)) {
  const from = sources[asset] ?? join("docs/media", basename(asset));
  if (!existsSync(from)) {
    console.error(`site: ${asset} has no source (${from})`);
    process.exit(1);
  }
  copyFileSync(from, join(out, asset));
}
writeFileSync(join(out, "index.html"), html);
console.log(`site: built for ${version} with ${localAssets(html).length} assets`);
