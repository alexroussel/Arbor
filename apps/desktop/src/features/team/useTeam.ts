import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getBackend, unwrap, type TeamActivity, type WorkingStatus } from "../../ipc";

export const teamKey = (path: string) => ["team", path] as const;

/** A file the user changes that a teammate's branch changes too. */
export interface Overlap {
  path: string;
  /** Who changes it, and on which branch. */
  by: { member: string; branch: string }[];
}

/** Overlapping files, sorted, with every branch that touches each one. */
export function overlapsOf(activity: TeamActivity | undefined): Overlap[] {
  const byPath = new Map<string, Overlap>();
  for (const m of activity?.members ?? [])
    for (const b of m.branches)
      for (const path of b.overlaps) {
        const o = byPath.get(path) ?? { path, by: [] };
        o.by.push({ member: m.name, branch: b.name });
        byPath.set(path, o);
      }
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Team activity of the repository. Re-read when the set of changed files changes (the
 * overlaps depend on it), on focus and every two minutes (new fetches).
 */
export function useTeam(path: string, status: WorkingStatus | undefined) {
  const wip = status
    ? [...status.staged, ...status.unstaged, ...status.conflicted]
        .map((f) => f.path)
        .sort()
        .join("\n")
    : "";
  return useQuery({
    queryKey: [...teamKey(path), status?.head ?? "", wip],
    queryFn: async () => unwrap(await (await getBackend()).commands.teamActivity(path)),
    enabled: status !== undefined,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    refetchInterval: 120_000,
    refetchOnWindowFocus: true,
  });
}
