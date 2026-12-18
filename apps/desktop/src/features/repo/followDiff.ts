import type { FileChange } from "../../ipc";
import type { DiffFile } from "../diff/DiffView";

/** The lists of the working tree a diff of local changes can be opened from. */
export interface ChangeLists {
  staged: FileChange[];
  unstaged: FileChange[];
  conflicted: FileChange[];
}

/**
 * Where the open diff of a local file goes once the status changes: it stays while the file
 * is still in its list (or still conflicted, which the merge tool shows), moves to the other
 * list when the file was staged or unstaged, and closes (`null`) when the change is gone.
 * Returns `open` itself when nothing changes.
 */
export function followDiff(lists: ChangeLists, open: DiffFile | null): DiffFile | null {
  const kind = open?.target.kind;
  if (!open || (kind !== "unstaged" && kind !== "staged")) return open;
  if (lists.conflicted.some((c) => c.path === open.path)) return open;
  const [here, there] =
    kind === "unstaged" ? [lists.unstaged, lists.staged] : [lists.staged, lists.unstaged];
  if (here.some((c) => c.path === open.path)) return open;
  const moved = there.find((c) => c.path === open.path);
  if (!moved) return null;
  return {
    ...open,
    status: moved.status,
    target: { kind: kind === "unstaged" ? "staged" : "unstaged" },
  };
}
