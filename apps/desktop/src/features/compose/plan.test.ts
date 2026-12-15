import { describe, expect, it } from "vitest";
import {
  addDraft,
  commit,
  drafts,
  editDraft,
  history,
  leftOut,
  moveDraft,
  moveUnit,
  problem,
  redo,
  removeDraft,
  toPlan,
  undo,
} from "./plan";

const start = () =>
  drafts([
    { summary: "feat: a", description: "", units: [0, 1] },
    { summary: "fix: b", description: "", units: [2] },
  ]);

describe("compose plan", () => {
  it("moves units between commits and out of them", () => {
    const p = start();
    const [a, b] = [p[0]?.key ?? "", p[1]?.key ?? ""];
    const moved = moveUnit(p, 1, b, 2);
    expect(moved.map((d) => d.units)).toEqual([[0], [1, 2]]);
    const out = moveUnit(moved, 0, null);
    expect(out.map((d) => d.units)).toEqual([[], [1, 2]]);
    expect(leftOut(out, [0, 1, 2, 3])).toEqual([0, 3]);
    expect(moveUnit(out, 0, a).map((d) => d.units)).toEqual([[0], [1, 2]]);
  });

  it("adds, removes, reorders and edits commits", () => {
    let p = addDraft(start());
    expect(p).toHaveLength(3);
    const key = p[1]?.key ?? "";
    p = moveDraft(p, key, -1);
    expect(p[0]?.summary).toBe("fix: b");
    expect(moveDraft(p, key, -1)).toBe(p);
    p = editDraft(p, key, { summary: "fix: better" });
    expect(p[0]?.summary).toBe("fix: better");
    p = removeDraft(p, key);
    expect(leftOut(p, [0, 1, 2])).toEqual([2]);
  });

  it("undoes and redoes, folding typing into one step", () => {
    const p = start();
    const key = p[0]?.key ?? "";
    let h = history(p);
    h = commit(h, editDraft(h.present, key, { summary: "f" }), `summary:${key}`);
    h = commit(h, editDraft(h.present, key, { summary: "fe" }), `summary:${key}`);
    h = commit(h, moveUnit(h.present, 0, null));
    expect(h.past).toHaveLength(2);
    h = undo(h);
    expect(h.present[0]?.units).toEqual([0, 1]);
    expect(h.present[0]?.summary).toBe("fe");
    h = undo(h);
    expect(h.present[0]?.summary).toBe("feat: a");
    expect(undo(h)).toBe(h);
    h = redo(redo(h));
    expect(h.present[0]?.units).toEqual([1]);
    expect(redo(h)).toBe(h);
  });

  it("checks and exports the plan", () => {
    const p = addDraft(start());
    expect(problem(p)).toBeNull();
    expect(toPlan(p)).toHaveLength(2);
    expect(problem(editDraft(p, p[0]?.key ?? "", { summary: " " }))).toBe("summary");
    expect(problem(p.map((d) => ({ ...d, units: [] })))).toBe("empty");
  });
});
