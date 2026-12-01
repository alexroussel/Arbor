import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getBackend } from "../../ipc";
import { statusKey, submodulesKey, worktreesKey } from "./useRepoData";
import { lastFetchKey } from "./useAutoFetch";

/**
 * Watches the repository on disk while its view is open, and refreshes what changed:
 * the status and diffs for working tree edits, the graph for ref changes.
 */
export function useRepoWatcher(path: string) {
  const qc = useQueryClient();
  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    // Keep a running refetch rather than restarting it on every burst of events.
    const refresh = (queryKey: readonly unknown[]) =>
      void qc.invalidateQueries({ queryKey }, { cancelRefetch: false });
    // Resolves to whether this view holds a watch, so cleanup releases exactly that one.
    const watching = getBackend().then(async ({ commands, onRepoChanged }) => {
      if (disposed) return false;
      unsubscribe = await onRepoChanged(({ path: changed, change }) => {
        if (changed !== path) return;
        if (change.worktree) {
          refresh(statusKey(path));
          refresh(["diff", path]);
          refresh(worktreesKey(path));
          refresh(submodulesKey(path));
        }
        if (change.refs) {
          refresh(["graph", path]);
          refresh(statusKey(path));
          refresh(lastFetchKey(path));
          refresh(worktreesKey(path));
        }
      });
      if (disposed) return false;
      // A repository on a drive that cannot be watched still works, without live refresh.
      return (await commands.watchRepository(path)).status === "ok";
    });
    return () => {
      disposed = true;
      void watching.then(async (held) => {
        unsubscribe?.();
        if (held) await (await getBackend()).commands.unwatchRepository(path);
      });
    };
  }, [path, qc]);
}
