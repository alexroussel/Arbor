import { describe, expect, it } from "vitest";
import type { BlameCommit } from "../../ipc";
import { ageOf, blameBlocks } from "./blame";

const commit = (authorTime: number, uncommitted = false): BlameCommit => ({
  sha: String(authorTime),
  authorName: "A",
  authorEmail: "a@x",
  authorTime,
  summary: "",
  path: "f",
  uncommitted,
});

describe("blameBlocks", () => {
  it("groups consecutive lines of the same commit", () => {
    expect(blameBlocks([0, 0, 1, 0, 0, 0])).toEqual([
      { start: 0, count: 2, commit: 0 },
      { start: 2, count: 1, commit: 1 },
      { start: 3, count: 3, commit: 0 },
    ]);
    expect(blameBlocks([])).toEqual([]);
  });
});

describe("ageOf", () => {
  it("spreads commits from newest to oldest by rank", () => {
    expect(ageOf([commit(10), commit(300), commit(20)])).toEqual([1, 0, 0.5]);
  });

  it("counts uncommitted lines as the newest and a single commit as new", () => {
    expect(ageOf([commit(5), commit(0, true)])).toEqual([0, 0]);
  });
});
