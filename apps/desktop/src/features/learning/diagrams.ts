import type { Concept } from "./lessons";

/** A commit in a lesson diagram: its column (time, left to right) and lane. */
export type DiagramNode = {
  id: string;
  col: number;
  lane: number;
  parents: string[];
  /** Still in the repository but no longer on a branch (reset, rebase leftovers). */
  ghost?: boolean;
};
export type LabelKind = "branch" | "remote" | "tag" | "stash";
export type DiagramLabel = { text: string; at: string; kind: LabelKind; head?: boolean };
/** One state of the repository: commits, the refs on them, and uncommitted work on `wip`. */
export type Scene = { nodes: DiagramNode[]; labels: DiagramLabel[]; wip?: string };
export type Diagram = { before: Scene; after: Scene };

const n = (id: string, col: number, lane: number, ...parents: string[]): DiagramNode => ({
  id,
  col,
  lane,
  parents,
});
const ghost = (node: DiagramNode): DiagramNode => ({ ...node, ghost: true });
const head = (text: string, at: string): DiagramLabel => ({ text, at, kind: "branch", head: true });
const branch = (text: string, at: string): DiagramLabel => ({ text, at, kind: "branch" });
const remote = (text: string, at: string): DiagramLabel => ({ text, at, kind: "remote" });

const a = n("a", 0, 0);
const b = n("b", 1, 0, "a");
const c = n("c", 2, 0, "b");
const d = n("d", 3, 0, "c");
// A feature branch started from b.
const f1 = n("f1", 2, 1, "b");
const f2 = n("f2", 3, 1, "f1");

export const DIAGRAMS: Record<Concept, Diagram> = {
  commit: {
    before: { nodes: [a, b], labels: [head("main", "b")], wip: "b" },
    after: { nodes: [a, b, c], labels: [head("main", "c")] },
  },
  amend: {
    before: { nodes: [a, b], labels: [head("main", "b")], wip: "b" },
    after: {
      nodes: [a, ghost(n("b", 1, 1, "a")), n("b2", 1, 0, "a")],
      labels: [head("main", "b2")],
    },
  },
  branch: {
    before: { nodes: [a, b], labels: [head("main", "b")] },
    after: { nodes: [a, b], labels: [branch("main", "b"), head("feature", "b")] },
  },
  checkout: {
    before: { nodes: [a, b, c, f1], labels: [head("main", "c"), branch("feature", "f1")] },
    after: { nodes: [a, b, c, f1], labels: [branch("main", "c"), head("feature", "f1")] },
  },
  merge: {
    before: { nodes: [a, b, c, f1, f2], labels: [head("main", "c"), branch("feature", "f2")] },
    after: {
      nodes: [a, b, c, f1, f2, n("m", 4, 0, "c", "f2")],
      labels: [head("main", "m"), branch("feature", "f2")],
    },
  },
  fastForward: {
    before: { nodes: [a, b, c, d], labels: [head("main", "b"), branch("feature", "d")] },
    after: { nodes: [a, b, c, d], labels: [head("main", "d"), branch("feature", "d")] },
  },
  squash: {
    before: { nodes: [a, b, c, f1, f2], labels: [head("main", "c"), branch("feature", "f2")] },
    after: {
      nodes: [a, b, c, f1, f2, n("s", 4, 0, "c")],
      labels: [head("main", "s"), branch("feature", "f2")],
    },
  },
  rebase: {
    before: { nodes: [a, b, c, f1, f2], labels: [branch("main", "c"), head("feature", "f2")] },
    after: {
      nodes: [a, b, c, ghost(f1), ghost(f2), n("f1b", 3, 2, "c"), n("f2b", 4, 2, "f1b")],
      labels: [branch("main", "c"), head("feature", "f2b")],
    },
  },
  cherryPick: {
    before: { nodes: [a, b, c, f1, f2], labels: [head("main", "c"), branch("feature", "f2")] },
    after: {
      nodes: [a, b, c, f1, f2, n("f2c", 4, 0, "c")],
      labels: [head("main", "f2c"), branch("feature", "f2")],
    },
  },
  revert: {
    before: { nodes: [a, b, c], labels: [head("main", "c")] },
    after: { nodes: [a, b, c, n("r", 3, 0, "c")], labels: [head("main", "r")] },
  },
  reset: {
    before: { nodes: [a, b, c], labels: [head("main", "c")] },
    after: { nodes: [a, b, ghost(c)], labels: [head("main", "b")], wip: "b" },
  },
  stash: {
    before: { nodes: [a, b], labels: [head("main", "b")], wip: "b" },
    after: {
      nodes: [a, b, n("st", 2, 1, "b")],
      labels: [head("main", "b"), { text: "stash@{0}", at: "st", kind: "stash" }],
    },
  },
  stashPop: {
    before: {
      nodes: [a, b, n("st", 2, 1, "b")],
      labels: [head("main", "b"), { text: "stash@{0}", at: "st", kind: "stash" }],
    },
    after: { nodes: [a, b], labels: [head("main", "b")], wip: "b" },
  },
  fetch: {
    before: { nodes: [a, b], labels: [head("main", "b"), remote("origin/main", "b")] },
    after: {
      nodes: [a, b, n("c", 2, 1, "b"), n("d", 3, 1, "c")],
      labels: [head("main", "b"), remote("origin/main", "d")],
    },
  },
  pull: {
    before: { nodes: [a, b], labels: [head("main", "b"), remote("origin/main", "b")] },
    after: { nodes: [a, b, c, d], labels: [head("main", "d"), remote("origin/main", "d")] },
  },
  push: {
    before: { nodes: [a, b, c, d], labels: [head("main", "d"), remote("origin/main", "b")] },
    after: { nodes: [a, b, c, d], labels: [head("main", "d"), remote("origin/main", "d")] },
  },
  forcePush: {
    before: {
      nodes: [a, b, c, n("x", 2, 1, "b")],
      labels: [head("main", "c"), remote("origin/main", "x")],
    },
    after: {
      nodes: [a, b, c, ghost(n("x", 2, 1, "b"))],
      labels: [head("main", "c"), remote("origin/main", "c")],
    },
  },
  tag: {
    before: { nodes: [a, b, c], labels: [head("main", "c")] },
    after: {
      nodes: [a, b, c],
      labels: [head("main", "c"), { text: "v1.0", at: "c", kind: "tag" }],
    },
  },
};
