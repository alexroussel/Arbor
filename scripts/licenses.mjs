#!/usr/bin/env node
// Lists the third-party software shipped in Arbor, with its license texts, and checks that
// every license is one we may ship under MIT (ADR-050).
//
//   node scripts/licenses.mjs           writes apps/desktop/public/third-party-licenses.txt
//   node scripts/licenses.mjs --check   only checks the licenses (CI)
//
// Rust crates come from `cargo metadata` (normal dependencies of the workspace, every
// platform), npm packages from `pnpm licenses list --prod`. Both read what is already on
// disk: no network access beyond what `cargo`/`pnpm` already fetched.

import { execFileSync, execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "apps/desktop/public/third-party-licenses.txt");
const checkOnly = process.argv.includes("--check");

/** Licenses that let us ship the dependency inside an MIT application. */
const ALLOWED = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-1-Clause",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BSL-1.0",
  "CC0-1.0",
  "CC-BY-4.0",
  "CDLA-Permissive-2.0",
  "ISC",
  "MIT",
  "MIT-0",
  "MPL-2.0", // file-level copyleft: fine while we ship those files unmodified
  "OFL-1.1", // fonts
  "Unicode-3.0",
  "Unicode-DFS-2016",
  "Unlicense",
  "Zlib",
]);

/** Whether an SPDX expression (`A OR (B AND C)`, `A/B`, `A WITH exception`) can be met. */
function allowed(expression) {
  const tokens = (expression ?? "")
    .replace(/\//g, " OR ")
    .replace(/[()]/g, (p) => ` ${p} `)
    .split(/\s+/)
    .filter(Boolean);
  let i = 0;
  const primary = () => {
    const t = tokens[i++];
    if (t === "(") {
      const v = or();
      i++; // ")"
      return v;
    }
    if (tokens[i] === "WITH") i += 2; // an exception only adds permissions
    return ALLOWED.has(t);
  };
  const and = () => {
    let v = primary();
    while (tokens[i] === "AND") {
      i++;
      v = primary() && v;
    }
    return v;
  };
  const or = () => {
    let v = and();
    while (tokens[i] === "OR") {
      i++;
      v = and() || v;
    }
    return v;
  };
  return tokens.length > 0 && or() && i === tokens.length;
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense)([-._].*)?$/i;

function licenseTexts(dir) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && LICENSE_FILE.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => ({ file: e.name, text: readFileSync(join(dir, e.name), "utf8").trim() }));
}

const runOptions = {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 256 * 1024 * 1024,
  stdio: ["ignore", "pipe", "inherit"],
};

function rustPackages() {
  const meta = JSON.parse(
    execFileSync("cargo", ["metadata", "--format-version", "1", "--locked"], runOptions),
  );
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const members = new Set(meta.workspace_members);
  const seen = new Set();
  const stack = [...members];
  while (stack.length) {
    for (const dep of nodes.get(stack.pop()).deps) {
      // Build scripts and dev dependencies are not shipped.
      if (!dep.dep_kinds.some((k) => k.kind === null) || seen.has(dep.pkg)) continue;
      seen.add(dep.pkg);
      stack.push(dep.pkg);
    }
  }
  return [...seen]
    .filter((id) => !members.has(id))
    .map((id) => byId.get(id))
    .map((p) => ({
      ecosystem: "crate",
      name: p.name,
      version: p.version,
      license: p.license ?? (p.license_file ? `see ${p.license_file}` : null),
      url: p.repository ?? p.homepage ?? `https://crates.io/crates/${p.name}`,
      dir: dirname(p.manifest_path),
    }));
}

function npmPackages() {
  const list = JSON.parse(
    // A fixed command line: pnpm is a .cmd script on Windows, which only runs through a shell.
    execSync(
      "pnpm licenses list --json --prod --filter ./apps/desktop --filter ./packages/ui",
      runOptions,
    ),
  );
  return Object.values(list)
    .flat()
    .flatMap((p) =>
      p.versions.map((version, i) => ({
        ecosystem: "npm",
        name: p.name,
        version,
        license: p.license,
        url: p.homepage ?? `https://www.npmjs.com/package/${p.name}`,
        dir: p.paths[i],
      })),
    )
    .filter((p) => !p.name.startsWith("@arbor/"));
}

const packages = [...rustPackages(), ...npmPackages()].sort(
  (a, b) => a.ecosystem.localeCompare(b.ecosystem) || a.name.localeCompare(b.name),
);
const refused = packages.filter((p) => !allowed(p.license));
for (const p of refused) {
  console.error(`license not allowed: ${p.ecosystem} ${p.name} ${p.version}: ${p.license}`);
}
console.log(
  `licenses: ${packages.length} packages (${packages.filter((p) => p.ecosystem === "crate").length} crates, ` +
    `${packages.filter((p) => p.ecosystem === "npm").length} npm), ${refused.length} not allowed`,
);
if (refused.length) process.exit(1);

if (!checkOnly) {
  // Most packages share a handful of texts (MIT, Apache-2.0…): each distinct text is written
  // once, after the list of packages it covers.
  const groups = new Map();
  for (const p of packages) {
    const texts = licenseTexts(p.dir);
    const text = texts.length
      ? texts.map((t) => (texts.length > 1 ? `--- ${t.file}\n${t.text}` : t.text)).join("\n\n")
      : `Licensed under ${p.license}. The package ships no license file.`;
    const key = text.replace(/\s+/g, " ");
    if (!groups.has(key)) groups.set(key, { text, packages: [] });
    groups.get(key).packages.push(p);
  }
  const rule = "=".repeat(60);
  const body = [...groups.values()]
    .sort((a, b) => b.packages.length - a.packages.length)
    .map(({ text, packages: list }) => {
      const names = list.map(
        (p) => `- ${p.name} ${p.version} (${p.ecosystem}, ${p.license}): ${p.url}`,
      );
      return `${rule}\n${names.join("\n")}\n${rule}\n\n${text}\n`;
    });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    `Third-party software in Arbor\n\nArbor is MIT-licensed. It includes the following ` +
      `${packages.length} packages, each under its own license.\n\n${body.join("\n")}`,
  );
  console.log(`wrote ${out}`);
}
