import { useQuery } from "@tanstack/react-query";
import { getBackend, unwrap, type RecentRepo, type RepoSummary } from "../../ipc";
import { RECENT_KEY } from "../welcome/useRepoActions";

/** Repositories of a project folder, by name. */
export function useWorkspaceRepos(folder: string) {
  return useQuery({
    queryKey: RECENT_KEY,
    queryFn: async () => unwrap(await (await getBackend()).commands.listRecentRepos()),
    select: (list: RecentRepo[]) =>
      list.filter((r) => r.folder === folder).sort((a, b) => a.name.localeCompare(b.name)),
  });
}

export const summariesKey = (folder: string) => ["workspace-summaries", folder] as const;

/** Branch, sync and changes of each repository; refreshed every minute. */
export function useSummaries(folder: string, paths: string[]) {
  return useQuery({
    queryKey: [...summariesKey(folder), paths],
    queryFn: async () => unwrap(await (await getBackend()).commands.repoSummaries(paths)),
    enabled: paths.length > 0,
    refetchInterval: 60_000,
  });
}

/** What a batch did to one repository. */
export type RowRun =
  | { state: "queued" | "running" | "done" }
  | { state: "skipped"; reason: SkipReason }
  | { state: "failed"; message: string };

export type SkipReason = "missing" | "noUpstream" | "conflicts";

/**
 * Why "pull all" leaves a repository alone, or null to pull it. Only a fast-forward is
 * attempted, so diverged branches fail on their own and keep their state.
 */
export function pullSkip(s: RepoSummary | undefined): SkipReason | null {
  if (!s || !s.exists || s.error) return "missing";
  if (!s.branch || !s.upstream) return "noUpstream";
  if (s.conflicts > 0) return "conflicts";
  return null;
}

/** Runs `job` on every item, at most `limit` at a time, in order of start. */
export async function runPool<T>(
  items: T[],
  limit: number,
  job: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await job(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
