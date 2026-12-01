import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  getBackend,
  IpcFailure,
  unwrap,
  type CheckoutKind,
  type PullMode,
  type ResetMode,
} from "../../ipc";
import { useUi } from "../../app/store";
import { toast } from "../../components/Toaster";
import { choiceDialog, confirmDialog, promptDialog } from "../../components/Prompt";
import { useErrorMessage } from "../welcome/useRepoActions";
import { remotesKey, statusKey, submodulesKey, worktreesKey } from "./useRepoData";
import { useAuthHelp } from "./AuthHelp";
import { isValidRefName } from "../../lib/refName";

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
    ]);
  };

  const fail = (e: unknown) => {
    if (e instanceof IpcFailure && e.code === "cancelled") return;
    if (e instanceof IpcFailure && e.code === "auth_failed") {
      showAuthHelp(e.message);
      return;
    }
    toast.error(errorMessage(e));
  };

  /** Runs `fn`, refreshes, toasts `success`. Returns the result or `undefined` on failure. */
  async function act<T>(fn: () => Promise<T>, success?: string | ((v: T) => string)) {
    try {
      const v = await fn();
      await refresh();
      if (success) toast.success(typeof success === "function" ? success(v) : success);
      return v;
    } catch (e) {
      await refresh();
      fail(e);
      return undefined;
    }
  }

  const commands = async () => (await getBackend()).commands;

  const validateRef = (v: string) => (isValidRefName(v) ? null : t("refs.invalidName"));

  const ops = {
    async stageAll() {
      await act(async () => unwrap(await (await commands()).stageAll(path)));
    },

    async fetchAll() {
      await act(
        async () =>
          unwrap(await (await commands()).fetchRemote(newOpId("fetch"), path, null, true)),
        t("sync.fetched"),
      );
    },

    async fetchRemote(remote: string) {
      await act(
        async () =>
          unwrap(await (await commands()).fetchRemote(newOpId("fetch"), path, remote, true)),
        t("remotes.fetched", { name: remote }),
      );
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
      await act(
        async () => unwrap(await (await commands()).pull(newOpId("pull"), path, chosen)),
        t("sync.pulled"),
      );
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
            branch: null,
            remote: null,
            setUpstream,
            force: false,
          }),
        );
        await refresh();
        toast.success(t("sync.pushed"));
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
      await act(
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
      await act(
        async () => unwrap(await (await commands()).resetBranch(path, sha, mode as ResetMode)),
        t("reset.done", { branch: preview.branch, sha: short }),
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
      await act(
        async () => unwrap(await (await commands()).createBranch(path, r.value, start, true)),
        t("refs.branchCreated", { name: r.value }),
      );
    },

    /** Creates a branch at `start` without checking it out (inline creation in the graph). */
    async createBranchAt(name: string, start: string) {
      const done = await act(
        async () => unwrap(await (await commands()).createBranch(path, name, start, false)),
        t("refs.branchCreatedHere", { name }),
      );
      return done !== undefined;
    },

    async checkout(target: string, kind: CheckoutKind) {
      if (kind === "detached") {
        const ok = await confirmDialog({
          title: t("refs.detachTitle"),
          body: t("refs.detachBody", { sha: target.slice(0, 7) }),
          confirm: t("refs.checkout"),
        });
        if (!ok) return;
      }
      const autoStash = useUi.getState().autoStash;
      const result = await act(async () =>
        unwrap(await (await commands()).checkout(path, target, kind, autoStash)),
      );
      if (!result) return;
      if (result.stashConflict) toast.error(t("refs.stashConflict"));
      else
        toast.success(
          result.branch ? t("refs.checkedOut", { name: result.branch }) : t("refs.detached"),
        );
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
      await act(
        async () =>
          unwrap(await (await commands()).createTag(path, r.value, target, r.secondary || null)),
        t("refs.tagCreated", { name: r.value }),
      );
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
        confirm: t("stash.create"),
        validate: () => null,
        initial: "WIP",
      });
      if (!r) return;
      await act(
        async () => unwrap(await (await commands()).stashPush(path, r.value, true)),
        t("stash.created"),
      );
    },

    async applyStash(index: number, pop: boolean) {
      await act(
        async () => unwrap(await (await commands()).stashApply(path, index, pop)),
        pop ? t("stash.popped") : t("stash.applied"),
      );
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

    copy(text: string) {
      void navigator.clipboard?.writeText(text).then(() => toast.success(t("commit.copied")));
    },
  };
  return ops;
}

export type RepoOps = ReturnType<typeof useRepoOps>;
