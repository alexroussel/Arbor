import { describe, expect, it } from "vitest";
import type { RestorePoint } from "../../ipc";
import { daysLeft, stashName, suggestBranchName } from "./recovery";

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

describe("daysLeft", () => {
  const created = point({}).createdAt;
  const week = point({ expiresAt: created + 7 * 86_400 });

  it("gives a new point 7 days, even when the clock on screen is a little behind", () => {
    expect(daysLeft(week, created * 1000)).toBe(7);
    expect(daysLeft(week, created * 1000 - 50_000)).toBe(7);
  });

  it("counts down to 0", () => {
    expect(daysLeft(week, (created + 6.5 * 86_400) * 1000)).toBe(1);
    expect(daysLeft(week, (created + 8 * 86_400) * 1000)).toBe(0);
  });
});

describe("stashName", () => {
  it("names a dropped stash by its message", () => {
    expect(stashName(point({ kind: "stash", summary: "On main: try: a sidebar" }))).toBe(
      "try: a sidebar",
    );
  });

  it("keeps git's own text for a stash without a message", () => {
    const summary = "WIP on main: 1a2b3c4 Add tasks";
    expect(stashName(point({ kind: "stash", summary }))).toBe(summary);
  });

  it("is empty for other points", () => {
    expect(stashName(point({ kind: "reset", summary: "reset" }))).toBe("");
  });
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
