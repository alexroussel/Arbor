import { create } from "zustand";
import { useUi } from "../../app/store";
import type { MergeMode, PullMode, ResetMode } from "../../ipc";

/** The Git operations learning mode explains. */
export const CONCEPTS = [
  "commit",
  "amend",
  "branch",
  "checkout",
  "merge",
  "fastForward",
  "squash",
  "rebase",
  "cherryPick",
  "revert",
  "reset",
  "stash",
  "stashPop",
  "fetch",
  "pull",
  "push",
  "forcePush",
  "tag",
] as const;
export type Concept = (typeof CONCEPTS)[number];

/** What learning mode shows: the concept, and the git command doing the same thing. */
export type Lesson = { concept: Concept; command: string };

export const useLesson = create<{
  lesson: Lesson | null;
  show: (lesson: Lesson | null) => void;
}>((set) => ({ lesson: null, show: (lesson) => set({ lesson }) }));

/** Shows `lesson` after an operation, when learning mode is on. */
export function learn(concept: Concept, command: string) {
  if (useUi.getState().learningMode) useLesson.getState().show({ concept, command });
}

/** Shows the lesson of `concept` with its general command (asked for from the palette). */
export function explain(concept: Concept) {
  useLesson.getState().show({ concept, command: GENERAL[concept] });
}

const GENERAL: Record<Concept, string> = {
  commit: 'git commit -m "<message>"',
  amend: "git commit --amend",
  branch: "git switch -c <branch>",
  checkout: "git switch <branch>",
  merge: "git merge <branch>",
  fastForward: "git merge --ff-only <branch>",
  squash: "git merge --squash <branch>",
  rebase: "git rebase <branch>",
  cherryPick: "git cherry-pick <commit>",
  revert: "git revert <commit>",
  reset: "git reset --mixed <commit>",
  stash: "git stash push --include-untracked",
  stashPop: "git stash pop",
  fetch: "git fetch --prune",
  pull: "git pull",
  push: "git push",
  forcePush: "git push --force-with-lease",
  tag: "git tag <name> <commit>",
};

/** `value` as one POSIX shell word: quoted when it holds anything a shell would read. */
export function shellWord(value: string): string {
  if (/^[\w@%+=:,./^~-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const git = (...words: (string | false | null | undefined)[]) =>
  ["git", ...words.filter((w): w is string => typeof w === "string")].join(" ");
const w = shellWord;
const short = (sha: string) => (/^[0-9a-f]{40,64}$/.test(sha) ? sha.slice(0, 7) : sha);

/** The git commands equivalent to what Arbor runs, as a user would type them. */
export const command = {
  commit: (summary: string, amend: boolean) => git("commit", amend && "--amend", "-m", w(summary)),
  branch: (name: string, start: string | null, checkout: boolean) =>
    checkout
      ? git("switch", "-c", w(name), start && w(short(start)))
      : git("branch", w(name), start && w(short(start))),
  checkout: (target: string, kind: "local" | "remote" | "detached") =>
    kind === "remote"
      ? git("switch", "--track", w(target))
      : kind === "detached"
        ? git("switch", "--detach", w(short(target)))
        : git("switch", w(target)),
  merge: (target: string, mode: MergeMode) =>
    git(
      "merge",
      mode === "noFastForward" && "--no-ff",
      mode === "fastForwardOnly" && "--ff-only",
      mode === "squash" && "--squash",
      w(target),
    ),
  rebase: (onto: string, interactive: boolean) =>
    git("rebase", interactive && "-i", w(short(onto))),
  cherryPick: (shas: string[]) => git("cherry-pick", ...shas.map(short)),
  revert: (sha: string, parent: number | null) =>
    git("revert", parent !== null && `-m ${parent}`, short(sha)),
  reset: (sha: string, mode: ResetMode) => git("reset", `--${mode}`, short(sha)),
  stash: (message: string) =>
    git("stash", "push", "--include-untracked", message.trim() !== "" && `-m ${w(message)}`),
  stashApply: (index: number, pop: boolean) =>
    git("stash", pop ? "pop" : "apply", `stash@{${index}}`),
  fetch: (remote: string | null) => git("fetch", "--tags", "--prune", remote ? w(remote) : "--all"),
  pull: (mode: PullMode) =>
    mode === "fetchAll"
      ? git("fetch", "--all")
      : mode === "rebase"
        ? git("pull", "--rebase", "--autostash")
        : mode === "fastForwardOnly"
          ? git("pull", "--ff-only")
          : git("pull", "--ff", "--no-rebase"),
  push: (o: {
    branch: string | null;
    remote?: string;
    to?: string;
    setUpstream?: boolean;
    force?: boolean;
  }) => {
    const remote = o.remote ?? "origin";
    const ref = o.branch && o.to && o.to !== o.branch ? `${o.branch}:${o.to}` : o.branch;
    const explicit = o.setUpstream || o.remote !== undefined;
    return git(
      "push",
      o.force && "--force-with-lease",
      o.setUpstream && "-u",
      explicit && w(remote),
      explicit && ref && w(ref),
    );
  },
  tag: (name: string, target: string, message: string | null) =>
    message
      ? git("tag", "-a", w(name), "-m", w(message), short(target))
      : git("tag", w(name), short(target)),
};

/** The lesson of a merge mode. */
export const mergeConcept = (mode: MergeMode): Concept =>
  mode === "squash" ? "squash" : mode === "fastForwardOnly" ? "fastForward" : "merge";
