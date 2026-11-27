import { useCallback, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getBackend, unwrap, type GraphMeta, type GraphRow } from "../../ipc";
import { DEFAULT_LAYOUT, type GraphLayout } from "../../app/store";

export const CHUNK = 500;
/** Rows requested right after the graph is laid out, before the user scrolls. */
export const INITIAL_ROWS = 2000;

export function graphKey(path: string, layout: GraphLayout) {
  return ["graph", path, "layout", layout] as const;
}

export function useGraphMeta(path: string, layout: GraphLayout = DEFAULT_LAYOUT) {
  return useQuery({
    queryKey: graphKey(path, layout),
    queryFn: async () => {
      const { commands } = await getBackend();
      return unwrap(await commands.loadGraph(path, layout.pinned, layout.hidden, layout.solo));
    },
    staleTime: Infinity,
  });
}

/**
 * Row cache for a laid-out graph, filled chunk by chunk. `ensure` is cheap to call on every
 * scroll frame: chunks already loaded or in flight are skipped.
 */
export function useGraphRows(path: string, meta: GraphMeta | undefined) {
  // One cache per layout: a new `meta` object (reload) starts from an empty cache.
  const [caches] = useState(
    () => new WeakMap<GraphMeta, { chunks: Map<number, GraphRow[]>; inflight: Set<number> }>(),
  );
  const [version, setVersion] = useState(0);
  const cacheFor = useCallback(
    (m: GraphMeta) => {
      let c = caches.get(m);
      if (!c) {
        c = { chunks: new Map(), inflight: new Set() };
        caches.set(m, c);
      }
      return c;
    },
    [caches],
  );

  const ensure = useCallback(
    (start: number, end: number) => {
      if (!meta) return;
      const cache = cacheFor(meta);
      const first = Math.max(0, Math.floor(start / CHUNK));
      const last = Math.min(Math.floor((meta.total - 1) / CHUNK), Math.floor(end / CHUNK));
      for (let c = first; c <= last; c++) {
        if (cache.chunks.has(c) || cache.inflight.has(c)) continue;
        cache.inflight.add(c);
        void (async () => {
          try {
            const { commands } = await getBackend();
            const rows = unwrap(await commands.graphRows(path, c * CHUNK, CHUNK));
            cache.chunks.set(c, rows);
            setVersion((v) => v + 1);
          } finally {
            cache.inflight.delete(c);
          }
        })();
      }
    },
    [meta, path, cacheFor],
  );

  useEffect(() => {
    ensure(0, INITIAL_ROWS - 1);
  }, [ensure]);

  const getRow = useCallback(
    (i: number): GraphRow | undefined =>
      meta ? cacheFor(meta).chunks.get(Math.floor(i / CHUNK))?.[i % CHUNK] : undefined,
    // `version` bumps whenever a chunk lands, so consumers re-render with fresh rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [meta, cacheFor, version],
  );

  return { getRow, ensure, version };
}
