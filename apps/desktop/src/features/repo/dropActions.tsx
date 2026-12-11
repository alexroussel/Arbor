import type { TFunction } from "i18next";
import {
  Archive,
  ArrowUp,
  CopyPlus,
  FastForward,
  GitMerge,
  GitPullRequestArrow,
  GitPullRequestCreateArrow,
  ListRestart,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import type { GraphRow, PullRequest } from "../../ipc";
import { openExternal } from "../../lib/openUrl";
import type { DragSource, DropAction, DropTarget } from "../graph/GraphView";
import type { RefGroup } from "../graph/RefPills";
import type { RepoOps } from "./useRepoOps";

/** The name to give git for a label: the local branch, else its first remote branch. */
function refName(g: RefGroup): string {
  if (g.local) return g.label;
  return g.refs.find((r) => r.kind === "remote")?.short ?? g.label;
}

const stashIndex = (short: string) => Number(/\{(\d+)\}/.exec(short)?.[1] ?? 0);

/**
 * What a drop in the graph offers. Merge, rebase and cherry-pick act on the checked-out
 * branch, so a drop between two other branches offers to check the target out first.
 */
export function dropActions(
  source: DragSource,
  target: DropTarget,
  ctx: {
    ops: RepoOps;
    current: string | null;
    getRow: (i: number) => GraphRow | undefined;
    t: TFunction;
    /** Opens the interactive rebase editor for the current branch onto `onto`. */
    interactiveRebase?: (onto: string, label: string) => void;
    /** Opens the "create pull request" dialog (when a connected account reaches the repo). */
    createPull?: (head: string, base: string) => void;
    /** The open pull request of a local branch, offered instead of a new one. */
    pullOf?: (branch: string) => PullRequest | null;
    /** Shows a pull request in place of the graph. */
    openPull?: (p: PullRequest) => void;
  },
): DropAction[] {
  const { ops, current, getRow, t } = ctx;
  const icon = (I: typeof GitMerge) => <I size={13} />;
  const interactive = (onto: string): DropAction[] =>
    current && ctx.interactiveRebase
      ? [
          {
            label: t("drag.interactiveRebase", { branch: current, onto }),
            icon: icon(ListRestart),
            run: () => ctx.interactiveRebase?.(onto, onto),
          },
        ]
      : [];

  if (source.kind === "stash") {
    if (target.kind !== "wip") return [];
    const index = stashIndex(source.ref.short);
    return [
      {
        label: t("drag.applyStash", { name: source.ref.short }),
        icon: icon(Archive),
        run: () => void ops.applyStash(index, false),
      },
      {
        label: t("drag.popStash", { name: source.ref.short }),
        icon: icon(Archive),
        run: () => void ops.applyStash(index, true),
      },
    ];
  }

  if (target.kind !== "branch") return [];
  const T = target.group;
  const tName = refName(T);
  const tSha = getRow(target.row)?.sha;
  const tCurrent = T.local && T.label === current;

  if (source.kind === "commits") {
    const shas = source.rows
      .map((r) => getRow(r))
      .filter((r): r is GraphRow => r !== undefined && r.kind === "commit")
      .map((r) => r.sha);
    if (shas.length === 0 || !T.local) return [];
    if (tCurrent)
      return [
        {
          label: t("drag.cherryPick", { count: shas.length, branch: T.label }),
          icon: icon(CopyPlus),
          run: () => void ops.cherryPick(shas),
        },
      ];
    return [
      {
        label: t("drag.checkoutCherryPick", { count: shas.length, branch: T.label }),
        icon: icon(CopyPlus),
        run: () =>
          void (async () => {
            if (await ops.checkout(T.label, "local")) await ops.cherryPick(shas);
          })(),
      },
    ];
  }

  const S = source.group;
  if (S.key === T.key && source.row === target.row) return [];
  const sName = refName(S);
  const sSha = getRow(source.row)?.sha;
  const sCurrent = S.local && S.label === current;
  const actions: DropAction[] = [];

  if (current && tCurrent) {
    actions.push(
      {
        label: t("drag.merge", { source: sName, target: current }),
        icon: icon(GitMerge),
        run: () => void ops.merge(sName, current),
      },
      {
        label: t("drag.fastForward", { target: current, source: sName }),
        icon: icon(FastForward),
        run: () => void ops.mergeWith(sName, current, "fastForwardOnly"),
      },
      {
        label: t("drag.rebase", { branch: current, onto: sName }),
        icon: icon(GitPullRequestArrow),
        run: () => void ops.rebase(current, sName),
      },
      ...interactive(sName),
    );
    if (sSha)
      actions.push({
        label: t("drag.reset", { branch: current, to: sName }),
        icon: icon(RotateCcw),
        run: () => void ops.resetTo(sSha),
      });
  } else if (current && sCurrent) {
    actions.push(
      {
        label: t("drag.rebase", { branch: current, onto: tName }),
        icon: icon(GitPullRequestArrow),
        run: () => void ops.rebase(current, tName),
      },
      ...interactive(tName),
      {
        label: t("drag.merge", { source: tName, target: current }),
        icon: icon(GitMerge),
        run: () => void ops.merge(tName, current),
      },
    );
    if (tSha)
      actions.push({
        label: t("drag.reset", { branch: current, to: tName }),
        icon: icon(RotateCcw),
        run: () => void ops.resetTo(tSha),
      });
  } else if (T.local) {
    actions.push({
      label: t("drag.checkoutMerge", { source: sName, target: T.label }),
      icon: icon(GitMerge),
      run: () =>
        void (async () => {
          if (await ops.checkout(T.label, "local")) await ops.merge(sName, T.label);
        })(),
    });
  }

  // A local branch dropped on another branch: open a pull request into it.
  if (S.local && ctx.createPull && S.label !== T.label) {
    const create = ctx.createPull;
    const existing = ctx.pullOf?.(S.label);
    actions.unshift(
      existing
        ? {
            label: t("pulls.openNumber", { number: existing.number }),
            icon: icon(GitPullRequestCreateArrow),
            run: () => (ctx.openPull ? ctx.openPull(existing) : void openExternal(existing.url)),
          }
        : {
            label: t("drag.createPull", { source: S.label, target: T.label }),
            icon: icon(GitPullRequestCreateArrow),
            run: () => create(S.label, T.label),
          },
    );
  }

  // A local branch dropped on a remote branch: push it there.
  if (S.local) {
    for (const remote of T.remotes) {
      const dest = `${remote}/${T.label}`;
      actions.push(
        {
          label: t("drag.push", { branch: S.label, dest }),
          icon: icon(ArrowUp),
          run: () => void ops.pushTo(S.label, remote, T.label, false),
        },
        {
          label: t("drag.forcePush", { branch: S.label, dest }),
          icon: icon(TriangleAlert),
          danger: true,
          run: () => void ops.pushTo(S.label, remote, T.label, true),
        },
      );
    }
  }
  return actions;
}
