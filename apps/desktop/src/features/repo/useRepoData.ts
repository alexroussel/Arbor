import { flowKey } from "../flow/flow";
import { lfsKey } from "../lfs/lfs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getBackend, unwrap, type CommitRequest, type Commands } from "../../ipc";

export const statusKey = (path: string) => ["status", path] as const;
/** Under the status key, so every status refresh also re-reads the paused operation. */
export const pausedKey = (path: string) => ["status", path, "paused"] as const;
export const remotesKey = (path: string) => ["remotes", path] as const;

export function useRemotes(path: string) {
  return useQuery({
    queryKey: remotesKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.listRemotes(path)),
  });
}
export const worktreesKey = (path: string) => ["worktrees", path] as const;
export const submodulesKey = (path: string) => ["submodules", path] as const;

export function useWorktrees(path: string) {
  return useQuery({
    queryKey: worktreesKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.listWorktrees(path)),
    // Other worktrees are not watched: their change counts refresh on a slow timer.
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
}

export function useSubmodules(path: string) {
  return useQuery({
    queryKey: submodulesKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.listSubmodules(path)),
    refetchOnWindowFocus: true,
  });
}

export function useFlowConfig(path: string) {
  return useQuery({
    queryKey: flowKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.flowConfig(path)),
  });
}

export function useLfsStatus(path: string) {
  return useQuery({
    queryKey: lfsKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.lfsStatus(path)),
    refetchOnWindowFocus: true,
  });
}

export const detailsKey = (path: string, sha: string) => ["commit", path, sha] as const;

export function useWorkingStatus(path: string) {
  return useQuery({
    queryKey: statusKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.workingStatus(path)),
    // Cheap (one `git status`); keeps the WIP node fresh until the file watcher lands.
    refetchInterval: 4000,
    refetchOnWindowFocus: true,
  });
}

export function useCommitDetails(path: string, sha: string | null) {
  return useQuery({
    queryKey: detailsKey(path, sha ?? ""),
    queryFn: async () => unwrap(await (await getBackend()).commands.commitDetails(path, sha ?? "")),
    enabled: sha !== null,
    staleTime: Infinity,
  });
}

type Unwrapped<K extends keyof Commands> =
  Awaited<ReturnType<Commands[K]>> extends { status: "ok"; data: infer D } | { status: "error" }
    ? D
    : never;

/** Mutation helper: runs a write command, then refreshes status (and the graph if asked). */
export function useRepoMutation<K extends keyof Commands, V>(
  path: string,
  command: K,
  toArgs: (vars: V) => Parameters<Commands[K]>,
  options: { refreshGraph?: boolean } = {},
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: V): Promise<Unwrapped<K>> => {
      const { commands } = await getBackend();
      const fn = commands[command] as (...args: Parameters<Commands[K]>) => ReturnType<Commands[K]>;
      const result = (await fn(...toArgs(vars))) as Parameters<typeof unwrap>[0];
      return unwrap(result) as Unwrapped<K>;
    },
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: statusKey(path) });
      await qc.invalidateQueries({ queryKey: ["journal", path] });
      if (options.refreshGraph) await qc.invalidateQueries({ queryKey: ["graph", path] });
    },
  });
}

export function useStaging(path: string) {
  const stage = useRepoMutation(path, "stagePaths", (paths: string[]) => [path, paths]);
  const unstage = useRepoMutation(path, "unstagePaths", (paths: string[]) => [path, paths]);
  const stageAll = useRepoMutation(path, "stageAll", () => [path]);
  const unstageAll = useRepoMutation(path, "unstageAll", () => [path]);
  const discard = useRepoMutation(path, "discardPaths", (paths: string[]) => [path, paths]);
  const commit = useRepoMutation(path, "createCommit", (req: CommitRequest) => [path, req], {
    refreshGraph: true,
  });
  return { stage, unstage, stageAll, unstageAll, discard, commit };
}

/** The merge, rebase, cherry-pick or revert git has paused, or `null`. */
export function usePausedOperation(path: string) {
  return useQuery({
    queryKey: pausedKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.pausedOperation(path)),
  });
}
