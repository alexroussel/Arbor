import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { getBackend, unwrap, type HostedRepo, type PullRequest } from "../../ipc";

const NONE: PullRequest[] = [];

export const hostedRepoKey = (path: string) => ["hosted-repo", path] as const;
export const pullsKey = (path: string) => ["pull-requests", path] as const;

/** Hosted repository and open pull requests of each open repository, for code outside React. */
export const usePullState = create<{
  byPath: Record<string, { hosted: HostedRepo | null; pulls: PullRequest[] }>;
  set: (path: string, hosted: HostedRepo | null, pulls: PullRequest[]) => void;
}>((set) => ({
  byPath: {},
  set: (path, hosted, pulls) =>
    set((s) => ({ byPath: { ...s.byPath, [path]: { hosted, pulls } } })),
}));

/** The "create pull request" dialog: which branch, onto which one. */
export const useCreatePull = create<{
  open: boolean;
  head: string;
  base: string | null;
  show: (head: string, base?: string | null) => void;
  hide: () => void;
}>((set) => ({
  open: false,
  head: "",
  base: null,
  show: (head, base = null) => set({ open: true, head, base }),
  hide: () => set({ open: false }),
}));

/** The GitHub repository behind the remotes and its open pull requests. */
export function usePulls(path: string) {
  const hosted = useQuery({
    queryKey: hostedRepoKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.hostedRepo(path)),
    staleTime: 60_000,
  });
  const pulls = useQuery({
    queryKey: pullsKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.pullRequests(path)),
    enabled: !!hosted.data,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: false,
  });
  const repo = hosted.data ?? null;
  const list = repo ? (pulls.data ?? NONE) : NONE;
  useEffect(() => {
    usePullState.getState().set(path, repo, list);
  }, [path, repo, list]);
  return { hosted: repo, pulls: list, query: pulls };
}

/** The open pull request whose head is this local branch, if any. */
export function pullOfBranch(pulls: PullRequest[], branch: string) {
  return pulls.find((p) => p.state === "open" && !p.headFork && p.headBranch === branch) ?? null;
}

/**
 * The merged pull request of a local branch (`pr/<n>` for a fork's), when the branch has
 * no open one: it can go.
 */
export function mergedPullOfBranch(pulls: PullRequest[], branch: string) {
  if (pullOfBranch(pulls, branch)) return null;
  return (
    pulls.find(
      (p) =>
        p.state === "merged" &&
        (p.headFork ? branch === `pr/${p.number}` : p.headBranch === branch),
    ) ?? null
  );
}

/** The pull request shown in place of the graph, per repository. */
export const usePullView = create<{
  byPath: Record<string, number | null>;
  show: (path: string, number: number) => void;
  close: (path: string) => void;
}>((set) => ({
  byPath: {},
  show: (path, number) => set((s) => ({ byPath: { ...s.byPath, [path]: number } })),
  close: (path) => set((s) => ({ byPath: { ...s.byPath, [path]: null } })),
}));

export const pullDetailKey = (path: string, number: number) =>
  ["pull-request", path, number] as const;

/** A pull request title from a branch name: `feature/sync-tasks` → `Sync tasks`. */
export function titleFromBranch(branch: string): string {
  const last = branch.split("/").pop() ?? branch;
  const words = last
    .replace(/^\d+[-_]/, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : branch;
}
