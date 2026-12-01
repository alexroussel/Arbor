import { useCallback, useEffect, useState } from "react";
import { getBackend, unwrap, type CommitStats } from "../../ipc";

/** Stats by commit id. A commit never changes, so entries never expire. `null`: requested. */
const cache = new Map<string, CommitStats | null>();
const BATCH = 500;

/**
 * Line and file counts of the given commits, fetched in batches when they first become
 * visible (the graph's Changes column). Returns a lookup that re-renders as results arrive.
 */
export function useCommitStats(path: string, shas: readonly string[], enabled: boolean) {
  const [, setVersion] = useState(0);
  const key = enabled ? shas.join(",") : "";

  useEffect(() => {
    if (!key) return;
    const missing = key.split(",").filter((s) => !cache.has(s));
    if (missing.length === 0) return;
    // Wait for scrolling to settle a little before asking.
    const timer = window.setTimeout(() => {
      const wanted = missing.filter((s) => !cache.has(s));
      wanted.forEach((s) => cache.set(s, null));
      void (async () => {
        const commands = (await getBackend()).commands;
        for (let i = 0; i < wanted.length; i += BATCH) {
          const chunk = wanted.slice(i, i + BATCH);
          try {
            for (const s of unwrap(await commands.commitStats(path, chunk))) cache.set(s.sha, s);
          } catch {
            // Let a later render retry.
            chunk.forEach((s) => cache.get(s) === null && cache.delete(s));
          }
        }
        setVersion((v) => v + 1);
      })();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [path, key]);

  return useCallback((sha: string) => cache.get(sha) ?? undefined, []);
}
