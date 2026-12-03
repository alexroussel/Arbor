import { useTranslation } from "react-i18next";
import { AlertTriangle, FileWarning, Pause } from "lucide-react";
import type { TFunction } from "i18next";
import type { PausedState } from "../../ipc";
import type { DiffFile } from "../diff/DiffView";
import { usePausedOperation } from "./useRepoData";
import type { RepoOps } from "./useRepoOps";

/**
 * Shown above the graph while git has a merge, rebase, cherry-pick or revert paused: what is
 * paused, the files left to resolve, and Continue / Skip / Abort.
 */
export function PausedBanner({
  path,
  ops,
  onOpenFile,
}: {
  path: string;
  ops: RepoOps;
  onOpenFile: (file: DiffFile) => void;
}) {
  const { t } = useTranslation();
  const paused = usePausedOperation(path).data;
  if (!paused) return null;
  const conflicts = paused.conflicts;
  return (
    <div
      role="region"
      aria-label={t("paused.region")}
      className="flex shrink-0 flex-col gap-1.5 border-b border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--warning)_10%,var(--bg-1))] px-3 py-2"
    >
      <div className="flex items-center gap-2">
        {conflicts.length > 0 ? (
          <AlertTriangle size={15} className="shrink-0 text-warning" />
        ) : (
          <Pause size={15} className="shrink-0 text-warning" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-fg-0">
          {describe(paused, t)}
          <span className="ml-2 font-normal text-fg-2">
            {conflicts.length > 0
              ? t("paused.conflicts", { count: conflicts.length })
              : t("paused.resolved")}
          </span>
        </span>
        <button
          className="h-7 rounded-ui bg-accent px-3 text-accent-fg hover:brightness-110 disabled:opacity-40"
          disabled={conflicts.length > 0}
          title={conflicts.length > 0 ? t("paused.continueBlocked") : undefined}
          onClick={() => void ops.resume("continue")}
        >
          {t("paused.continue")}
        </button>
        {paused.canSkip && (
          <button
            className="h-7 rounded-ui bg-bg-3 px-3 text-fg-0 hover:bg-bg-4"
            onClick={() => void ops.resume("skip")}
          >
            {t("paused.skip")}
          </button>
        )}
        <button
          className="h-7 rounded-ui px-3 text-danger hover:bg-[color-mix(in_srgb,var(--danger)_12%,transparent)]"
          onClick={() => void ops.resume("abort")}
        >
          {t("paused.abort")}
        </button>
      </div>
      {conflicts.length > 0 && (
        <ul className="flex flex-wrap gap-1.5 pl-6">
          {conflicts.map((c) => (
            <li key={c}>
              <button
                className="flex h-6 max-w-72 items-center gap-1 rounded-[4px] bg-bg-2 px-2 font-mono text-[0.846rem] text-fg-1 hover:bg-bg-3 hover:text-fg-0"
                title={t("paused.openFile", { file: c })}
                onClick={() =>
                  onOpenFile({
                    path: c,
                    oldPath: null,
                    status: "conflicted",
                    target: { kind: "unstaged" },
                  })
                }
              >
                <FileWarning size={12} className="shrink-0 text-warning" />
                <span className="truncate">{c}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function describe(p: PausedState, t: TFunction) {
  const op = p.op;
  switch (op.kind) {
    case "merge":
      return op.target ? t("paused.merge", { target: op.target }) : t("paused.mergeUnknown");
    case "rebase":
      return t("paused.rebase", {
        branch: op.branch ?? "HEAD",
        step: op.step,
        total: op.total,
      });
    case "cherryPick":
      return t("paused.cherryPick", { sha: op.sha.slice(0, 7) });
    case "revert":
      return t("paused.revert", { sha: op.sha.slice(0, 7) });
  }
}
