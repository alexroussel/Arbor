import { copyText } from "../../lib/clipboard";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  getBackend,
  IpcFailure,
  unwrap,
  type CheckoutKind,
  type FlowKind,
  type MergeMode,
  type OpOutcome,
  type PausedAction,
  type PullMode,
  type RebaseStep,
  type Side,
  type ResetMode,
} from "../../ipc";
import { useUi } from "../../app/store";
import { toast } from "../../components/Toaster";
import { choiceDialog, confirmDialog, promptDialog } from "../../components/Prompt";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { remotesKey, statusKey, submodulesKey, worktreesKey } from "./useRepoData";
import { useAuthHelp } from "./AuthHelp";
import { isValidRefName } from "../../lib/refName";
import {
  pullDetailKey,
  pullOfBranch,
  useCreatePull,
  usePullState,
  pullsKey,
} from "../pulls/usePulls";
import { stackChildren } from "../pulls/stack";
import type { Issue, PullRequest } from "../../ipc";
import { branchNameForIssue, issueLinksKey, issueRef } from "../issues/useIssues";
import { FLOW_KINDS, flowKey } from "../flow/flow";
import { lfsKey } from "../lfs/lfs";
import { command, learn, mergeConcept } from "../learning/lessons";

let opCounter = 0;
const newOpId = (kind: string) => `${kind}-${Date.now().toString(36)}-${opCounter++}`;

/** Branch, stash, tag and network actions for one repository, with toasts and refreshes. */
export function useRepoOps(path: string) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const showAuthHelp = useAuthHelp((s) => s.show);

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: statusKey(path) }),
      qc.invalidateQueries({ queryKey: ["graph", path] }),
      qc.invalidateQueries({ queryKey: ["diff", path] }),
      qc.invalidateQueries({ queryKey: ["journal", path] }),
      qc.invalidateQueries({ queryKey: ["last-fetch", path] }),
      qc.invalidateQueries({ queryKey: remotesKey(path) }),
      qc.invalidateQueries({ queryKey: worktreesKey(path) }),
      qc.invalidateQueries({ queryKey: submodulesKey(path) }),
      qc.invalidateQueries({ queryKey: lfsKey(path) }),
      qc.invalidateQueries({ queryKey: flowKey(path) }),
    ]);
  };

  const fail = (e: unknown) => {
    if (e instanceof IpcFailure && e.code === "cancelled") return;
    if (e instanceof IpcFailure && e.code === "auth_failed") {
      showAuthHelp(e.message);
      return;
    }
    toast.error(errorMessage(e), fixFor(e));
  };

  /** Runs `fn`, refreshes, toasts `success`. Returns the result or `undefined` on failure. */
  async function act<T>(fn: () => Promise<T>, success?: string | ((v: T) => string)) {
    try {
      const v = await fn();
      await refresh();
      const message = typeof success === "function" ? success(v) : success;
      if (message) toast.success(message);
      return v;
    } catch (e) {
      await refresh();
      fail(e);
      return undefined;
    }
  }

  const commands = async () => (await getBackend()).commands;

  /** The toast for a merge-like outcome (none for a pause). */
  const outcomeMessage = (o: OpOutcome, done: string) => {
    switch (o.status) {
      case "upToDate":
        return t("merge.nothing");
      case "staged":
        return t("merge.staged");
      case "paused":
        // The banner above the graph shows the pause and what is left to resolve.
        return "";
      case "aborted":
        return t("paused.aborted");
      default:
        return done;
    }
  };

  /** A merge-like outcome did something worth explaining (it may have paused on conflicts). */
  const happened = (o: OpOutcome | undefined) =>
    o !== undefined && o.status !== "upToDate" && o.status !== "aborted";

  const validateRef = (v: string) => (isValidRefName(v) ? null : t("refs.invalidName"));

  /** After pushing a branch with no open pull request: offer to open one. */
  const pullFollowUp = (branch: string | null) => {
    const state = usePullState.getState().byPath[path];
    if (!branch || !state?.hosted || pullOfBranch(state.pulls, branch)) return undefined;
    if (["main", "master", "develop", "trunk"].includes(branch)) return undefined;
    return {
      label: t("pulls.create"),
      run: () => useCreatePull.getState().show(branch),
    };
  };

  const ops = {
    /**
     * Checks a pull request out: its branch for one of this repository, else its head
     * fetched into `pr/<number>`.
     */
    async checkoutPull(pull: PullRequest, remote: string, localBranches: string[]) {
      if (!pull.headFork) {
        return localBranches.includes(pull.headBranch)
          ? ops.checkout(pull.headBranch, "local")
          : ops.checkout(`${remote}/${pull.headBranch}`, "remote");
      }
      const branch = `pr/${pull.number}`;
      const fetched = await act(async () =>
        unwrap(
          await (
            await commands()
          ).fetchPullRequest(newOpId("fetch"), path, remote, pull.number, branch),
        ),
      );
      if (fetched === undefined) return false;
      void qc.invalidateQueries({ queryKey: pullsKey(path) });
      return ops.checkout(branch, "local");
    },

    /**
     * After a merge: deletes the pull request's local branch (with a restore point) and its
     * branch on the remote, leaving it first for the base branch when it is checked out.
     * Only branches still at the merged head (or behind it) go: a branch name reused for
     * new work since is kept, locally and on the remote (`--force-with-lease`).
     */
    async cleanupPull(
      pull: PullRequest,
      remote: string,
      refs: { local: string[]; remote: string[]; current: string | null },
    ) {
      const c = await commands();
      const local = pull.headFork ? `pr/${pull.number}` : pull.headBranch;
      let hasLocal = false;
      if (refs.local.includes(local)) {
        const r = await c.mergedPullBranches(path, [[local, pull.headSha]]);
        hasLocal = r.status === "ok" && r.data.includes(local);
      }
      const upstream = `${remote}/${pull.headBranch}`;
      const hasRemote =
        !pull.headFork &&
        !["main", "master", "develop", "trunk"].includes(pull.headBranch) &&
        refs.remote.includes(upstream);
      if (!hasLocal && !hasRemote) {
        toast.success(
          refs.local.includes(local)
            ? t("pulls.keptReused", { name: local })
            : t("pulls.nothingToClean"),
        );
        return false;
      }
      const ok = await confirmDialog({
        title: t("pulls.cleanupTitle", { number: pull.number }),
        body: (
          <>
            <p>{t("pulls.cleanupBody")}</p>
            <ul className="mt-2 rounded-ui bg-bg-2 px-3 py-1.5 font-mono text-[0.885rem]">
              {hasLocal && <li className="truncate">{local}</li>}
              {hasRemote && <li className="truncate">{upstream}</li>}
            </ul>
          </>
        ),
        confirm: t("refs.delete"),
        danger: true,
      });
      if (!ok) return false;
      if (hasLocal && refs.current === local) {
        const moved = refs.local.includes(pull.baseBranch)
          ? await ops.checkout(pull.baseBranch, "local")
          : await ops.checkout(`${remote}/${pull.baseBranch}`, "remote");
        if (!moved) return false;
      }
      const done = await act(
        async () => {
          // Pull requests stacked on this one would lose their base with the branch: they
          // move to the base it merged into first.
          if (hasRemote)
            for (const child of stackChildren(
              usePullState.getState().byPath[path]?.pulls ?? [],
              pull,
            ))
              unwrap(await c.retargetPullRequest(path, child.number, pull.baseBranch));
          // The remote first: if it moved since the merge, it is kept and so is the local one.
          if (hasRemote)
            unwrap(await c.deleteRemoteBranchAt(newOpId("delete"), path, upstream, pull.headSha));
          if (hasLocal) unwrap(await c.deleteBranch(path, local, true));
          return true;
        },
        t("pulls.cleaned", { number: pull.number }),
      );
      return done === true;
    },

    /** Refetches everything shown for the repository (after a command run elsewhere). */
    refresh,
    /**
     * Moves a stacked pull request off the one below it once that one is merged: replays the
     * branch's own commits on the base it merged into (when a squash or rebase merge rewrote
     * them), pushes with `--force-with-lease`, and makes that base the pull request's.
     */
    async restackPull(
      pull: PullRequest,
      below: PullRequest,
      remote: string,
      todo: { restack: boolean; retarget: boolean; hasLocal: boolean; current: string | null },
    ) {
      const c = await commands();
      const branch = pull.headBranch;
      const onto = `${remote}/${below.baseBranch}`;
      const steps = [
        todo.restack && t("pulls.stepRestack", { branch, onto, number: below.number }),
        todo.hasLocal && t("pulls.stepPush", { branch, dest: `${remote}/${branch}` }),
        todo.retarget && t("pulls.stepRetarget", { number: pull.number, base: below.baseBranch }),
      ].filter((x): x is string => !!x);
      const ok = await confirmDialog({
        title: t("pulls.restackTitle", { number: pull.number }),
        body: (
          <>
            <p>{t("pulls.restackBody", { number: below.number, base: below.baseBranch })}</p>
            <ol className="mt-2 list-decimal space-y-0.5 pl-5">
              {steps.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ol>
          </>
        ),
        confirm: t("pulls.restack"),
      });
      if (!ok) return false;
      if (todo.restack) {
        if (todo.current !== branch && !(await ops.checkout(branch, "local"))) return false;
        const out = await act(async () => {
          unwrap(await c.fetchRemote(newOpId("fetch"), path, remote, false));
          return unwrap(await c.restackOnto(path, `refs/remotes/${onto}`, below.headSha));
        });
        // Paused on conflicts: the banner above the graph takes over; run this again after.
        if (!out || out.status !== "done") return false;
      }
      const done = await act(
        async () => {
          if (todo.hasLocal)
            unwrap(
              await c.push(newOpId("push"), path, {
                branch,
                remote,
                setUpstream: false,
                force: true,
                to: branch,
              }),
            );
          if (todo.retarget)
            unwrap(await c.retargetPullRequest(path, pull.number, below.baseBranch));
          return true;
        },
        t("pulls.restacked", { number: pull.number, base: below.baseBranch }),
      );
      await qc.invalidateQueries({ queryKey: pullsKey(path) });
      await qc.invalidateQueries({ queryKey: pullDetailKey(path, pull.number) });
      await qc.invalidateQueries({ queryKey: ["stale-stack", path] });
      return done === true;
    },

    async stageAll() {
      await act(async () => unwrap(await (await commands()).stageAll(path)));
    },

    async fetchAll() {
      const done = await act(
        async () =>
          unwrap(await (await commands()).fetchRemote(newOpId("fetch"), path, null, true)),
        t("sync.fetched"),
      );
      if (done !== undefined) learn("fetch", command.fetch(null));
    },

    async fetchRemote(remote: string) {
      const done = await act(
        async () =>
          unwrap(await (await commands()).fetchRemote(newOpId("fetch"), path, remote, true)),
        t("remotes.fetched", { name: remote }),
      );
      if (done !== undefined) learn("fetch", command.fetch(remote));
    },

    async addRemote() {
      const r = await promptDialog({
        title: t("remotes.addTitle"),
        label: t("remotes.name"),
        placeholder: "upstream",
        confirm: t("remotes.add"),
        validate: validateRef,
        secondary: {
          label: t("remotes.url"),
          placeholder: "https://example.com/owner/repo.git",
          singleLine: true,
          required: true,
        },
      });
      if (!r) return;
      await act(
        async () => unwrap(await (await commands()).addRemote(path, r.value, r.secondary)),
        t("remotes.added", { name: r.value }),
      );
      // Fetching right away fills the new remote's branches in the graph.
      await ops.fetchRemote(r.value);
    },

    async editRemote(remote: { name: string; fetchUrl: string }) {
      const r = await promptDialog({
        title: t("remotes.editTitle", { name: remote.name }),
        label: t("remotes.name"),
        initial: remote.name,
        confirm: t("remotes.save"),
        validate: validateRef,
        secondary: {
          label: t("remotes.url"),
          initial: remote.fetchUrl,
          singleLine: true,
          required: true,
        },
      });
      if (!r) return;
      const c = await commands();
      await act(
        async () => {
          if (r.secondary !== remote.fetchUrl)
            unwrap(await c.setRemoteUrl(path, remote.name, r.secondary));
          if (r.value !== remote.name) unwrap(await c.renameRemote(path, remote.name, r.value));
        },
        t("remotes.saved", { name: r.value }),
      );
    },

    async removeRemote(name: string) {
      const ok = await confirmDialog({
        title: t("remotes.removeTitle", { name }),
        body: t("remotes.removeBody"),
        confirm: t("remotes.remove"),
        danger: true,
      });
      if (!ok) return;
      await act(
        async () => unwrap(await (await commands()).removeRemote(path, name)),
        t("remotes.removed", { name }),
      );
    },

    async pull(mode?: PullMode) {
      const chosen = mode ?? useUi.getState().pullMode;
      if (mode) useUi.getState().setPullMode(mode);
      const done = await act(
        async () => unwrap(await (await commands()).pull(newOpId("pull"), path, chosen)),
        t("sync.pulled"),
      );
      if (done !== undefined) learn(chosen === "fetchAll" ? "fetch" : "pull", command.pull(chosen));
    },

    async push(options: { hasUpstream: boolean; branch: string | null }) {
      const c = await commands();
      let setUpstream = false;
      if (!options.hasUpstream) {
        const ok = await confirmDialog({
          title: t("sync.noUpstreamTitle"),
          body: t("sync.noUpstreamBody", { branch: options.branch ?? "HEAD" }),
          confirm: t("sync.createUpstream"),
        });
        if (!ok) return;
        setUpstream = true;
      }
      try {
        unwrap(
          await c.push(newOpId("push"), path, {
            branch: options.branch,
            remote: null,
            setUpstream,
            force: false,
          }),
        );
        await refresh();
        toast.success(t("sync.pushed"), pullFollowUp(options.branch));
        learn(
          "push",
          command.push({
            branch: options.branch,
            setUpstream,
            remote: setUpstream ? "origin" : undefined,
          }),
        );
      } catch (e) {
        await refresh();
        if (e instanceof IpcFailure && e.code === "push_rejected") {
          await ops.forcePush(options.branch);
          return;
        }
        fail(e);
      }
    },

    /** Force push, always `--force-with-lease`, after a double confirmation. */
    async forcePush(branch: string | null) {
      const name = branch ?? "HEAD";
      const ok = await confirmDialog({
        title: t("sync.rejectedTitle"),
        body: `${t("sync.rejectedBody", { branch: name })} ${t("sync.notUndoable")}`,
        confirm: t("sync.forcePush"),
        danger: true,
        typeToConfirm: name,
      });
      if (!ok) return;
      const done = await act(
        async () =>
          unwrap(
            await (
              await commands()
            ).push(newOpId("push"), path, {
              branch: null,
              remote: null,
              setUpstream: false,
              force: true,
            }),
          ),
        t("sync.forcePushed"),
      );
      if (done !== undefined) learn("forcePush", command.push({ branch: null, force: true }));
    },

    /**
     * Creates a linked worktree in a folder next to the repository (`<repo>-<branch>`).
     * `existing`: check out that local branch; otherwise ask for a new branch at `start`.
     */
    async addWorktree(options: { existing?: string; start?: string | null }) {
      let branch = options.existing;
      if (!branch) {
        const r = await promptDialog({
          title: options.start
            ? t("worktrees.newAtTitle", { sha: options.start.slice(0, 7) })
            : t("worktrees.newTitle"),
          body: t("worktrees.newBody"),
          label: t("refs.branchName"),
          placeholder: "feature/my-change",
          confirm: t("worktrees.create"),
          validate: validateRef,
        });
        if (!r) return;
        branch = r.value;
      }
      const sep = path.includes("\\") ? "\\" : "/";
      const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
      const folder = `${path.slice(0, cut)}${sep}${path.slice(cut + 1)}-${branch.replace(/[\\/]/g, "-")}`;
      const name = branch;
      await act(
        async () =>
          unwrap(
            await (
              await commands()
            ).addWorktree(path, {
              path: folder,
              branch: name,
              create: !options.existing,
              start: options.existing ? null : (options.start ?? null),
            }),
          ),
        (created) => t("worktrees.created", { path: created }),
      );
    },

    async removeWorktree(worktreePath: string, name: string) {
      const ok = await confirmDialog({
        title: t("worktrees.removeTitle", { name }),
        body: t("worktrees.removeBody"),
        confirm: t("worktrees.remove"),
        danger: true,
      });
      if (!ok) return;
      await act(
        async () => unwrap(await (await commands()).removeWorktree(path, worktreePath)),
        t("worktrees.removed", { name }),
      );
    },

    /** Resets the current branch to `sha` after showing what each mode would do. */
    async resetTo(sha: string) {
      let preview;
      try {
        preview = unwrap(await (await commands()).resetPreview(path, sha));
      } catch (e) {
        fail(e);
        return;
      }
      if (!preview.branch) {
        toast.error(t("reset.detached"));
        return;
      }
      const short = sha.slice(0, 7);
      const mode = await choiceDialog({
        title: t("reset.title", { branch: preview.branch, sha: short }),
        body: (
          <>
            {preview.leaving > 0 && <p>{t("reset.leaving", { count: preview.leaving })}</p>}
            {preview.arriving > 0 && <p>{t("reset.arriving", { count: preview.arriving })}</p>}
            <p className="text-fg-2">{t("reset.files", { count: preview.files })}</p>
          </>
        ),
        options: [
          { value: "soft", label: t("reset.soft"), hint: t("reset.softHint") },
          { value: "mixed", label: t("reset.mixed"), hint: t("reset.mixedHint") },
          {
            value: "hard",
            label: t("reset.hard"),
            hint:
              preview.dirty > 0
                ? t("reset.hardHintDirty", { count: preview.dirty })
                : t("reset.hardHint"),
            danger: true,
          },
        ],
        initial: "mixed",
        confirm: t("reset.confirm"),
      });
      if (!mode) return;
      const done = await act(
        async () => unwrap(await (await commands()).resetBranch(path, sha, mode as ResetMode)),
        t("reset.done", { branch: preview.branch, sha: short }),
      );
      if (done !== undefined) learn("reset", command.reset(sha, mode as ResetMode));
    },

    /**
     * Merges `target` into the current branch after showing the predicted conflicts and
     * letting the user pick how (fast-forward, merge commit, squash).
     */
    async merge(target: string, into: string) {
      let preview;
      try {
        preview = unwrap(await (await commands()).mergePreview(path, target));
      } catch (e) {
        fail(e);
        return;
      }
      if (preview.upToDate) {
        toast.success(t("merge.upToDate", { target, branch: into }));
        return;
      }
      const conflicts = preview.conflicts;
      const options = [
        {
          value: "auto",
          label: t("merge.auto"),
          hint: preview.fastForward ? t("merge.autoHintFf") : t("merge.autoHint"),
        },
        { value: "noFastForward", label: t("merge.noFf"), hint: t("merge.noFfHint") },
        ...(preview.fastForward
          ? [{ value: "fastForwardOnly", label: t("merge.ffOnly"), hint: t("merge.ffOnlyHint") }]
          : []),
        { value: "squash", label: t("merge.squash"), hint: t("merge.squashHint") },
      ];
      const mode = await choiceDialog({
        title: t("merge.title", { target, branch: into }),
        body:
          conflicts.length > 0 ? (
            <div className="rounded-ui bg-[color-mix(in_srgb,var(--warning)_12%,transparent)] p-2">
              <p className="font-medium text-warning">
                {t("merge.conflicts", { count: conflicts.length })}
              </p>
              <ul className="mt-1 font-mono text-[0.846rem] text-fg-1">
                {conflicts.slice(0, 6).map((c) => (
                  <li key={c} className="truncate">
                    {c}
                  </li>
                ))}
                {conflicts.length > 6 && (
                  <li className="text-fg-2">{t("merge.more", { count: conflicts.length - 6 })}</li>
                )}
              </ul>
            </div>
          ) : (
            <p className="text-success">{t("merge.noConflicts")}</p>
          ),
        options,
        initial: "auto",
        confirm: t("merge.confirm"),
      });
      if (!mode) return;
      await ops.mergeWith(target, into, mode as MergeMode);
    },

    /** Merges `target` into the current branch `into` in `mode`, without asking. */
    async mergeWith(target: string, into: string, mode: MergeMode) {
      const o = await act(
        async () => unwrap(await (await commands()).mergeBranch(path, target, mode)),
        (o) => outcomeMessage(o, t("merge.done", { target, branch: into })),
      );
      if (happened(o)) learn(mergeConcept(mode), command.merge(target, mode));
    },

    /**
     * Pushes local `branch` to `remote`/`to` (a drag onto a remote branch). `force` uses
     * `--force-with-lease` after a typed confirmation.
     */
    async pushTo(branch: string, remote: string, to: string, force: boolean) {
      const dest = `${remote}/${to}`;
      if (force) {
        const ok = await confirmDialog({
          title: t("drag.forcePushTitle", { branch, dest }),
          body: `${t("drag.forcePushBody", { branch, dest })} ${t("sync.notUndoable")}`,
          confirm: t("sync.forcePush"),
          danger: true,
          typeToConfirm: dest,
        });
        if (!ok) return;
      }
      const done = await act(
        async () =>
          unwrap(
            await (
              await commands()
            ).push(newOpId("push"), path, {
              branch,
              remote,
              setUpstream: false,
              force,
              to,
            }),
          ),
        t("drag.pushed", { branch, dest }),
      );
      if (done !== undefined)
        learn(force ? "forcePush" : "push", command.push({ branch, remote, to, force }));
    },

    /** Replays the current branch on top of `onto`, after a confirmation. */
    async rebase(branch: string, onto: string, label = onto) {
      const ok = await confirmDialog({
        title: t("rebase.title", { branch, onto: label }),
        body: t("rebase.body", { branch, onto: label }),
        confirm: t("rebase.confirm"),
      });
      if (!ok) return;
      const o = await act(
        async () => unwrap(await (await commands()).rebaseOnto(path, onto)),
        (o) => outcomeMessage(o, t("rebase.done", { branch, onto: label })),
      );
      if (happened(o)) learn("rebase", command.rebase(label, false));
    },

    /** Runs a prepared interactive rebase (`steps` oldest first). Resolves `true` unless it failed. */
    async interactiveRebase(branch: string, onto: string, steps: RebaseStep[]) {
      const o = await act(
        async () => unwrap(await (await commands()).interactiveRebase(path, onto, steps)),
        (o) => outcomeMessage(o, t("rebaseEditor.done", { branch })),
      );
      if (happened(o)) learn("rebase", command.rebase(onto, true));
      return o !== undefined;
    },

    /** Saves `content` as the resolution of conflicted `file` and stages it. */
    async resolveConflict(file: string, content: string) {
      const done = await act(
        async () => unwrap(await (await commands()).resolveConflict(path, file, content)),
        t("mergeTool.resolved", { file }),
      );
      return done !== undefined;
    },

    /** Stages conflicted `file` as it is on disk (after an external merge tool). */
    async markConflictResolved(file: string) {
      const done = await act(
        async () => unwrap(await (await commands()).markConflictResolved(path, file)),
        t("mergeTool.resolved", { file }),
      );
      return done !== undefined;
    },

    /** Keeps one side of each of `files` as a whole. */
    async takeConflictSide(files: string[], side: Side) {
      const done = await act(
        async () => unwrap(await (await commands()).takeConflictSide(path, files, side)),
        t(side === "ours" ? "mergeTool.tookOurs" : "mergeTool.tookTheirs", {
          count: files.length,
          file: files[0] ?? "",
        }),
      );
      return done !== undefined;
    },

    /** Applies the commits `shas` on top of the current branch (oldest first). */
    async cherryPick(shas: string[]) {
      const o = await act(
        async () => unwrap(await (await commands()).cherryPick(path, shas)),
        (o) => outcomeMessage(o, t("cherryPick.done", { count: shas.length })),
      );
      if (happened(o)) learn("cherryPick", command.cherryPick(shas));
    },

    /** Applies the change commit `sha` made to `file`, staged, with conflict markers if needed. */
    async cherryPickFile(sha: string, file: string) {
      await act(
        async () => unwrap(await (await commands()).cherryPickFile(path, sha, file)),
        (conflicts) =>
          conflicts.length > 0
            ? t("cherryPick.fileConflicts", { file })
            : t("cherryPick.fileDone", { file }),
      );
    },

    /**
     * Reverts commit `sha` with a new commit. A merge commit (`parents` > 1) first asks which
     * parent is the mainline to keep.
     */
    async revert(sha: string, parents: number) {
      const short = sha.slice(0, 7);
      let parent: number | null = null;
      if (parents > 1) {
        const pick = await choiceDialog({
          title: t("revert.mergeTitle", { sha: short }),
          body: <p className="text-fg-1">{t("revert.mergeBody")}</p>,
          options: Array.from({ length: parents }, (_, i) => ({
            value: String(i + 1),
            label: t("revert.parent", { n: i + 1 }),
            hint: i === 0 ? t("revert.parentFirstHint") : t("revert.parentOtherHint"),
          })),
          initial: "1",
          confirm: t("revert.confirm"),
        });
        if (!pick) return;
        parent = Number(pick);
      }
      const o = await act(
        async () => unwrap(await (await commands()).revertCommit(path, sha, parent)),
        (o) => outcomeMessage(o, t("revert.done", { sha: short })),
      );
      if (happened(o)) learn("revert", command.revert(sha, parent));
    },

    /** Continues, skips or aborts the paused operation. Abort asks first. */
    async resume(action: PausedAction) {
      if (action === "abort") {
        const ok = await confirmDialog({
          title: t("paused.abortTitle"),
          body: t("paused.abortBody"),
          confirm: t("paused.abort"),
          danger: true,
        });
        if (!ok) return;
      }
      await act(
        async () => unwrap(await (await commands()).resumeOperation(path, action)),
        (o) => outcomeMessage(o, t("paused.done")),
      );
    },

    /** Asks which remote branch `branch` tracks, among `candidates`. */
    async pickUpstream(branch: string, candidates: string[]) {
      const guess = candidates.find((c) => c.endsWith(`/${branch}`)) ?? candidates[0] ?? "";
      const r = await promptDialog({
        title: t("refs.setUpstreamTitle", { branch }),
        body: t("refs.setUpstreamBody"),
        label: t("refs.remoteBranch"),
        initial: guess,
        placeholder: "origin/main",
        suggestions: candidates,
        confirm: t("refs.setUpstream"),
        validate: (v) => (candidates.includes(v.trim()) ? null : t("refs.unknownRemoteBranch")),
      });
      if (r) await ops.setUpstream(branch, r.value);
    },

    async setUpstream(branch: string, upstream: string) {
      await act(
        async () => unwrap(await (await commands()).setUpstream(path, branch, upstream)),
        t("refs.upstreamSet", { branch, upstream }),
      );
    },

    async updateSubmodule(submodule: string) {
      await act(
        async () => unwrap(await (await commands()).updateSubmodule(path, submodule)),
        t("submodules.updated", { name: submodule }),
      );
    },

    async addSubmodule() {
      const r = await promptDialog({
        title: t("submodules.addTitle"),
        body: t("submodules.addBody"),
        label: t("submodules.url"),
        placeholder: "https://example.com/team/library.git",
        confirm: t("submodules.add"),
        validate: (v) => (v.trim() && !v.trim().startsWith("-") ? null : t("submodules.badUrl")),
        secondary: {
          label: t("submodules.folder"),
          placeholder: "libs/library",
          singleLine: true,
        },
      });
      if (!r) return;
      const url = r.value.trim();
      const folder =
        r.secondary.trim() ||
        (
          url
            .replace(/\/+$/, "")
            .split(/[/:\\]/)
            .at(-1) ?? ""
        ).replace(/\.git$/, "");
      await act(
        async () =>
          unwrap(await (await commands()).addSubmodule(newOpId("submodule"), path, url, folder)),
        t("submodules.added", { name: folder }),
      );
    },

    async removeSubmodule(submodule: string) {
      const ok = await confirmDialog({
        title: t("submodules.removeTitle", { name: submodule }),
        body: t("submodules.removeBody"),
        confirm: t("submodules.remove"),
        danger: true,
      });
      if (!ok) return;
      await act(
        async () => unwrap(await (await commands()).removeSubmodule(path, submodule)),
        t("submodules.removed", { name: submodule }),
      );
    },

    async lfsInstall() {
      await act(async () => unwrap(await (await commands()).lfsInstall(path)), t("lfs.installed"));
    },

    async lfsTrack(pattern?: string) {
      let value = pattern;
      if (!value) {
        const r = await promptDialog({
          title: t("lfs.trackTitle"),
          body: t("lfs.trackBody"),
          label: t("lfs.pattern"),
          placeholder: "*.psd",
          confirm: t("lfs.track"),
          validate: (v) => (v.trim() && !/[\r\n]/.test(v) ? null : t("lfs.badPattern")),
        });
        if (!r) return;
        value = r.value.trim();
      }
      const chosen = value;
      await act(
        async () => unwrap(await (await commands()).lfsTrack(path, chosen, true)),
        t("lfs.tracked", { pattern: chosen }),
      );
    },

    async lfsUntrack(pattern: string) {
      await act(
        async () => unwrap(await (await commands()).lfsTrack(path, pattern, false)),
        t("lfs.untracked", { pattern }),
      );
    },

    async lfsPull() {
      await act(
        async () => unwrap(await (await commands()).lfsPull(newOpId("lfs"), path)),
        t("lfs.pulled"),
      );
    },

    async flowInit(branches: string[]) {
      const main = branches.includes("main") ? "main" : branches.includes("master") ? "master" : "";
      const r = await promptDialog({
        title: t("flow.initTitle"),
        body: t("flow.initBody"),
        label: t("flow.mainBranch"),
        initial: main,
        suggestions: branches,
        confirm: t("flow.init"),
        validate: validateRef,
        secondary: { label: t("flow.developBranch"), initial: "develop", singleLine: true },
      });
      if (!r) return;
      const config = {
        main: r.value.trim(),
        develop: r.secondary.trim() || "develop",
        feature: "feature/",
        release: "release/",
        hotfix: "hotfix/",
        versionTag: "",
      };
      await act(
        async () => unwrap(await (await commands()).flowInit(path, config)),
        t("flow.ready"),
      );
    },

    async flowStart(kind?: FlowKind) {
      let chosen = kind;
      if (!chosen) {
        const v = await choiceDialog({
          title: t("flow.startTitle"),
          options: FLOW_KINDS.map((k) => ({
            value: k,
            label: t(`flow.kinds.${k}`),
            hint: t(`flow.hints.${k}`),
          })),
          initial: "feature",
          confirm: t("flow.next"),
        });
        if (!v) return;
        chosen = v as FlowKind;
      }
      const k = chosen;
      const r = await promptDialog({
        title: t(`flow.start.${k}`),
        label: k === "feature" ? t("flow.featureName") : t("flow.version"),
        placeholder: k === "feature" ? "login-page" : "1.4.0",
        confirm: t("flow.startButton"),
        validate: validateRef,
      });
      if (!r) return;
      await act(
        async () => unwrap(await (await commands()).flowStart(path, k, r.value.trim())),
        (branch) => t("flow.started", { branch }),
      );
    },

    async flowFinish(kind: FlowKind, name: string) {
      let tagMessage: string | null = null;
      if (kind === "feature") {
        const ok = await confirmDialog({
          title: t("flow.finishTitle.feature", { name }),
          body: t("flow.finishBody.feature"),
          confirm: t("flow.finish"),
        });
        if (!ok) return;
      } else {
        const r = await promptDialog({
          title: t(`flow.finishTitle.${kind}`, { name }),
          body: t("flow.finishBody.release"),
          label: t("flow.tagMessage"),
          initial: t(`flow.tagDefault.${kind}`, { name }),
          confirm: t("flow.finish"),
        });
        if (!r) return;
        tagMessage = r.value.trim() || null;
      }
      const done = await act(async () =>
        unwrap(await (await commands()).flowFinish(path, kind, name, tagMessage)),
      );
      if (!done) return;
      if (done.stopped) toast.error(t("flow.stopped", { count: done.stopped.conflicts.length }));
      else
        toast.success(
          done.tag
            ? t("flow.finishedTagged", { name, tag: done.tag })
            : t("flow.finished", { name }),
        );
    },

    async createBranch(start: string | null) {
      const r = await promptDialog({
        title: start
          ? t("refs.branchHereTitle", { sha: start.slice(0, 7) })
          : t("refs.newBranchTitle"),
        label: t("refs.branchName"),
        placeholder: "feature/my-change",
        confirm: t("refs.createAndCheckout"),
        validate: validateRef,
      });
      if (!r) return;
      const done = await act(
        async () => unwrap(await (await commands()).createBranch(path, r.value, start, true)),
        t("refs.branchCreated", { name: r.value }),
      );
      if (done !== undefined) learn("branch", command.branch(r.value, start, true));
    },

    /**
     * Starts work on an issue: a new branch `feature/<key>-<title>` from HEAD, checked out and
     * linked to the issue; or the branch already started for it, checked out.
     */
    async branchFromIssue(issue: Issue, existing: string | null) {
      if (existing) {
        const ok = await confirmDialog({
          title: t("issues.existingTitle", { ref: issueRef(issue.key) }),
          body: t("issues.existingBody", { ref: issueRef(issue.key), name: existing }),
          confirm: t("refs.checkout"),
        });
        if (ok) await ops.checkout(existing, "local");
        return;
      }
      const r = await promptDialog({
        title: t("issues.branchTitle", { ref: issueRef(issue.key) }),
        body: issue.title,
        label: t("refs.branchName"),
        initial: branchNameForIssue(issue.key, issue.title),
        confirm: t("refs.createAndCheckout"),
        validate: validateRef,
      });
      if (!r) return;
      const c = await commands();
      await act(
        async () => {
          unwrap(await c.createBranch(path, r.value, null, true));
          unwrap(await c.linkIssue(path, r.value, issue.key));
        },
        t("issues.branchCreated", { name: r.value, ref: issueRef(issue.key) }),
      );
      await qc.invalidateQueries({ queryKey: issueLinksKey(path) });
    },

    /** Creates a branch at `start` without checking it out (inline creation in the graph). */
    async createBranchAt(name: string, start: string) {
      const done = await act(
        async () => unwrap(await (await commands()).createBranch(path, name, start, false)),
        t("refs.branchCreatedHere", { name }),
      );
      if (done !== undefined) learn("branch", command.branch(name, start, false));
      return done !== undefined;
    },

    /** Resolves `true` once `target` is checked out cleanly. */
    async checkout(target: string, kind: CheckoutKind): Promise<boolean> {
      if (kind === "detached") {
        const ok = await confirmDialog({
          title: t("refs.detachTitle"),
          body: t("refs.detachBody", { sha: target.slice(0, 7) }),
          confirm: t("refs.checkout"),
        });
        if (!ok) return false;
      }
      const autoStash = useUi.getState().autoStash;
      const result = await act(async () =>
        unwrap(await (await commands()).checkout(path, target, kind, autoStash)),
      );
      if (!result) return false;
      if (result.stashConflict) {
        toast.error(t("refs.stashConflict"));
        return false;
      }
      toast.success(
        result.branch ? t("refs.checkedOut", { name: result.branch }) : t("refs.detached"),
      );
      learn("checkout", command.checkout(target, kind));
      return true;
    },

    async renameBranch(name: string) {
      const r = await promptDialog({
        title: t("refs.renameTitle", { name }),
        label: t("refs.branchName"),
        initial: name,
        confirm: t("refs.rename"),
        validate: validateRef,
      });
      if (!r || r.value === name) return;
      await act(
        async () => unwrap(await (await commands()).renameBranch(path, name, r.value)),
        t("refs.renamed", { name: r.value }),
      );
    },

    async deleteBranch(name: string) {
      const ok = await confirmDialog({
        title: t("refs.deleteTitle", { name }),
        body: t("refs.deleteBody"),
        confirm: t("refs.delete"),
        danger: true,
      });
      if (!ok) return;
      await act(
        async () => unwrap(await (await commands()).deleteBranch(path, name, true)),
        t("refs.deleted", { name }),
      );
    },

    /** Deletes several local branches after one confirmation; resolves `true` when done. */
    async deleteBranches(names: string[]) {
      if (names.length === 0) return false;
      if (names.length === 1 && names[0]) {
        await ops.deleteBranch(names[0]);
        return true;
      }
      const ok = await confirmDialog({
        title: t("refs.deleteManyTitle", { count: names.length }),
        body: (
          <>
            <p>{t("refs.deleteManyBody")}</p>
            <ul className="mt-2 max-h-40 overflow-y-auto rounded-ui bg-bg-2 px-3 py-1.5 font-mono text-[0.885rem]">
              {names.map((n) => (
                <li key={n} className="truncate">
                  {n}
                </li>
              ))}
            </ul>
          </>
        ),
        confirm: t("refs.deleteMany", { count: names.length }),
        danger: true,
      });
      if (!ok) return false;
      const result = await act(
        async () => unwrap(await (await commands()).deleteBranches(path, names)),
        t("refs.deletedMany", { count: names.length }),
      );
      return result !== undefined;
    },

    /** Fast-forwards a branch that is not checked out to its upstream. */
    async pullBranch(name: string) {
      await act(
        async () => unwrap(await (await commands()).pullBranch(newOpId("pull"), path, name)),
        t("refs.pulled", { name }),
      );
    },

    /** Deletes a local branch and its upstream on the remote, after one confirmation. */
    async deleteBranchAndRemote(name: string, upstream: string) {
      const ok = await confirmDialog({
        title: t("refs.deleteBothTitle", { name, upstream }),
        body: t("refs.deleteBothBody"),
        confirm: t("refs.delete"),
        danger: true,
        typeToConfirm: upstream,
      });
      if (!ok) return;
      await act(
        async () => {
          const c = await commands();
          // The local branch first: it gets a restore point, the remote one cannot.
          unwrap(await c.deleteBranch(path, name, true));
          unwrap(await c.deleteRemoteBranch(newOpId("delete"), path, upstream));
        },
        t("refs.deletedBoth", { name, upstream }),
      );
    },

    async deleteRemoteBranch(name: string) {
      const ok = await confirmDialog({
        title: t("refs.deleteRemoteTitle", { name }),
        body: t("refs.deleteRemoteBody"),
        confirm: t("refs.delete"),
        danger: true,
        typeToConfirm: name,
      });
      if (!ok) return;
      await act(
        async () =>
          unwrap(await (await commands()).deleteRemoteBranch(newOpId("delete"), path, name)),
        t("refs.deleted", { name }),
      );
    },

    async createTag(target: string) {
      const r = await promptDialog({
        title: t("refs.tagTitle", { sha: target.slice(0, 7) }),
        label: t("refs.tagName"),
        placeholder: "v1.0.0",
        confirm: t("refs.createTag"),
        validate: validateRef,
        secondary: { label: t("refs.tagMessage"), placeholder: t("refs.tagMessageHint") },
      });
      if (!r) return;
      const done = await act(
        async () =>
          unwrap(await (await commands()).createTag(path, r.value, target, r.secondary || null)),
        t("refs.tagCreated", { name: r.value }),
      );
      if (done !== undefined) learn("tag", command.tag(r.value, target, r.secondary || null));
    },

    async pushTag(name: string) {
      await act(
        async () =>
          unwrap(await (await commands()).pushTag(newOpId("push"), path, "origin", name, false)),
        t("refs.tagPushed", { name }),
      );
    },

    async deleteTag(name: string) {
      const ok = await confirmDialog({
        title: t("refs.deleteTagTitle", { name }),
        confirm: t("refs.delete"),
        danger: true,
      });
      if (!ok) return;
      await act(
        async () => unwrap(await (await commands()).deleteTag(path, name)),
        t("refs.deleted", { name }),
      );
    },

    async stash() {
      const r = await promptDialog({
        title: t("stash.title"),
        label: t("stash.message"),
        placeholder: t("stash.placeholder"),
        ai: { path, request: { kind: "stashMessage" } },
        confirm: t("stash.create"),
        validate: () => null,
        initial: "WIP",
      });
      if (!r) return;
      const done = await act(
        async () => unwrap(await (await commands()).stashPush(path, r.value, true)),
        t("stash.created"),
      );
      if (done !== undefined) learn("stash", command.stash(r.value));
    },

    async applyStash(index: number, pop: boolean) {
      const done = await act(
        async () => unwrap(await (await commands()).stashApply(path, index, pop)),
        pop ? t("stash.popped") : t("stash.applied"),
      );
      if (done !== undefined) learn("stashPop", command.stashApply(index, pop));
    },

    async renameStash(index: number, current: string | null) {
      const r = await promptDialog({
        title: t("stash.renameTitle", { name: `stash@{${index}}` }),
        label: t("stash.message"),
        // Edit the message itself, without git's "On <branch>: " prefix.
        initial: (current ?? "").replace(/^(?:WIP on|On) [^:]+: /, ""),
        confirm: t("refs.rename"),
        validate: () => null,
      });
      if (!r) return;
      await act(
        async () => unwrap(await (await commands()).stashRename(path, index, r.value)),
        t("stash.renamed"),
      );
    },

    async dropStash(index: number) {
      const ok = await confirmDialog({
        title: t("stash.dropTitle", { name: `stash@{${index}}` }),
        body: t("stash.dropBody"),
        confirm: t("stash.drop"),
        danger: true,
      });
      if (!ok) return;
      await act(
        async () => unwrap(await (await commands()).stashDrop(path, index)),
        t("stash.dropped"),
      );
    },

    /** Saves commit `sha` as a `.patch` file where the user picks. */
    async savePatch(sha: string, summary: string) {
      const slug = summary
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 50);
      const fileName = `${sha.slice(0, 7)}${slug ? `-${slug}` : ""}.patch`;
      await act(
        async () =>
          unwrap(
            await (await commands()).savePatch(path, sha, t("commit.savePatchTitle"), fileName),
          ),
        (saved) => (saved ? t("commit.patchSaved", { path: saved }) : ""),
      );
    },

    /** Picks a patch file and applies it to the working tree, without committing. */
    async applyPatch() {
      await act(
        async () => unwrap(await (await commands()).applyPatchFile(path, t("patch.pickTitle"))),
        (o) =>
          !o
            ? ""
            : o.conflicts.length
              ? t("patch.conflicts", { count: o.conflicts.length })
              : t("patch.applied", { count: o.files.length }),
      );
    },

    copy(text: string) {
      void copyText(text).then((ok) =>
        ok ? toast.success(t("commit.copied")) : toast.error(t("commit.copyFailed")),
      );
    },
  };
  return ops;
}

export type RepoOps = ReturnType<typeof useRepoOps>;
