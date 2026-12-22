import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import {
  Archive,
  Copy,
  FileMinus,
  GitBranch,
  History,
  Layers,
  RotateCcw,
  Trash2,
  Undo2,
} from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog } from "../../components/Dialog";
import { confirmDialog, promptDialog } from "../../components/Prompt";
import { toast } from "../../components/Toaster";
import { getBackend, unwrap, type RestoreKind, type RestorePoint } from "../../ipc";
import { copyText } from "../../lib/clipboard";
import { isValidRefName } from "../../lib/refName";
import { relativeTime, useNow } from "../../lib/time";
import { useErrorMessage } from "../welcome/useRepoActions";
import { daysLeft, restorePointsKey, stashName, suggestBranchName } from "./recovery";

/** Which repository's restore points are shown (Repository > Restore points). */
export const useRecovery = create<{ openFor: string | null; show: (path: string | null) => void }>(
  (set) => ({ openFor: null, show: (openFor) => set({ openFor }) }),
);

const ICONS: Record<RestoreKind, typeof Archive> = {
  discard: Undo2,
  lines: FileMinus,
  reset: RotateCcw,
  stash: Archive,
  branch: GitBranch,
  operation: History,
  compose: Layers,
};

const CHANGES: RestoreKind[] = ["discard", "reset", "stash"];

interface Props {
  path: string;
  localBranches: string[];
  /** Refreshes the repository views after a restore. */
  refresh: () => Promise<void>;
}

/** Restore points saved before destructive operations, and ways to bring each back (ADR-052). */
export function RecoveryDialog({ path, localBranches, refresh }: Props) {
  const { t, i18n } = useTranslation();
  const open = useRecovery((s) => s.openFor === path);
  const show = useRecovery((s) => s.show);
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const now = useNow();

  const points = useQuery({
    queryKey: restorePointsKey(path),
    enabled: open,
    queryFn: async () => unwrap(await (await getBackend()).commands.listRestorePoints(path)),
  });

  const run = async (fn: () => Promise<unknown>, success: string) => {
    try {
      await fn();
      toast.success(success);
    } catch (e) {
      toast.error(errorMessage(e));
    }
    await Promise.all([refresh(), qc.invalidateQueries({ queryKey: restorePointsKey(path) })]);
  };
  const commands = async () => (await getBackend()).commands;

  const toStash = (p: RestorePoint) =>
    run(
      async () => unwrap(await (await commands()).restorePointToStash(path, p.name)),
      t("recovery.stashed"),
    );

  const toBranch = async (p: RestorePoint) => {
    const r = await promptDialog({
      title: t("recovery.branchTitle"),
      label: t("refs.branchName"),
      initial: suggestBranchName(p, localBranches),
      confirm: t("recovery.branchConfirm"),
      validate: (v) =>
        !isValidRefName(v)
          ? t("refs.invalidName")
          : localBranches.includes(v)
            ? t("recovery.branchTaken")
            : null,
    });
    if (!r) return;
    await run(
      async () => unwrap(await (await commands()).restorePointBranch(path, p.name, r.value)),
      t("recovery.branchCreated", { name: r.value }),
    );
  };

  const copy = async (p: RestorePoint) => {
    try {
      const text = unwrap(await (await commands()).restorePointContent(path, p.name));
      if (await copyText(text)) toast.success(t("recovery.copied"));
      else toast.error(t("recovery.copyFailed"));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const remove = async (p: RestorePoint) => {
    const ok = await confirmDialog({
      title: t("recovery.deleteTitle"),
      body: t("recovery.deleteBody"),
      confirm: t("recovery.delete"),
      danger: true,
    });
    if (!ok) return;
    await run(
      async () => unwrap(await (await commands()).deleteRestorePoint(path, p.name)),
      t("recovery.deleted"),
    );
  };

  const title = (p: RestorePoint) =>
    p.kind === "branch"
      ? t("recovery.kind.branch", { name: p.label })
      : p.kind === "operation"
        ? t("recovery.kind.operation", { op: p.label })
        : stashName(p)
          ? t("recovery.kind.stashNamed", { name: stashName(p) })
          : t(`recovery.kind.${p.kind}`);

  const detail = (p: RestorePoint) => {
    if (p.files.length > 0) {
      const shown = p.files.slice(0, 3).join(", ");
      const more = p.files.length - 3;
      return more > 0 ? t("recovery.moreFiles", { files: shown, count: more }) : shown;
    }
    if (p.kind === "lines") return t("recovery.linesHint");
    return p.summary;
  };

  const list = points.data ?? [];
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => show(o ? path : null)}
      icon={<History size={18} className="text-accent" />}
      title={t("recovery.title")}
    >
      <p className="mb-3 text-fg-1">{t("recovery.intro")}</p>
      {points.isPending ? (
        <div className="space-y-2" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-14 animate-pulse rounded-md bg-bg-3" />
          ))}
        </div>
      ) : points.isError ? (
        <p className="text-danger">{errorMessage(points.error)}</p>
      ) : list.length === 0 ? (
        <p className="rounded-md bg-bg-1 p-4 text-center text-fg-2">{t("recovery.empty")}</p>
      ) : (
        <ul className="space-y-1.5" aria-label={t("recovery.title")}>
          {list.map((p) => {
            const Icon = ICONS[p.kind];
            return (
              <li key={p.name} className="flex items-center gap-3 rounded-md bg-bg-1 px-3 py-2">
                <Icon size={16} className="shrink-0 text-fg-2" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate font-medium" title={title(p)}>
                      {title(p)}
                    </span>
                    {p.createdAt > 0 && (
                      <span className="shrink-0 text-[0.846rem] text-fg-2">
                        {relativeTime(t, p.createdAt * 1000, now, i18n.language)}
                      </span>
                    )}
                  </div>
                  <div className="truncate text-[0.923rem] text-fg-2" title={p.files.join("\n")}>
                    {detail(p)}
                  </div>
                  {p.expiresAt > 0 && (
                    <div className="text-[0.846rem] text-fg-3">
                      {t("recovery.expires", { count: daysLeft(p, now) })}
                    </div>
                  )}
                </div>
                {CHANGES.includes(p.kind) ? (
                  <Button size="sm" onClick={() => void toStash(p)}>
                    <Archive size={14} aria-hidden />
                    {t("recovery.toStash")}
                  </Button>
                ) : p.kind === "lines" ? (
                  <Button size="sm" onClick={() => void copy(p)}>
                    <Copy size={14} aria-hidden />
                    {t("recovery.copy")}
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => void toBranch(p)}>
                    <GitBranch size={14} aria-hidden />
                    {t("recovery.toBranch")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("recovery.deleteLabel", { name: title(p) })}
                  title={t("recovery.delete")}
                  onClick={() => void remove(p)}
                >
                  <Trash2 size={14} aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
