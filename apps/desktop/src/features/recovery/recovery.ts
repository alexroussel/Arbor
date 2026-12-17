import type { RestorePoint } from "../../ipc";

export const restorePointsKey = (path: string) => ["restore-points", path] as const;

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
