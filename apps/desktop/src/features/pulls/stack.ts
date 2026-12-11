import type { PullRequest } from "../../ipc";

/**
 * Stacked pull requests: one whose base is the branch of another open pull request of the
 * same repository sits on top of it. Forks never take part (their branch lives elsewhere).
 */

const isOpen = (p: PullRequest) => p.state === "open";

/** The open pull request `pull` is stacked on, if any. */
export function stackParent(pulls: PullRequest[], pull: PullRequest) {
  return (
    pulls.find(
      (p) =>
        isOpen(p) && !p.headFork && p.number !== pull.number && p.headBranch === pull.baseBranch,
    ) ?? null
  );
}

/** Open pull requests stacked directly on `pull`. */
export function stackChildren(pulls: PullRequest[], pull: PullRequest) {
  if (pull.headFork) return [];
  return pulls.filter(
    (p) => isOpen(p) && p.number !== pull.number && p.baseBranch === pull.headBranch,
  );
}

export type StackEntry = { pull: PullRequest; depth: number };

/** Walks a stack from its bottom pull request, children right after their parent. */
function walk(pulls: PullRequest[], root: PullRequest, depth: number, seen: Set<number>) {
  const out: StackEntry[] = [];
  if (seen.has(root.number)) return out;
  seen.add(root.number);
  out.push({ pull: root, depth });
  for (const c of stackChildren(pulls, root)) out.push(...walk(pulls, c, depth + 1, seen));
  return out;
}

/** The whole stack `pull` belongs to, bottom first; empty when it is not stacked. */
export function stackOf(pulls: PullRequest[], pull: PullRequest): StackEntry[] {
  let root = pull;
  const seen = new Set<number>([pull.number]);
  for (let p = stackParent(pulls, root); p && !seen.has(p.number); p = stackParent(pulls, p)) {
    seen.add(p.number);
    root = p;
  }
  const all = walk(pulls, root, 0, new Set());
  return all.length > 1 ? all : [];
}

/** Open pull requests in list order, each stack kept together and indented by depth. */
export function orderStacks(open: PullRequest[]): StackEntry[] {
  const seen = new Set<number>();
  const out: StackEntry[] = [];
  for (const p of open) {
    if (seen.has(p.number) || stackParent(open, p)) continue;
    out.push(...walk(open, p, 0, seen));
  }
  // Cycles (a → b → a) have no bottom: list what is left flat.
  for (const p of open) if (!seen.has(p.number)) out.push({ pull: p, depth: 0 });
  return out;
}

/**
 * The merged pull request whose branch `pull` still targets: after it merged, `pull` should
 * merge into that one's base instead.
 */
export function mergedBase(pulls: PullRequest[], pull: PullRequest) {
  return (
    pulls.find((p) => p.state === "merged" && !p.headFork && p.headBranch === pull.baseBranch) ??
    null
  );
}
