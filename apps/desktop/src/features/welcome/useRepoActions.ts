import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { getBackend, IpcFailure, unwrap, type RepoInfo } from "../../ipc";
import { useUi } from "../../app/store";
import { toast } from "../../components/Toaster";
import { fixFor, problemMessage } from "../errors/problems";

export { fixFor };

export const RECENT_KEY = ["recent-repos"] as const;

/** Maps an IPC failure to a translated, human message. */
export function useErrorMessage() {
  const { t, i18n } = useTranslation();
  return (e: unknown) => {
    if (e instanceof IpcFailure) {
      if (e.problem) return problemMessage(t, e.problem);
      const key = `errors.${e.code}`;
      if (!i18n.exists(key)) return `${t("errors.unknown")} ${e.message}`;
      // Show git's own explanation (last meaningful stderr line) for raw git failures.
      if (e.code === "git_failed" || e.code === "invalid_input") {
        const detail = e.message
          .replace(/^git exited with status [^:]*: /, "")
          .replace(/^invalid input: /, "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith("warning:") && !l.startsWith("hint:"))
          .pop();
        if (detail) return `${t(key)} ${detail}`;
      }
      return t(key);
    }
    return t("errors.unknown");
  };
}

export function useOpenRepository() {
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  return useMutation({
    mutationFn: async (path: string) =>
      unwrap(await (await getBackend()).commands.openRepository(path)),
    onSuccess: (repo: RepoInfo) => {
      useUi.getState().openRepoInTab(repo);
      void qc.invalidateQueries({ queryKey: RECENT_KEY });
    },
    onError: (e) => toast.error(errorMessage(e), fixFor(e)),
  });
}

export function usePickAndOpen() {
  const { t } = useTranslation();
  const open = useOpenRepository();
  return async () => {
    const folder = await (await getBackend()).commands.pickFolder(t("welcome.open"));
    if (folder) open.mutate(folder);
  };
}

/** Joins a parent folder and a child name using the separator already used by the parent. */
export function joinPath(parent: string, child: string): string {
  const sep = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return parent.replace(/[\\/]+$/, "") + sep + child;
}

/** Derives a folder name from a clone URL: `https://x/y/my-repo.git` → `my-repo`. */
export function repoNameFromUrl(url: string): string {
  const cleaned = url
    .trim()
    .replace(/[\\/]+$/, "")
    .replace(/\.git$/i, "");
  const last = cleaned.split(/[/:\\]/).pop() ?? "";
  return last.replace(/[^\w.-]/g, "-");
}
