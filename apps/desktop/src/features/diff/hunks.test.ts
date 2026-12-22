import { describe, expect, it } from "vitest";
import type { Hunk } from "../../ipc";
import { analyzeHunks, linesInNewRange, linesInOldRange } from "./hunks";

const hunk: Hunk = {
  oldStart: 1,
  oldLines: 4,
  newStart: 1,
  newLines: 5,
  header: "",
  lines: [" a", "-b", "+B", "+B2", " c", "-d"],
};

describe("hunk analysis", () => {
  it("numbers changed lines like git apply", () => {
    const [info] = analyzeHunks([hunk]);
    expect(info?.changes).toEqual([
      { ref: { old: true, line: 2 }, anchor: 2 },
      { ref: { old: false, line: 2 }, anchor: 2 },
      { ref: { old: false, line: 3 }, anchor: 3 },
      { ref: { old: true, line: 4 }, anchor: 5 },
    ]);
    expect(info?.firstNew).toBe(2);
    expect(info?.lastNew).toBe(5);
  });

  it("takes a hunk that rewrites a very long file", () => {
    const n = 200_000;
    const lines = [...Array<string>(n).fill("-a"), ...Array<string>(n).fill("+b")];
    const [info] = analyzeHunks([
      { oldStart: 1, oldLines: n, newStart: 1, newLines: n, header: "", lines },
    ]);
    expect(info?.changes).toHaveLength(2 * n);
    expect([info?.firstNew, info?.lastNew]).toEqual([1, n]);
  });

  it("maps a new-side selection to added lines and anchored removals", () => {
    const info = analyzeHunks([hunk]);
    expect(linesInNewRange(info, 2, 2)).toEqual([
      { old: true, line: 2 },
      { old: false, line: 2 },
    ]);
    expect(linesInNewRange(info, 3, 3)).toEqual([{ old: false, line: 3 }]);
  });

  it("maps an old-side selection to removed lines only", () => {
    const info = analyzeHunks([hunk]);
    expect(linesInOldRange(info, 1, 4)).toEqual([
      { old: true, line: 2 },
      { old: true, line: 4 },
    ]);
  });

  it("handles hunks of empty files", () => {
    const [info] = analyzeHunks([
      { oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, header: "", lines: ["+x", "+y"] },
    ]);
    expect(info?.changes.map((c) => c.ref)).toEqual([
      { old: false, line: 1 },
      { old: false, line: 2 },
    ]);
  });
});
