import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { getBackend, IpcFailure, unwrap } from "../../ipc";
import { useUi } from "../../app/store";
import { toast } from "../../components/Toaster";
import { useErrorMessage } from "../welcome/useRepoActions";
import { statusKey } from "./useRepoData";

export const lastFetchKey = (path: string | null) => ["last-fetch", path] as const;

async function lastFetch(path: string): Promise<number | null> {
  const secs = unwrap(await (await getBackend()).commands.lastFetch(path));
  return secs === null ? null : secs * 1000;
}

/** When `path` was last fetched, in milliseconds (null: never). */
export function useLastFetch(path: string | null) {
  return useQuery({
    queryKey: lastFetchKey(path),
    enabled: path !== null,
    queryFn: () => lastFetch(path ?? ""),
    // Fetches made outside Arbor (terminal, IDE) show up too.
    refetchInterval: 60_000,
  });
}

let counter = 0;

/**
 * Fetches every remote of the open repository in the background, every
 * `autoFetchMinutes` (off by default: no network request without the user opting in).
 * The first run happens soon after opening when the last fetch is older than the interval.
 * A failure is reported once, until a fetch succeeds again.
 */
export function useAutoFetch(path: string) {
  const minutes = useUi((s) => s.autoFetchMinutes);
  const qc = useQueryClient();
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const latest = useRef({ t, errorMessage });
  useEffect(() => {
    latest.current = { t, errorMessage };
  });

  useEffect(() => {
    if (minutes === 0) return;
    const intervalMs = minutes * 60_000;
    let failed = false;
    let disposed = false;

    const tick = async () => {
      // Never compete with an operation the user started.
      if (disposed || useUi.getState().op) return;
      const { commands } = await getBackend();
      const r = await commands.fetchRemote(`auto-fetch-${counter++}`, path, null, true);
      if (disposed) return;
      if (r.status === "ok") {
        failed = false;
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["graph", path] }),
          qc.invalidateQueries({ queryKey: statusKey(path) }),
          qc.invalidateQueries({ queryKey: lastFetchKey(path) }),
        ]);
      } else if (!failed && r.error.code !== "cancelled") {
        failed = true;
        const { t, errorMessage } = latest.current;
        toast.error(
          t("sync.autoFetchFailed", {
            message: errorMessage(
              new IpcFailure(r.error.code, r.error.message, r.error.problem ?? undefined),
            ),
          }),
        );
      }
    };

    let first: ReturnType<typeof setTimeout> | undefined;
    void qc
      .fetchQuery({ queryKey: lastFetchKey(path), queryFn: () => lastFetch(path) })
      .then((last) => {
        if (disposed) return;
        if (last === null || Date.now() - last >= intervalMs) first = setTimeout(tick, 3_000);
      })
      .catch(() => undefined);
    const id = setInterval(() => void tick(), intervalMs);
    return () => {
      disposed = true;
      clearTimeout(first);
      clearInterval(id);
    };
  }, [minutes, path, qc]);
}
