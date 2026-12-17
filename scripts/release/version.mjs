#!/usr/bin/env node
// Arbor's version, kept the same in every file that carries it (ADR-053).
//
//   node scripts/release/version.mjs check [tag]   the files agree (and match `v<version>`)
//   pnpm run release <version>                      sets the version, commits and tags it
//
// `release` only works on a clean `main`. It never pushes: it prints the command to run.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION_FILES, VERSION_RE, readVersion, writeVersion } from "./lib.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const fail = (message) => {
  console.error(`release: ${message}`);
  process.exit(1);
};

function versions() {
  return VERSION_FILES.map((file) => ({
    file,
    version: readVersion(file, readFileSync(join(root, file), "utf8")),
  }));
}

function check(tag) {
  const found = versions();
  const distinct = new Set(found.map((f) => f.version));
  if (distinct.size !== 1 || !found[0].version) {
    fail(`versions differ: ${found.map((f) => `${f.file} ${f.version}`).join(", ")}`);
  }
  const version = found[0].version;
  if (!VERSION_RE.test(version)) fail(`not a version: ${version}`);
  if (tag && tag !== `v${version}`) fail(`tag ${tag} does not match version ${version}`);
  console.log(`release: version ${version}${tag ? `, tag ${tag}` : ""}`);
}

function release(version) {
  if (!version || !VERSION_RE.test(version)) fail("usage: pnpm run release <x.y.z>");
  const tag = `v${version}`;
  if (git("rev-parse", "--abbrev-ref", "HEAD") !== "main") fail("check out main first");
  if (git("status", "--porcelain", "--untracked-files=no")) fail("commit or stash your changes");
  if (git("tag", "--list", tag)) fail(`tag ${tag} already exists`);

  const current = versions()[0].version;
  if (current !== version) {
    for (const file of VERSION_FILES) {
      const path = join(root, file);
      writeFileSync(path, writeVersion(file, readFileSync(path, "utf8"), version));
    }
    // Cargo.lock records the workspace crates' version.
    execFileSync("cargo", ["update", "--workspace", "--offline", "--quiet"], {
      cwd: root,
      stdio: "inherit",
    });
    git("add", ...VERSION_FILES, "Cargo.lock");
    git("commit", "-q", "-m", `chore(release): ${tag}`);
  }
  git("tag", "-a", tag, "-m", `Arbor ${tag}`);
  console.log(`release: tagged ${tag}. Publish it with:\n\n  git push origin main ${tag}\n`);
}

const [command, arg] = process.argv.slice(2);
if (command === "check") check(arg);
else release(command === "release" ? arg : command);
