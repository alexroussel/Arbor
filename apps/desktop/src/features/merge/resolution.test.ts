import { describe, expect, it } from "vitest";
import type { MergeRegion } from "../../ipc";
import {
  buildOutput,
  conflictOutput,
  emptyChoice,
  finalText,
  hasPick,
  sideChoice,
  type ConflictRegion,
} from "./resolution";

const conflict: ConflictRegion = {
  kind: "conflict",
  ours: ["o1", "o2"],
  base: ["b"],
  theirs: ["t1"],
};
const regions: MergeRegion[] = [
  { kind: "same", lines: ["a", "b"] },
  conflict,
  { kind: "same", lines: ["z"] },
  { kind: "conflict", ours: ["x"], base: [], theirs: ["y"] },
];

describe("conflictOutput", () => {
  it("keeps the picked lines, ours first unless swapped", () => {
    const c = { ours: [false, true], theirs: [true], theirsFirst: false };
    expect(conflictOutput(conflict, c)).toEqual(["o2", "t1"]);
    expect(conflictOutput(conflict, { ...c, theirsFirst: true })).toEqual(["t1", "o2"]);
    expect(conflictOutput(conflict, emptyChoice(conflict))).toEqual([]);
    expect(conflictOutput(conflict, sideChoice(conflict, "theirs"))).toEqual(["t1"]);
  });

  it("knows when something is picked", () => {
    expect(hasPick(emptyChoice(conflict))).toBe(false);
    expect(hasPick(sideChoice(conflict, "ours"))).toBe(true);
  });
});

describe("buildOutput", () => {
  it("joins regions and locates each conflict's lines", () => {
    const out = buildOutput(regions, [sideChoice(conflict, "ours"), emptyChoice(conflict)]);
    expect(out.text).toBe("a\nb\no1\no2\nz\n");
    expect(out.spans).toEqual([
      { line: 3, count: 2 },
      { line: 6, count: 0 },
    ]);
  });

  it("drops the last newline only when the file had none", () => {
    expect(finalText("a\n", false)).toBe("a");
    expect(finalText("a\n", true)).toBe("a\n");
    expect(finalText("", false)).toBe("");
  });
});
