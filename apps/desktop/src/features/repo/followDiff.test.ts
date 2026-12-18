import { describe, expect, it } from "vitest";
import type { FileChange } from "../../ipc";
import type { DiffFile } from "../diff/DiffView";
import { followDiff } from "./followDiff";

const change = (path: string, status: FileChange["status"] = "modified"): FileChange => ({
  path,
  oldPath: null,
  status,
});
const diff = (
  path: string,
  kind: "staged" | "unstaged",
  status: DiffFile["status"] = "modified",
): DiffFile => ({
  path,
  oldPath: null,
  status,
  target: { kind },
});
const lists = (l: Partial<Record<"staged" | "unstaged" | "conflicted", FileChange[]>>) => ({
  staged: [],
  unstaged: [],
  conflicted: [],
  ...l,
});

describe("followDiff", () => {
  it("keeps a diff whose file is still in its list", () => {
    const open = diff("a.ts", "unstaged");
    expect(followDiff(lists({ unstaged: [change("a.ts")] }), open)).toBe(open);
  });

  it("keeps a conflicted file open for the merge tool", () => {
    const open = diff("README.md", "unstaged", "conflicted");
    expect(followDiff(lists({ conflicted: [change("README.md", "conflicted")] }), open)).toBe(open);
  });

  it("follows a staged file to the staged list", () => {
    const next = followDiff(lists({ staged: [change("a.ts", "added")] }), diff("a.ts", "unstaged"));
    expect(next?.target).toEqual({ kind: "staged" });
    expect(next?.status).toBe("added");
  });

  it("closes once the change is gone", () => {
    expect(followDiff(lists({}), diff("a.ts", "staged"))).toBeNull();
  });
});
