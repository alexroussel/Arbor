import type { TFunction } from "i18next";
import type { PausedState } from "../../ipc";
import type { SideLabels } from "./MergeTool";

/**
 * Names for the two sides of a conflict. During a rebase "ours" is the branch being rebased
 * onto and "theirs" the commit being replayed, the reverse of a merge.
 */
export function sideLabels(
  paused: PausedState | null,
  branch: string | null,
  t: TFunction,
): SideLabels {
  const current = branch ?? "HEAD";
  const op = paused?.op;
  switch (op?.kind) {
    case "merge":
      return { ours: current, theirs: op.target ?? t("mergeTool.incoming") };
    case "rebase":
      return {
        ours: t("mergeTool.rebaseOnto"),
        theirs: op.stoppedAt
          ? t("mergeTool.commit", { sha: op.stoppedAt.slice(0, 7) })
          : (op.branch ?? t("mergeTool.incoming")),
      };
    case "cherryPick":
      return { ours: current, theirs: t("mergeTool.commit", { sha: op.sha.slice(0, 7) }) };
    case "revert":
      return { ours: current, theirs: t("mergeTool.revertOf", { sha: op.sha.slice(0, 7) }) };
    default:
      return { ours: current, theirs: t("mergeTool.incoming") };
  }
}
