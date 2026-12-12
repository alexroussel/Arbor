import { describe, expect, it } from "vitest";
import type { TeamActivity, TeamBranch } from "../../ipc";
import { overlapsOf } from "./useTeam";

const branch = (name: string, overlaps: string[]): TeamBranch => ({
  name,
  commits: 1,
  updated: 0,
  files: overlaps,
  fileCount: overlaps.length,
  overlaps,
  coAuthors: [],
});

describe("overlapsOf", () => {
  it("groups the branches touching each overlapping file", () => {
    const activity: TeamActivity = {
      base: "origin/main",
      myFiles: ["a.ts", "b.ts"],
      members: [
        {
          name: "Bo",
          email: "bo@x",
          isMe: false,
          lastActive: 0,
          branches: [branch("origin/x", ["b.ts", "a.ts"])],
        },
        {
          name: "Cy",
          email: "cy@x",
          isMe: false,
          lastActive: 0,
          branches: [branch("origin/y", ["b.ts"]), branch("origin/z", [])],
        },
      ],
    };
    expect(overlapsOf(activity)).toEqual([
      { path: "a.ts", by: [{ member: "Bo", branch: "origin/x" }] },
      {
        path: "b.ts",
        by: [
          { member: "Bo", branch: "origin/x" },
          { member: "Cy", branch: "origin/y" },
        ],
      },
    ]);
  });

  it("is empty without data", () => {
    expect(overlapsOf(undefined)).toEqual([]);
  });
});
