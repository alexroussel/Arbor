import { describe, expect, it } from "vitest";
import type { PullRequest } from "../../ipc";
import { mergedBase, orderStacks, stackOf, stackParent } from "./stack";

function pr(number: number, head: string, base: string, extra: Partial<PullRequest> = {}) {
  return {
    number,
    state: "open",
    title: `PR ${number}`,
    headBranch: head,
    headFork: null,
    baseBranch: base,
    ...extra,
  } as PullRequest;
}

describe("pull request stacks", () => {
  const a = pr(1, "feature/a", "main");
  const b = pr(2, "feature/b", "feature/a");
  const c = pr(3, "feature/c", "feature/b");
  const other = pr(4, "fix/x", "main");
  const pulls = [c, other, b, a];

  it("finds the pull request below", () => {
    expect(stackParent(pulls, b)?.number).toBe(1);
    expect(stackParent(pulls, a)).toBeNull();
    // A fork's branch of the same name is not part of the stack.
    const fork = pr(5, "feature/a", "main", { headFork: "someone/app" });
    expect(stackParent([fork, b], b)).toBeNull();
  });

  it("lists the whole stack bottom first", () => {
    expect(stackOf(pulls, c).map((e) => [e.pull.number, e.depth])).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
    ]);
    expect(stackOf(pulls, other)).toEqual([]);
  });

  it("keeps each stack together in the list", () => {
    expect(orderStacks(pulls).map((e) => `${e.pull.number}:${e.depth}`)).toEqual([
      "4:0",
      "1:0",
      "2:1",
      "3:2",
    ]);
    // A cycle has no bottom and stays flat.
    const x = pr(6, "x", "y");
    const y = pr(7, "y", "x");
    expect(orderStacks([x, y]).map((e) => e.depth)).toEqual([0, 0]);
  });

  it("finds a merged base to move off", () => {
    const merged = pr(1, "feature/a", "main", { state: "merged" });
    expect(mergedBase([merged, b], b)?.number).toBe(1);
    expect(mergedBase([a, b], b)).toBeNull();
  });
});
