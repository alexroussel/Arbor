import { useEffect } from "react";
import { create } from "zustand";

/** Every file seen conflicted since the conflicts of each repository began. */
const useSeen = create<{
  seen: Record<string, string[]>;
  set: (repo: string, files: string[]) => void;
}>((set) => ({
  seen: {},
  set: (repo, files) => set((s) => ({ seen: { ...s.seen, [repo]: files } })),
}));

/**
 * The conflicted files of `repo` with those already resolved, for "2/5 resolved": files seen
 * conflicted are remembered until no conflict is left.
 */
export function useConflictSession(repo: string, current: string[]) {
  const seen = useSeen((s) => s.seen[repo]);
  const key = current.join("\0");
  useEffect(() => {
    const store = useSeen.getState();
    const before = store.seen[repo] ?? [];
    if (current.length === 0) {
      if (before.length) store.set(repo, []);
      return;
    }
    const added = current.filter((f) => !before.includes(f));
    if (added.length) store.set(repo, [...before, ...added]);
    // `key` stands for `current`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, key]);
  const all = [...(seen ?? [])];
  for (const f of current) if (!all.includes(f)) all.push(f);
  const files = all.map((path) => ({ path, resolved: !current.includes(path) }));
  return { files, resolved: files.filter((f) => f.resolved).length, total: files.length };
}
