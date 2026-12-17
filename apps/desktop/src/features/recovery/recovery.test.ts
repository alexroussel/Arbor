import { describe, expect, it } from "vitest";
import type { RestorePoint } from "../../ipc";
import { suggestBranchName } from "./recovery";

const point = (rest: Partial<RestorePoint>): RestorePoint => ({
  name: "refs/arbor/backup/x-1",
  kind: "operation",
  label: "",
  createdAt: Date.UTC(2026, 11, 17) / 1000,
  expiresAt: 0,
  sha: "abc",
  summary: "",
  files: [],
  ...rest,
});

describe("suggestBranchName", () => {
  it("gives a deleted branch its name back when it is free", () => {
    expect(suggestBranchName(point({ kind: "branch", label: "feature-x" }), ["main"])).toBe(
      "feature-x",
    );
  });

  it("moves a taken name under restored/ and numbers it", () => {
    const p = point({ kind: "branch", label: "main" });
    expect(suggestBranchName(p, ["main"])).toBe("restored/main");
    expect(suggestBranchName(p, ["main", "restored/main"])).toBe("restored/main-2");
  });

  it("names operation and composer points by what they were before", () => {
    expect(suggestBranchName(point({ label: "rebase" }), [])).toBe(
      "restored/before-rebase-2026-12-17",
    );
    expect(suggestBranchName(point({ kind: "compose" }), [])).toBe("restored/compose-2026-12-17");
  });
});
