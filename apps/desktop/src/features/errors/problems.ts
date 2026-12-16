import type { TFunction } from "i18next";
import i18n from "../../i18n";
import { getBackend, IpcFailure, unwrap, type Problem } from "../../ipc";
import { useUi } from "../../app/store";
import { toast, type ToastAction } from "../../components/Toaster";
import { openExternal } from "../../lib/openUrl";

const LFS_URL = "https://git-lfs.com";

/** At most three names, then "and N more". */
function fileList(t: TFunction, files: string[]): string {
  if (files.length === 0) return "";
  const shown = files.slice(0, 3).join(", ");
  return files.length > 3
    ? t("problems.andMore", { files: shown, count: files.length - 3 })
    : shown;
}

/** A plain-words explanation of a recognized git failure, with what to do about it. */
export function problemMessage(t: TFunction, problem: Problem): string {
  switch (problem.kind) {
    case "localChangesOverwritten":
    case "untrackedOverwritten":
      return t(`problems.${problem.kind}`, {
        files: fileList(t, problem.files),
        count: problem.files.length,
      });
    case "branchExists":
      return t("problems.branchExists", { branch: problem.branch });
    case "networkUnreachable":
      return problem.host
        ? t("problems.networkUnreachableHost", { host: problem.host })
        : t("problems.networkUnreachable");
    case "dubiousOwnership":
      return t("problems.dubiousOwnership", { path: problem.path });
    case "pathspecNoMatch":
      return t("problems.pathspecNoMatch", { pathspec: problem.pathspec });
    default:
      return t(`problems.${problem.kind}`);
  }
}

/** The repository of the active tab: where the failed operation ran. */
function activeRepo(): string | null {
  const { tabs, activeTabId } = useUi.getState();
  const tab = tabs.find((x) => x.id === activeTabId);
  return tab?.kind === "repo" ? tab.repo.path : null;
}

/** Runs a fix and reports how it went. */
async function attempt(run: () => Promise<unknown>, done: string) {
  try {
    await run();
    toast.success(done);
  } catch (e) {
    const failure = e instanceof IpcFailure ? e.message : String(e);
    toast.error(`${i18n.t("problems.fixFailed")} ${failure}`);
  }
}

/** The one-click fix for a recognized problem, when there is a safe one. */
export function problemFix(problem: Problem, repo: string | null): ToastAction | undefined {
  const t = i18n.t.bind(i18n);
  switch (problem.kind) {
    case "localChangesOverwritten":
    case "untrackedOverwritten": {
      if (!repo) return undefined;
      return {
        label: t("problems.fix.stash"),
        run: () =>
          void attempt(
            async () =>
              unwrap(
                await (
                  await getBackend()
                ).commands.stashPush(repo, t("problems.stashMessage"), true),
              ),
            t("problems.fixed.stash"),
          ),
      };
    }
    case "indexLocked": {
      if (!repo) return undefined;
      return {
        label: t("problems.fix.removeLock"),
        run: () =>
          void attempt(
            async () => unwrap(await (await getBackend()).commands.removeIndexLock(repo)),
            t("problems.fixed.removeLock"),
          ),
      };
    }
    case "identityUnknown":
      return {
        label: t("problems.fix.identity"),
        run: () => useUi.getState().setOnboarded(false),
      };
    case "dubiousOwnership":
      return {
        label: t("problems.fix.trust"),
        run: () =>
          void attempt(
            async () => unwrap(await (await getBackend()).commands.trustDirectory(problem.path)),
            t("problems.fixed.trust"),
          ),
      };
    case "lfsMissing":
      return {
        label: t("problems.fix.getLfs"),
        run: () => void openExternal(LFS_URL),
      };
    default:
      return undefined;
  }
}

/** The fix button for an error, when it is a recognized problem that has one. */
export function fixFor(e: unknown): ToastAction | undefined {
  if (!(e instanceof IpcFailure) || !e.problem) return undefined;
  return problemFix(e.problem, activeRepo());
}
