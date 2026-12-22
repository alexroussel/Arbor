import type { RestorePoint } from "../../ipc";

export const restorePointsKey = (path: string) => ["restore-points", path] as const;

/**
 * Whole days left before a restore point is deleted. `now` is refreshed once a minute, so it
 * can be behind a point just made: that one still has its full time left, not more.
 */
export function daysLeft(point: RestorePoint, now: number): number {
  const from = Math.max(now, point.createdAt * 1000);
  return Math.max(0, Math.ceil((point.expiresAt * 1000 - from) / 86_400_000));
}

/** The message of a dropped stash, without git's "On <branch>: " prefix. */
export function stashName(point: RestorePoint): string {
  return point.kind === "stash" ? point.summary.replace(/^On [^:]+: /, "") : "";
}

/**
 * A free branch name for a restore point: the deleted branch's own name when it is free,
 * else a `restored/…` name, numbered when taken.
 */
export function suggestBranchName(point: RestorePoint, taken: readonly string[]): string {
  const date = point.createdAt > 0 ? new Date(point.createdAt * 1000) : null;
  const stamp = date ? date.toISOString().slice(0, 10) : "point";
  const base =
    point.kind === "branch" && point.label
      ? point.label
      : `restored/${point.kind === "operation" && point.label ? `before-${point.label}` : point.kind}-${stamp}`;
  if (!taken.includes(base)) return base;
  const restored = base.startsWith("restored/") ? base : `restored/${base}`;
  for (let i = 1; ; i++) {
    const name = i === 1 ? restored : `${restored}-${i}`;
    if (!taken.includes(name)) return name;
  }
}
