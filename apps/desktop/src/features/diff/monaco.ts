/**
 * Monaco setup: bundled locally (never fetched from a CDN), its worker built by Vite. Import this module lazily: it is several megabytes.
 */
import * as monaco from "./monaco-core.js";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";

// Only the base editor worker (diff computation, word highlighting) is bundled: language
// services are left out on purpose, a diff viewer needs syntax colors, not IntelliSense.
self.MonacoEnvironment = {
  getWorker() {
    return new EditorWorker();
  },
};

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v) ? v : fallback;
}

/** (Re)defines the `arbor` theme from the current CSS tokens and applies it. */
export function applyTheme(kind: "dark" | "light" | "high-contrast") {
  const base = kind === "light" ? "vs" : kind === "high-contrast" ? "hc-black" : "vs-dark";
  const bg = cssVar("--bg-1", kind === "light" ? "#f5f7fa" : "#10151f");
  const added = cssVar("--file-added", "#3fd68b");
  const deleted = cssVar("--file-deleted", "#ff5c5c");
  monaco.editor.defineTheme("arbor", {
    base,
    inherit: true,
    rules: [],
    colors: {
      "editor.background": bg,
      "editorGutter.background": bg,
      "minimap.background": bg,
      "editor.lineHighlightBorder": "#00000000",
      "diffEditor.insertedLineBackground": `${added}1f`,
      "diffEditor.insertedTextBackground": `${added}40`,
      "diffEditor.removedLineBackground": `${deleted}1f`,
      "diffEditor.removedTextBackground": `${deleted}40`,
      "diffEditorGutter.insertedLineBackground": `${added}33`,
      "diffEditorGutter.removedLineBackground": `${deleted}33`,
      "diffEditor.unchangedRegionBackground": cssVar("--bg-2", bg),
    },
  });
  monaco.editor.setTheme("arbor");
}

/** Monaco language id from a file name, `plaintext` when unknown. */
export function languageFor(path: string): string {
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  for (const lang of monaco.languages.getLanguages()) {
    if (lang.filenames?.some((f) => f.toLowerCase() === name)) return lang.id;
    if (lang.extensions?.some((ext) => name.endsWith(ext.toLowerCase()))) return lang.id;
  }
  return "plaintext";
}

export { monaco };
