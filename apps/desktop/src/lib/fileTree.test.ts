import { describe, expect, it } from "vitest";
import { buildFileTree, itemsOf, type FileTreeNode } from "./fileTree";

const shape = (nodes: FileTreeNode<{ path: string }>[]): unknown[] =>
  nodes.map((n) => (n.kind === "dir" ? { [`${n.name} (${n.count})`]: shape(n.children) } : n.name));

describe("buildFileTree", () => {
  it("groups by folder, folders first, and merges single-folder chains", () => {
    const tree = buildFileTree(
      ["README.md", "src/app.ts", "src/lib/b.ts", "src/lib/a.ts", "docs/guide/intro.md"].map(
        (path) => ({ path }),
      ),
    );
    expect(shape(tree)).toEqual([
      { "docs/guide (1)": ["intro.md"] },
      { "src (3)": [{ "lib (2)": ["a.ts", "b.ts"] }, "app.ts"] },
      "README.md",
    ]);
    const src = tree[1]!;
    expect(src.kind === "dir" && src.path).toBe("src");
    expect(itemsOf(src).map((i) => i.path)).toEqual(["src/lib/a.ts", "src/lib/b.ts", "src/app.ts"]);
  });

  it("keeps the full path of merged folders", () => {
    const [dir] = buildFileTree([{ path: "a/b/c/file.txt" }]);
    expect(dir).toMatchObject({ kind: "dir", name: "a/b/c", path: "a/b/c", count: 1 });
  });

  it("returns nothing for no items", () => {
    expect(buildFileTree([])).toEqual([]);
  });
});
