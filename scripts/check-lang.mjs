#!/usr/bin/env node
// Fails when French text appears outside `apps/desktop/src/i18n/fr/`.
// Everything committed to the repository must be in English.
//
// Heuristics, per line: accented Latin letters typical of French (outside an allowlist of
// English loanwords), or two or more distinct French function words.
// Escape hatch for a genuine exception: put `lang-check: ignore` on the line.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname } from "node:path";

const ALLOWED_PATHS = [
  /^apps\/desktop\/src\/i18n\/fr\//,
  /^docs\/reference\//,
  /^scripts\/check-lang\.mjs$/, // holds the French word list itself
];
const TEXT_EXT = new Set([
  ".rs",
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".toml",
  ".yml",
  ".yaml",
  ".css",
  ".html",
  ".svg",
  ".txt",
  ".sh",
  ".ps1",
  ".xml",
  ".manifest",
  "",
]);
const SKIP_FILES = new Set(["pnpm-lock.yaml", "Cargo.lock"]);

const ACCENTS = /[àâäçéèêëîïôœùûüÿæ]/i;
const ALLOWED_WORDS = /\b(bézier|naïve|café|résumé|déjà vu|façade|rôle)\b/gi;
const FRENCH_WORDS = new Set([
  "le",
  "la",
  "les",
  "des",
  "une",
  "est",
  "sont",
  "pour",
  "avec",
  "dans",
  "sur",
  "pas",
  "cette",
  "ces",
  "qui",
  "que",
  "nous",
  "vous",
  "être",
  "avoir",
  "fichier",
  "fichiers",
  "dépôt",
  "branche",
  "ajoute",
  "corrige",
  "mais",
  "donc",
  "aussi",
  "très",
  "sans",
  "leur",
]);

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\n")
  .filter(Boolean)
  .filter((f) => !ALLOWED_PATHS.some((re) => re.test(f)))
  .filter((f) => !SKIP_FILES.has(f.split("/").pop()))
  .filter((f) => TEXT_EXT.has(extname(f).toLowerCase()));

const problems = [];
for (const file of files) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  text.split("\n").forEach((line, i) => {
    if (line.includes("lang-check: ignore")) return;
    const cleaned = line.replace(ALLOWED_WORDS, "");
    const words = new Set(cleaned.toLowerCase().match(/[a-zàâäçéèêëîïôœùûüÿæ']+/g) ?? []);
    const frenchHits = [...words].filter((w) => FRENCH_WORDS.has(w));
    if (ACCENTS.test(cleaned) || frenchHits.length >= 2) {
      problems.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
    }
  });
}

if (problems.length) {
  console.error(`Found ${problems.length} line(s) that look French outside i18n/fr:\n`);
  for (const p of problems) console.error("  " + p);
  console.error("\nTranslate them to English, or move UI strings to apps/desktop/src/i18n/.");
  process.exit(1);
}
console.log(`lang check: ${files.length} files scanned, no French found.`);
