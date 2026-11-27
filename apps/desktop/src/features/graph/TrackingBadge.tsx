import { createContext, useContext } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, CloudOff } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { getBackend, unwrap, type BranchTracking } from "../../ipc";

/** Ahead/behind counts by local branch name, provided by the repository view. */
export const TrackingContext = createContext<Map<string, BranchTracking>>(new Map());

/** Under the graph's key, so every graph refresh (fetch, pull, commit…) refreshes it too. */
export function useBranchTracking(path: string) {
  const query = useQuery({
    queryKey: ["graph", path, "tracking"],
    queryFn: async () => unwrap(await (await getBackend()).commands.branchTracking(path)),
  });
  return query.data;
}

/** `↑2 ↓1` next to a local branch, or a crossed cloud when its upstream is gone. */
export function TrackingBadge({ branch }: { branch: string }) {
  const { t } = useTranslation();
  const tracking = useContext(TrackingContext).get(branch);
  if (!tracking) return null;
  if (tracking.gone) {
    return (
      <span title={t("graph.upstreamGone", { upstream: tracking.upstream })}>
        <CloudOff size={11} aria-label={t("graph.upstreamGone", { upstream: tracking.upstream })} />
      </span>
    );
  }
  if (!tracking.ahead && !tracking.behind) return null;
  const label = t("graph.aheadBehind", {
    ahead: tracking.ahead,
    behind: tracking.behind,
    upstream: tracking.upstream,
  });
  return (
    <span
      className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[0.8rem] tabular-nums"
      title={label}
      aria-label={label}
    >
      {tracking.ahead > 0 && (
        <span className="inline-flex items-center">
          <ArrowUp size={10} strokeWidth={2.5} />
          {tracking.ahead}
        </span>
      )}
      {tracking.behind > 0 && (
        <span className="inline-flex items-center">
          <ArrowDown size={10} strokeWidth={2.5} />
          {tracking.behind}
        </span>
      )}
    </span>
  );
}
