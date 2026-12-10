/** Ready-made ignore patterns for an untracked file, most specific first. */
export interface IgnoreSuggestion {
  kind: "file" | "extension" | "folder";
  pattern: string;
}

/** Escapes the characters `.gitignore` treats specially in a literal name. */
function literal(name: string): string {
  return name.replace(/[\\*?[\]!#]/g, (c) => `\\${c}`).replace(/ $/, "\\ ");
}

export function ignoreSuggestions(path: string): IgnoreSuggestion[] {
  const parts = path.split("/").filter(Boolean);
  const name = parts.at(-1) ?? "";
  const out: IgnoreSuggestion[] = [{ kind: "file", pattern: `/${parts.map(literal).join("/")}` }];
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) {
    out.push({ kind: "extension", pattern: `*${literal(name.slice(dot))}` });
  }
  if (parts.length > 1) {
    out.push({ kind: "folder", pattern: `/${parts.slice(0, -1).map(literal).join("/")}/` });
  }
  return out;
}
