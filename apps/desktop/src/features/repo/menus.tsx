import { useContext, type ReactNode } from "react";
import { Tip } from "../../components/Tip";
import { commitUrl } from "../../lib/remoteUrl";
import * as Menu from "@radix-ui/react-context-menu";
import { useTranslation } from "react-i18next";
import {
  Archive,
  Bot,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  CloudDownload,
  Copy,
  Eye,
  EyeOff,
  FileDiff,
  FileDown,
  Focus,
  GitBranch,
  GitBranchPlus,
  FolderGit2,
  FolderOpen,
  GitCompare,
  GitMerge,
  GitPullRequestArrow,
  ListRestart,
  CopyPlus,
  Undo2,
  Link2,
  RefreshCw,
  RotateCcw,
  Pencil,
  Pin,
  Tag,
  Trash2,
  UserRound,
  Flag,
  ExternalLink,
  GitPullRequestCreateArrow,
  GitPullRequest as GitPullRequestIcon,
} from "lucide-react";
import { openExternal } from "../../lib/openUrl";
import type { Issue, PullRequest } from "../../ipc";
import { issueRef } from "../issues/useIssues";
import type { FlowConfig, GraphRef, GraphRow, RemoteInfo, Submodule, Worktree } from "../../ipc";
import { flowBranch } from "../flow/flow";
import { TrackingContext } from "../graph/TrackingBadge";
import type { RepoOps } from "./useRepoOps";
import type { GraphLayout } from "../../app/store";

const itemClass =
  "flex h-7 cursor-default items-center gap-2 rounded-[4px] px-2 text-fg-0 outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-fg data-[disabled]:opacity-40";
const contentClass =
  "z-50 min-w-56 rounded-ui bg-bg-2 p-1 text-[0.923rem] shadow-ui ring-1 ring-[var(--border-strong)]";

function Item({
  icon,
  children,
  onSelect,
  danger,
  disabled,
}: {
  icon?: ReactNode;
  children: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <Menu.Item
      className={`${itemClass} ${danger ? "text-danger data-[highlighted]:bg-danger data-[highlighted]:text-white" : ""}`}
      onSelect={onSelect}
      disabled={disabled}
    >
      <span className="flex w-4 justify-center">{icon}</span>
      {children}
    </Menu.Item>
  );
}

const Separator = () => <Menu.Separator className="my-1 h-px bg-[var(--border)]" />;

export interface MenuContext {
  ops: RepoOps;
  currentBranch: string | null;
  hasUpstream: boolean;
  /** Which branches the graph shows, and how to change it. */
  layout: GraphLayout;
  setLayout: (patch: Partial<GraphLayout>) => void;
  /** Lists the commits of one author (search in filter mode). */
  filterAuthor: (name: string) => void;
  /** Opens a repository folder (a worktree or submodule) in a tab. */
  openRepo: (path: string) => void;
  /** Selects HEAD and this commit as a comparison. */
  compareWithHead: (sha: string) => void;
  /** Shows the files that differ between this commit and the working tree. */
  compareWithWip: (sha: string) => void;
  /** Sha checked out (`null` on an unborn branch). */
  headSha: string | null;
  /** Remote branch names (`origin/main`…), for "Set upstream". */
  remoteBranches: string[];
  /** Web page of the repository (from its upstream remote), for commit links. */
  remoteWebUrl: string | null;
  /** Git Flow settings, when the repository uses Git Flow. */
  flow?: FlowConfig | null;
  /** Local branches multi-selected in the left panel. */
  selectedBranches?: string[];
  deleteBranches?: (names: string[]) => void;
  /** Opens the interactive rebase editor for the current branch onto `onto`. */
  interactiveRebase?: (onto: string, label: string) => void;
  /** The commits selected in the graph (newest first), for multi-commit actions. */
  selectedShas?: () => string[];
  /** Opens the "create pull request" dialog, when a connected account reaches the repository. */
  createPull?: (head: string, base?: string) => void;
  /** The open pull request of a local branch. */
  pullOf?: (branch: string) => PullRequest | null;
  /** The merged pull request of a local branch, which can be cleaned up. */
  mergedPullOf?: (branch: string) => PullRequest | null;
  /** Shows a pull request in place of the graph. */
  openPull?: (p: PullRequest) => void;
  /** Deletes a merged pull request's branch, locally and on the remote. */
  cleanupPull?: (p: PullRequest) => void;
}

/** Hide / solo / pin items of a branch (the checked-out one cannot be hidden). */
function ViewItems({ r, ctx }: { r: GraphRef; ctx: MenuContext }) {
  const { t } = useTranslation();
  const { layout, setLayout } = ctx;
  const soloed = layout.solo.includes(r.name);
  const pinned = layout.pinned === r.name;
  if (r.hidden && layout.hidden.includes(r.name)) {
    return (
      <Item
        icon={<Eye size={13} />}
        onSelect={() => setLayout({ hidden: layout.hidden.filter((n) => n !== r.name) })}
      >
        {t("menu.show")}
      </Item>
    );
  }
  return (
    <>
      {!r.isHead && (
        <Item
          icon={<EyeOff size={13} />}
          onSelect={() =>
            setLayout({
              hidden: [...layout.hidden, r.name],
              solo: layout.solo.filter((n) => n !== r.name),
            })
          }
        >
          {t("menu.hide")}
        </Item>
      )}
      <Item
        icon={<Focus size={13} />}
        onSelect={() =>
          setLayout({
            solo: soloed ? layout.solo.filter((n) => n !== r.name) : [...layout.solo, r.name],
            hidden: layout.hidden.filter((n) => n !== r.name),
          })
        }
      >
        {soloed ? t("menu.unsolo") : t("menu.solo")}
      </Item>
      <Item icon={<Pin size={13} />} onSelect={() => setLayout({ pinned: pinned ? null : r.name })}>
        {pinned ? t("menu.unpin") : t("menu.pin")}
      </Item>
    </>
  );
}

/** Items for one branch / tag / stash label. */
function RefItems({ r, ctx }: { r: GraphRef; ctx: MenuContext }) {
  const { t } = useTranslation();
  const { ops } = ctx;
  const tracked = useContext(TrackingContext).get(r.short);
  if (r.kind === "local") {
    const current = r.short === ctx.currentBranch;
    const upstream = tracked && !tracked.gone ? tracked.upstream : null;
    const flow = flowBranch(ctx.flow, r.short);
    const many = ctx.selectedBranches ?? [];
    if (many.length > 1 && many.includes(r.short) && ctx.deleteBranches) {
      return (
        <Item icon={<Trash2 size={13} />} danger onSelect={() => ctx.deleteBranches?.(many)}>
          {t("refs.deleteMany", { count: many.length })}
        </Item>
      );
    }
    return (
      <>
        {!current && (
          <Item icon={<Check size={13} />} onSelect={() => void ops.checkout(r.short, "local")}>
            {t("menu.checkout", { name: r.short })}
          </Item>
        )}
        {current && (
          <>
            <Item icon={<ArrowDown size={13} />} onSelect={() => void ops.pull()}>
              {t("toolbar.pull")}
            </Item>
            <Item
              icon={<ArrowUp size={13} />}
              onSelect={() => void ops.push({ hasUpstream: ctx.hasUpstream, branch: r.short })}
            >
              {t("toolbar.push")}
            </Item>
          </>
        )}
        {!current && upstream && (
          <Item icon={<ArrowDown size={13} />} onSelect={() => void ops.pullBranch(r.short)}>
            {t("menu.pullBranch", { name: r.short })}
          </Item>
        )}
        {!current && (upstream || ctx.remoteBranches.length > 0) && (
          <Item
            icon={<ArrowUp size={13} />}
            onSelect={() => void ops.push({ hasUpstream: !!upstream, branch: r.short })}
          >
            {t("menu.pushBranch", { name: r.short })}
          </Item>
        )}
        {ctx.createPull && <PullItem branch={r.short} ctx={ctx} />}
        {!current && <IntegrateItems name={r.short} ctx={ctx} />}
        {!current && (
          <Item
            icon={<FolderGit2 size={13} />}
            onSelect={() => void ops.addWorktree({ existing: r.short })}
          >
            {t("menu.checkoutInWorktree")}
          </Item>
        )}
        {ctx.remoteBranches.length > 0 && (
          <Item
            icon={<Link2 size={13} />}
            onSelect={() => void ops.pickUpstream(r.short, ctx.remoteBranches)}
          >
            {t("menu.setUpstream")}
          </Item>
        )}
        {flow && (
          <Item
            icon={<Flag size={13} />}
            onSelect={() => void ops.flowFinish(flow.kind, flow.name)}
          >
            {t(`flow.finishItem.${flow.kind}`, { name: flow.name })}
          </Item>
        )}
        <Item icon={<Pencil size={13} />} onSelect={() => void ops.renameBranch(r.short)}>
          {t("menu.rename")}
        </Item>
        <Item
          icon={<Trash2 size={13} />}
          danger
          disabled={current}
          onSelect={() => void ops.deleteBranch(r.short)}
        >
          {t("menu.delete", { name: r.short })}
        </Item>
        {upstream && (
          <Item
            icon={<Trash2 size={13} />}
            danger
            disabled={current}
            onSelect={() => void ops.deleteBranchAndRemote(r.short, upstream)}
          >
            {t("menu.deleteBoth", { name: r.short, upstream })}
          </Item>
        )}
        <Item icon={<Copy size={13} />} onSelect={() => ops.copy(r.short)}>
          {t("menu.copyName")}
        </Item>
        <Separator />
        <ViewItems r={r} ctx={ctx} />
      </>
    );
  }
  if (r.kind === "remote") {
    return (
      <>
        <Item icon={<Check size={13} />} onSelect={() => void ops.checkout(r.short, "remote")}>
          {t("menu.checkout", { name: r.short })}
        </Item>
        <IntegrateItems name={r.short} ctx={ctx} />
        <Item
          icon={<Trash2 size={13} />}
          danger
          onSelect={() => void ops.deleteRemoteBranch(r.short)}
        >
          {t("menu.deleteRemote", { name: r.short })}
        </Item>
        <Item icon={<Copy size={13} />} onSelect={() => ops.copy(r.short)}>
          {t("menu.copyName")}
        </Item>
        <Separator />
        <ViewItems r={r} ctx={ctx} />
      </>
    );
  }
  if (r.kind === "tag") {
    return (
      <>
        <Item icon={<ArrowUp size={13} />} onSelect={() => void ops.pushTag(r.short)}>
          {t("menu.pushTag")}
        </Item>
        <Item icon={<Trash2 size={13} />} danger onSelect={() => void ops.deleteTag(r.short)}>
          {t("menu.deleteTag", { name: r.short })}
        </Item>
        <Item icon={<Copy size={13} />} onSelect={() => ops.copy(r.short)}>
          {t("menu.copyName")}
        </Item>
      </>
    );
  }
  const index = Number(/\{(\d+)\}/.exec(r.short)?.[1] ?? 0);
  return (
    <>
      <Item icon={<Archive size={13} />} onSelect={() => void ops.applyStash(index, true)}>
        {t("stash.pop")}
      </Item>
      <Item icon={<Archive size={13} />} onSelect={() => void ops.applyStash(index, false)}>
        {t("stash.apply")}
      </Item>
      <Item icon={<Pencil size={13} />} onSelect={() => void ops.renameStash(index, r.message)}>
        {t("stash.rename")}
      </Item>
      <Item icon={<Trash2 size={13} />} danger onSelect={() => void ops.dropStash(index)}>
        {t("stash.drop")}
      </Item>
    </>
  );
}

/**
 * "Create pull request", or "Show pull request #N" when the branch already has one, plus
 * "Delete merged branch" once its pull request is merged.
 */
function PullItem({ branch, ctx }: { branch: string; ctx: MenuContext }) {
  const { t } = useTranslation();
  const open = ctx.pullOf?.(branch) ?? null;
  const merged = open ? null : (ctx.mergedPullOf?.(branch) ?? null);
  if (open)
    return (
      <Item
        icon={<GitPullRequestIcon size={13} />}
        onSelect={() => (ctx.openPull ? ctx.openPull(open) : void openExternal(open.url))}
      >
        {t("pulls.openNumber", { number: open.number })}
      </Item>
    );
  return (
    <>
      <Item
        icon={<GitPullRequestCreateArrow size={13} />}
        onSelect={() => ctx.createPull?.(branch)}
      >
        {t("pulls.createFrom", { name: branch })}
      </Item>
      {merged && ctx.cleanupPull && (
        <Item icon={<Trash2 size={13} />} onSelect={() => ctx.cleanupPull?.(merged)} danger>
          {t("pulls.cleanupNumber", { number: merged.number })}
        </Item>
      )}
    </>
  );
}

/** Context menu of a pull request in the left panel. */
export function PullMenu({
  pull,
  onCheckout,
  onOpen,
  onCopy,
  children,
}: {
  pull: PullRequest;
  onCheckout: () => void;
  onOpen: () => void;
  onCopy: (text: string) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{children}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className={contentClass}>
          <Item icon={<GitPullRequestIcon size={13} />} onSelect={onOpen}>
            {t("pulls.show")}
          </Item>
          <Item icon={<Check size={13} />} onSelect={onCheckout}>
            {t("pulls.checkout", { number: pull.number })}
          </Item>
          <Item icon={<ExternalLink size={13} />} onSelect={() => void openExternal(pull.url)}>
            {t("pulls.openOnSite")}
          </Item>
          <Separator />
          <Item icon={<Copy size={13} />} onSelect={() => onCopy(pull.url)}>
            {t("pulls.copyLink")}
          </Item>
          <Item icon={<Copy size={13} />} onSelect={() => onCopy(pull.headBranch)}>
            {t("menu.copyName")}
          </Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function IssueMenu({
  issue,
  onBranch,
  onAgent,
  onCopy,
  children,
}: {
  issue: Issue;
  onBranch: () => void;
  onAgent: () => void;
  onCopy: (text: string) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{children}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className={contentClass}>
          <Item icon={<GitBranchPlus size={13} />} onSelect={onBranch}>
            {t("issues.branch")}
          </Item>
          <Item icon={<Bot size={13} />} onSelect={onAgent}>
            {t("agents.startFromIssue")}
          </Item>
          <Item icon={<ExternalLink size={13} />} onSelect={() => void openExternal(issue.url)}>
            {t("issues.openOnSite")}
          </Item>
          <Separator />
          <Item icon={<Copy size={13} />} onSelect={() => onCopy(issue.url)}>
            {t("issues.copyLink")}
          </Item>
          <Item icon={<Copy size={13} />} onSelect={() => onCopy(issueRef(issue.key))}>
            {t("issues.copyNumber", { ref: issueRef(issue.key) })}
          </Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** Merge `name` into, or rebase onto it, the current branch. */
function IntegrateItems({ name, ctx }: { name: string; ctx: MenuContext }) {
  const { t } = useTranslation();
  const current = ctx.currentBranch;
  if (!current) return null;
  return (
    <>
      <Item icon={<GitMerge size={13} />} onSelect={() => void ctx.ops.merge(name, current)}>
        {t("menu.mergeInto", { name, branch: current })}
      </Item>
      <Item
        icon={<GitPullRequestArrow size={13} />}
        onSelect={() => void ctx.ops.rebase(current, name)}
      >
        {t("menu.rebaseOnto", { name, branch: current })}
      </Item>
      {ctx.interactiveRebase && (
        <Item icon={<ListRestart size={13} />} onSelect={() => ctx.interactiveRebase?.(name, name)}>
          {t("menu.interactiveRebaseOnto", { name, branch: current })}
        </Item>
      )}
    </>
  );
}

/** Cherry-picks this commit, or every selected commit when it is part of a selection. */
function CherryPickItem({ sha, ctx }: { sha: string; ctx: MenuContext }) {
  const { t } = useTranslation();
  const selected = ctx.selectedShas?.() ?? [];
  const shas = selected.length > 1 && selected.includes(sha) ? selected : [sha];
  return (
    <Item icon={<CopyPlus size={13} />} onSelect={() => void ctx.ops.cherryPick(shas)}>
      {t("menu.cherryPick", { count: shas.length, branch: ctx.currentBranch ?? "" })}
    </Item>
  );
}

function SubMenu({
  label,
  icon,
  children,
}: {
  label: ReactNode;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <Menu.Sub>
      <Menu.SubTrigger className={itemClass}>
        <span className="flex w-4 justify-center">{icon}</span>
        <span className="flex-1 truncate">{label}</span>
        <ChevronRight size={13} />
      </Menu.SubTrigger>
      <Menu.Portal>
        <Menu.SubContent className={contentClass} sideOffset={4}>
          {children}
        </Menu.SubContent>
      </Menu.Portal>
    </Menu.Sub>
  );
}

/** Context menu of a graph row: its labels (as submenus when several) and commit actions. */
export function CommitMenu({
  row,
  refs,
  ctx,
  children,
}: {
  row: GraphRow | undefined;
  refs: GraphRef[];
  ctx: MenuContext;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { ops } = ctx;
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{children}</Menu.Trigger>
      {row && (
        <Menu.Portal>
          <Menu.Content className={contentClass}>
            {refs.length === 1 && refs[0] && (
              <>
                <Menu.Label className="px-2 py-1 text-[0.846rem] text-fg-2">
                  {refs[0].short}
                </Menu.Label>
                <RefItems r={refs[0]} ctx={ctx} />
                <Separator />
              </>
            )}
            {refs.length > 1 && (
              <>
                {refs.map((r) => (
                  <SubMenu
                    key={r.name}
                    label={r.short}
                    icon={
                      r.kind === "tag" ? (
                        <Tag size={13} />
                      ) : r.kind === "stash" ? (
                        <Archive size={13} />
                      ) : (
                        <GitBranch size={13} />
                      )
                    }
                  >
                    <RefItems r={r} ctx={ctx} />
                  </SubMenu>
                ))}
                <Separator />
              </>
            )}
            {row.kind !== "stash" && (
              <>
                <Item
                  icon={<GitBranchPlus size={13} />}
                  onSelect={() => void ops.createBranch(row.sha)}
                >
                  {t("menu.branchHere")}
                </Item>
                <Item
                  icon={<FolderGit2 size={13} />}
                  onSelect={() => void ops.addWorktree({ start: row.sha })}
                >
                  {t("menu.worktreeHere")}
                </Item>
                <Item icon={<Tag size={13} />} onSelect={() => void ops.createTag(row.sha)}>
                  {t("menu.tagHere")}
                </Item>
                <Item
                  icon={<Check size={13} />}
                  onSelect={() => void ops.checkout(row.sha, "detached")}
                >
                  {t("menu.checkoutCommit")}
                </Item>
                {ctx.currentBranch && row.sha !== ctx.headSha && (
                  <Item icon={<RotateCcw size={13} />} onSelect={() => void ops.resetTo(row.sha)}>
                    {t("menu.resetHere", { branch: ctx.currentBranch })}
                  </Item>
                )}
                {ctx.currentBranch && row.kind === "commit" && row.sha !== ctx.headSha && (
                  <CherryPickItem sha={row.sha} ctx={ctx} />
                )}
                {ctx.currentBranch && row.sha !== ctx.headSha && (
                  <Item
                    icon={<GitPullRequestArrow size={13} />}
                    onSelect={() =>
                      ctx.currentBranch &&
                      void ops.rebase(ctx.currentBranch, row.sha, row.sha.slice(0, 7))
                    }
                  >
                    {t("menu.rebaseHere", { branch: ctx.currentBranch })}
                  </Item>
                )}
                {ctx.currentBranch && ctx.interactiveRebase && row.sha !== ctx.headSha && (
                  <Item
                    icon={<ListRestart size={13} />}
                    onSelect={() => ctx.interactiveRebase?.(row.sha, row.sha.slice(0, 7))}
                  >
                    {t("menu.interactiveRebaseHere", { branch: ctx.currentBranch })}
                  </Item>
                )}
                <Item
                  icon={<Undo2 size={13} />}
                  onSelect={() => void ops.revert(row.sha, row.parents.length)}
                >
                  {t("menu.revert")}
                </Item>
                {ctx.headSha && row.sha !== ctx.headSha && (
                  <Item
                    icon={<GitCompare size={13} />}
                    onSelect={() => ctx.compareWithHead(row.sha)}
                  >
                    {t("menu.compareWithHead")}
                  </Item>
                )}
                <Item icon={<FileDiff size={13} />} onSelect={() => ctx.compareWithWip(row.sha)}>
                  {t("menu.compareWithWip")}
                </Item>
                <Separator />
              </>
            )}
            <Item icon={<Copy size={13} />} onSelect={() => ops.copy(row.sha)}>
              {t("menu.copySha")}
            </Item>
            <Item icon={<Copy size={13} />} onSelect={() => ops.copy(row.summary)}>
              {t("menu.copyMessage")}
            </Item>
            {row.kind !== "stash" && ctx.remoteWebUrl && (
              <Item
                icon={<Link2 size={13} />}
                onSelect={() => ctx.remoteWebUrl && ops.copy(commitUrl(ctx.remoteWebUrl, row.sha))}
              >
                {t("menu.copyLink")}
              </Item>
            )}
            {row.kind !== "stash" && (
              <Item
                icon={<FileDown size={13} />}
                onSelect={() => void ops.savePatch(row.sha, row.summary)}
              >
                {t("menu.savePatch")}
              </Item>
            )}
            {row.kind !== "stash" && (
              <Item
                icon={<UserRound size={13} />}
                onSelect={() => ctx.filterAuthor(row.authorName)}
              >
                {t("menu.byAuthor", { name: row.authorName })}
              </Item>
            )}
          </Menu.Content>
        </Menu.Portal>
      )}
    </Menu.Root>
  );
}

/** Context menu of one label in the left panel. */
export function RefMenu({
  r,
  ctx,
  children,
}: {
  r: GraphRef;
  ctx: MenuContext;
  children: ReactNode;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{children}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className={contentClass}>
          <RefItems r={r} ctx={ctx} />
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** Context menu of a remote in the left panel. */
export function RemoteMenu({
  remote,
  ctx,
  children,
}: {
  remote: RemoteInfo;
  ctx: MenuContext;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { ops } = ctx;
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{children}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className={contentClass}>
          <Item
            icon={<CloudDownload size={13} />}
            onSelect={() => void ops.fetchRemote(remote.name)}
          >
            {t("remotes.fetch", { name: remote.name })}
          </Item>
          <Item icon={<Pencil size={13} />} onSelect={() => void ops.editRemote(remote)}>
            {t("remotes.edit")}
          </Item>
          <Item icon={<Copy size={13} />} onSelect={() => ops.copy(remote.fetchUrl)}>
            {t("remotes.copyUrl")}
          </Item>
          <Separator />
          <Item
            icon={<Trash2 size={13} />}
            danger
            onSelect={() => void ops.removeRemote(remote.name)}
          >
            {t("remotes.removeItem", { name: remote.name })}
          </Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** Context menu of a worktree in the left panel. */
export function WorktreeMenu({
  worktree: w,
  ctx,
  children,
}: {
  worktree: Worktree;
  ctx: MenuContext;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { ops } = ctx;
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{children}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className={contentClass}>
          {!w.isCurrent && !w.prunable && (
            <Item icon={<FolderOpen size={13} />} onSelect={() => ctx.openRepo(w.path)}>
              {t("worktrees.open")}
            </Item>
          )}
          <Item icon={<Copy size={13} />} onSelect={() => ops.copy(w.path)}>
            {t("worktrees.copyPath")}
          </Item>
          {!w.isMain && (
            <>
              <Separator />
              <Item
                icon={<Trash2 size={13} />}
                danger
                disabled={w.isCurrent}
                onSelect={() => void ops.removeWorktree(w.path, w.name)}
              >
                {w.prunable ? t("worktrees.prune") : t("worktrees.removeItem")}
              </Item>
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** Context menu of a submodule in the left panel. */
export function SubmoduleMenu({
  submodule: m,
  repoPath,
  ctx,
  children,
}: {
  submodule: Submodule;
  repoPath: string;
  ctx: MenuContext;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { ops } = ctx;
  const sep = repoPath.includes("\\") ? "\\" : "/";
  const full = `${repoPath}${sep}${m.path.split("/").join(sep)}`;
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{children}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className={contentClass}>
          {m.state !== "notInitialized" && (
            <Item icon={<FolderOpen size={13} />} onSelect={() => ctx.openRepo(full)}>
              {t("submodules.open")}
            </Item>
          )}
          <Item icon={<RefreshCw size={13} />} onSelect={() => void ops.updateSubmodule(m.path)}>
            {m.state === "notInitialized" ? t("submodules.init") : t("submodules.update")}
          </Item>
          <Item icon={<Copy size={13} />} onSelect={() => ops.copy(m.sha)}>
            {t("menu.copySha")}
          </Item>
          <Separator />
          <Item
            icon={<Trash2 size={13} />}
            danger
            onSelect={() => void ops.removeSubmodule(m.path)}
          >
            {t("submodules.removeItem")}
          </Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

function QuickAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tip label={label}>
      <button
        aria-label={label}
        className="flex h-7 w-7 items-center justify-center rounded-ui bg-bg-3 text-fg-1 hover:bg-bg-4 hover:text-fg-0"
        onClick={onClick}
      >
        {children}
      </button>
    </Tip>
  );
}

/** One-click actions on the commit shown in the details panel. */
export function CommitQuickActions({ row, ctx }: { row: GraphRow; ctx: MenuContext }) {
  const { t } = useTranslation();
  const { ops } = ctx;
  if (row.kind === "stash") return null;
  const isHead = row.sha === ctx.headSha;
  return (
    <div className="mt-3 flex flex-wrap gap-1" role="toolbar" aria-label={t("commit.quickActions")}>
      <QuickAction label={t("menu.branchHere")} onClick={() => void ops.createBranch(row.sha)}>
        <GitBranchPlus size={14} />
      </QuickAction>
      {!isHead && (
        <QuickAction
          label={t("menu.checkoutCommit")}
          onClick={() => void ops.checkout(row.sha, "detached")}
        >
          <Check size={14} />
        </QuickAction>
      )}
      <QuickAction label={t("menu.tagHere")} onClick={() => void ops.createTag(row.sha)}>
        <Tag size={14} />
      </QuickAction>
      {!isHead && ctx.currentBranch && (
        <QuickAction
          label={t("menu.resetHere", { branch: ctx.currentBranch })}
          onClick={() => void ops.resetTo(row.sha)}
        >
          <RotateCcw size={14} />
        </QuickAction>
      )}
      {!isHead && ctx.headSha && (
        <QuickAction label={t("menu.compareWithHead")} onClick={() => ctx.compareWithHead(row.sha)}>
          <GitCompare size={14} />
        </QuickAction>
      )}
      <QuickAction label={t("menu.compareWithWip")} onClick={() => ctx.compareWithWip(row.sha)}>
        <FileDiff size={14} />
      </QuickAction>
      {ctx.remoteWebUrl && (
        <QuickAction
          label={t("menu.copyLink")}
          onClick={() => ctx.remoteWebUrl && ops.copy(commitUrl(ctx.remoteWebUrl, row.sha))}
        >
          <Link2 size={14} />
        </QuickAction>
      )}
      <QuickAction
        label={t("menu.savePatch")}
        onClick={() => void ops.savePatch(row.sha, row.summary)}
      >
        <FileDown size={14} />
      </QuickAction>
    </div>
  );
}
