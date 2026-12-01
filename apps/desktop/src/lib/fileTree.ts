/** A folder or a file of a file tree built from repository paths. */
export type FileTreeNode<T> =
  | { kind: "dir"; name: string; path: string; children: FileTreeNode<T>[]; count: number }
  | { kind: "file"; name: string; item: T };

interface Draft<T> {
  dirs: Map<string, Draft<T>>;
  files: { name: string; item: T }[];
}

/**
 * Groups items by folder. Folders come first, then files, each sorted by name; a folder whose
 * only content is one sub-folder is merged with it (`src/features`), as editors do.
 */
export function buildFileTree<T extends { path: string }>(items: readonly T[]): FileTreeNode<T>[] {
  const root: Draft<T> = { dirs: new Map(), files: [] };
  for (const item of items) {
    const parts = item.path.split("/");
    const name = parts.pop() ?? item.path;
    let node = root;
    for (const part of parts) {
      let next = node.dirs.get(part);
      if (!next) {
        next = { dirs: new Map(), files: [] };
        node.dirs.set(part, next);
      }
      node = next;
    }
    node.files.push({ name, item });
  }
  const byName = (a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

  const convert = (draft: Draft<T>, prefix: string): FileTreeNode<T>[] => {
    const dirs = [...draft.dirs.entries()].map(([name, d]): FileTreeNode<T> => {
      let label = name;
      let current = d;
      let path = prefix ? `${prefix}/${name}` : name;
      for (;;) {
        const only = current.files.length === 0 && current.dirs.size === 1;
        const entry = only ? current.dirs.entries().next().value : undefined;
        if (!entry) break;
        const [childName, child] = entry;
        label = `${label}/${childName}`;
        path = `${path}/${childName}`;
        current = child;
      }
      const children = convert(current, path);
      const count = children.reduce((n, c) => n + (c.kind === "dir" ? c.count : 1), 0);
      return { kind: "dir", name: label, path, children, count };
    });
    const files = draft.files.map((f): FileTreeNode<T> => ({ kind: "file", ...f }));
    return [...dirs.sort(byName), ...files.sort(byName)];
  };
  return convert(root, "");
}

/** Every item under a node, in tree order. */
export function itemsOf<T>(node: FileTreeNode<T>): T[] {
  return node.kind === "file" ? [node.item] : node.children.flatMap(itemsOf);
}
