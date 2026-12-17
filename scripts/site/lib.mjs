// Pure helpers of the download page build (scripts/site/build.mjs), tested in lib.test.mjs.

/** Replaces the `{{NAME}}` placeholders; throws if one is left. */
export function fillPage(html, values) {
  const out = html.replace(/\{\{([A-Z]+)\}\}/g, (match, name) => {
    if (!(name in values)) throw new Error(`no value for ${match}`);
    return values[name];
  });
  const left = out.match(/\{\{[^}]*\}\}/);
  if (left) throw new Error(`unreplaced placeholder ${left[0]}`);
  return out;
}

/** The release files the page links to: the last path segment of each release download URL. */
export function downloadFiles(html) {
  const files = new Set();
  for (const m of html.matchAll(/\/releases\/download\/[^/"]+\/([^"\s]+)"/g)) files.add(m[1]);
  // The script joins BASE with bare names in its `files` table.
  for (const m of html.matchAll(/\["(Arbor[^"]+)",/g)) files.add(m[1]);
  return [...files].sort();
}

/** The local files the page loads: `assets/...` in src, srcset, href and poster attributes. */
export function localAssets(html) {
  const files = new Set();
  for (const m of html.matchAll(/(?:src|srcset|href|poster|content)="(assets\/[^"]+)"/g))
    files.add(m[1]);
  return [...files].sort();
}
