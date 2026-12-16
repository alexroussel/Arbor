import { perOs } from "../../lib/keys";
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { getBackend, unwrap, type EntrySummary } from "../../ipc";
import { registerCommand } from "../../lib/commands";
import { toast } from "../../components/Toaster";
import { confirmDialog } from "../../components/Prompt";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { statusKey } from "./useRepoData";

export const journalKey = (path: string) => ["journal", path] as const;

/** Undo / redo state of a repository, plus `Ctrl/Cmd+Z` and `Ctrl/Cmd+Shift+Z` while `active`. */
export function useUndo(path: string, active: boolean) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const journal = useQuery({
    queryKey: journalKey(path),
    queryFn: async () => (await getBackend()).commands.journalState(path),
  });

  const describe = (s: EntrySummary) => t(`undo.kinds.${s.kind}`, { detail: s.detail });

  const run = async (which: "undo" | "redo") => {
    try {
      const { commands } = await getBackend();
      if (which === "undo") {
        // Asked fresh: a push may have happened since the journal was last read.
        const { undoPublished } = await commands.journalState(path);
        if (
          undoPublished !== null &&
          !(await confirmDialog({
            title: t("undo.publishedTitle"),
            body: t("undo.publishedBody", { branch: undoPublished }),
            confirm: t("undo.publishedConfirm"),
            danger: true,
          }))
        )
          return;
      }
      const done = unwrap(await (which === "undo" ? commands.undo(path) : commands.redo(path)));
      toast.success(
        t(which === "undo" ? "undo.undone" : "undo.redone", { action: describe(done) }),
      );
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    } finally {
      await Promise.all([
        qc.invalidateQueries({ queryKey: journalKey(path) }),
        qc.invalidateQueries({ queryKey: statusKey(path) }),
        qc.invalidateQueries({ queryKey: ["graph", path] }),
        qc.invalidateQueries({ queryKey: ["diff", path] }),
      ]);
    }
  };

  const undoEntry = journal.data?.undo ?? null;
  const redoEntry = journal.data?.redo ?? null;

  useEffect(() => {
    if (!active) return;
    // Text fields and the Monaco editor keep their own undo (`allowInInput` is false).
    const insideEditor = () => document.activeElement?.closest(".monaco-editor") != null;
    const offs = [
      registerCommand({
        id: "repo.undo",
        titleKey: "toolbar.undo",
        keys: ["$mod+KeyZ"],
        enabled: () => undoEntry !== null && !insideEditor(),
        run: () => void run("undo"),
      }),
      registerCommand({
        id: "repo.redo",
        titleKey: "toolbar.redo",
        keys: perOs(["$mod+Shift+KeyZ"], ["$mod+KeyY", "$mod+Shift+KeyZ"]),
        enabled: () => redoEntry !== null && !insideEditor(),
        run: () => void run("redo"),
      }),
    ];
    return () => offs.forEach((off) => off());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `run` only depends on `path`
  }, [active, undoEntry, redoEntry, path]);

  return {
    undoLabel: undoEntry
      ? t("undo.undoAction", { action: describe(undoEntry) })
      : t("undo.nothingToUndo"),
    redoLabel: redoEntry
      ? t("undo.redoAction", { action: describe(redoEntry) })
      : t("undo.nothingToRedo"),
    canUndo: undoEntry !== null,
    canRedo: redoEntry !== null,
    undo: () => void run("undo"),
    redo: () => void run("redo"),
  };
}
