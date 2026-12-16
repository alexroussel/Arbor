import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CircleCheck,
  CircleDot,
  CircleX,
  ExternalLink,
  FileMinus,
  FilePen,
  FilePlus,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Layers,
  MessageSquare,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@arbor/ui";
import { Skeleton } from "@arbor/ui";
import { confirmDialog } from "../../components/Prompt";
import { toast } from "../../components/Toaster";
import { inputClass } from "../../components/Dialog";
import {
  getBackend,
  unwrap,
  type HostedRepo,
  type MergeMethod,
  type PullDetail,
  type PullRequest,
  type ReviewEvent,
} from "../../ipc";
import { openExternal } from "../../lib/openUrl";
import { relativeTime, useNow } from "../../lib/time";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { pullDetailKey, pullsKey } from "./usePulls";
import { mergedBase, stackOf } from "./stack";

/** What moving a stacked pull request off a merged one takes. */
export type RestackTodo = {
  restack: boolean;
  retarget: boolean;
  hasLocal: boolean;
  current: string | null;
};

type Tab = "conversation" | "commits" | "files";

/** One pull request in place of the graph: description, conversation, commits, files. */
export function PullView({
  path,
  hosted,
  number,
  onClose,
  onCheckout,
  onCleanup,
  onJump,
  onOpen,
  onRestack,
  pulls,
  localBranches,
  currentBranch,
}: {
  path: string;
  hosted: HostedRepo;
  number: number;
  /** Open and recently merged pull requests of the repository (for stacks). */
  pulls: PullRequest[];
  localBranches: string[];
  currentBranch: string | null;
  onOpen: (number: number) => void;
  onRestack: (pull: PullRequest, below: PullRequest, todo: RestackTodo) => void;
  onClose: () => void;
  onCheckout: (p: PullRequest) => void;
  /** Deletes the merged branch, locally and on the remote. */
  onCleanup: (p: PullRequest) => void;
  /** Selects a commit in the graph. */
  onJump: (sha: string) => void;
}) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const [tab, setTab] = useState<Tab>("conversation");
  const detail = useQuery({
    queryKey: pullDetailKey(path, number),
    queryFn: async () =>
      unwrap(await (await getBackend()).commands.pullRequestDetail(path, number)),
    staleTime: 30_000,
    retry: false,
  });
  const d = detail.data;

  return (
    <div className="flex h-full flex-col bg-bg-1" aria-label={t("pulls.view")}>
      <header className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-[var(--border)] px-4 py-3">
        <div className="min-w-[16rem] flex-1">
          <h2 className="flex items-center gap-2 text-[1.154rem] font-semibold text-fg-0">
            {d && <StateIcon pull={d.pull} />}
            <span className="truncate">{d ? d.pull.title : t("pulls.number", { number })}</span>
            <span className="shrink-0 font-normal text-fg-3">#{number}</span>
          </h2>
          {d && (
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-fg-2">
              <StateBadge pull={d.pull} />
              <span>
                {t(d.pull.state === "merged" ? "pulls.mergedCommits" : "pulls.wantsToMerge", {
                  author: d.pull.author ?? t("pulls.ghost"),
                  count: d.totalCommits,
                })}
              </span>
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <code className="rounded-[4px] bg-bg-3 px-1.5 font-mono text-[0.885rem] text-fg-1">
                  {d.pull.headFork ? `${d.pull.headFork}:` : ""}
                  {d.pull.headBranch}
                </code>
                →
                <code className="rounded-[4px] bg-bg-3 px-1.5 font-mono text-[0.885rem] text-fg-1">
                  {d.pull.baseBranch}
                </code>
              </span>
              <span className="whitespace-nowrap">
                <span className="text-success">+{d.additions}</span>{" "}
                <span className="text-danger">−{d.deletions}</span>
              </span>
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {d && d.pull.state === "open" && (
            <Button size="sm" onClick={() => onCheckout(d.pull)}>
              <Check size={13} />
              {t("pulls.checkoutShort")}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void openExternal(d?.pull.url ?? `${hosted.webUrl}/pull/${number}`)}
          >
            <ExternalLink size={13} />
            {t("pulls.openOnSite")}
          </Button>
          <button
            onClick={onClose}
            aria-label={t("pulls.closeView")}
            title={t("pulls.closeView")}
            className="flex h-7 w-7 items-center justify-center rounded-[4px] text-fg-2 hover:bg-bg-3 hover:text-fg-0"
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {d && (
        <nav className="flex gap-1 border-b border-[var(--border)] px-3" role="tablist">
          {(
            [
              ["conversation", t("pulls.conversation"), d.comments.length],
              ["commits", t("pulls.commits"), d.totalCommits],
              ["files", t("pulls.files"), d.totalFiles],
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`-mb-px flex h-8 items-center gap-1.5 border-b-2 px-2 ${
                tab === id
                  ? "border-accent text-fg-0"
                  : "border-transparent text-fg-2 hover:text-fg-0"
              }`}
            >
              {label}
              <span className="rounded-full bg-bg-3 px-1.5 text-[0.846rem] tabular-nums">
                {count}
              </span>
            </button>
          ))}
        </nav>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {detail.isPending ? (
          <div className="space-y-3 p-4">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-24" />
          </div>
        ) : detail.isError ? (
          <div className="p-4 text-danger">{errorMessage(detail.error)}</div>
        ) : d && tab === "conversation" ? (
          <Conversation
            path={path}
            d={d}
            onCleanup={onCleanup}
            stack={
              <Stack
                path={path}
                remote={hosted.remote}
                pull={d.pull}
                pulls={pulls}
                localBranches={localBranches}
                currentBranch={currentBranch}
                onOpen={onOpen}
                onRestack={onRestack}
              />
            }
          />
        ) : d && tab === "commits" ? (
          <Commits d={d} onJump={onJump} />
        ) : d ? (
          <Files d={d} />
        ) : null}
      </div>
    </div>
  );
}

function StateIcon({ pull }: { pull: PullRequest }) {
  if (pull.state === "merged") return <GitMerge size={16} className="shrink-0 text-[#a371f7]" />;
  if (pull.state === "closed")
    return <GitPullRequestClosed size={16} className="shrink-0 text-danger" />;
  if (pull.draft) return <GitPullRequestDraft size={16} className="shrink-0 text-fg-3" />;
  return <GitPullRequest size={16} className="shrink-0 text-success" />;
}

function StateBadge({ pull }: { pull: PullRequest }) {
  const { t } = useTranslation();
  const [label, color] =
    pull.state === "merged"
      ? [t("pulls.stateMerged"), "bg-[#a371f7] text-white"]
      : pull.state === "closed"
        ? [t("pulls.stateClosed"), "bg-danger text-white"]
        : pull.draft
          ? [t("pulls.isDraft"), "bg-bg-4 text-fg-1"]
          : [t("pulls.stateOpen"), "bg-success text-bg-0"];
  return (
    <span className={`rounded-full px-2 py-px text-[0.846rem] font-medium ${color}`}>{label}</span>
  );
}

function When({ date }: { date: string }) {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const ms = Date.parse(date);
  if (Number.isNaN(ms)) return null;
  return (
    <time dateTime={date} title={new Date(ms).toLocaleString(i18n.language)}>
      {relativeTime(t, ms, now, i18n.language)}
    </time>
  );
}

function Conversation({
  path,
  d,
  onCleanup,
  stack,
}: {
  path: string;
  d: PullDetail;
  onCleanup: (p: PullRequest) => void;
  stack: React.ReactNode;
}) {
  const { t } = useTranslation();
  const p = d.pull;
  return (
    <div className="mx-auto max-w-[860px] space-y-3 p-4">
      {stack}
      <Entry author={p.author} date={d.createdAt} label={t("pulls.opened")}>
        {d.body.trim() ? d.body : <span className="text-fg-3 italic">{t("pulls.noBody")}</span>}
      </Entry>
      {(p.labels.length > 0 || p.reviewers.length > 0 || p.checks) && (
        <div className="flex flex-wrap items-center gap-1.5 text-[0.923rem]">
          {p.checks && <ChecksPill pull={p} />}
          {p.reviewers.map((r) => (
            <span
              key={r.name}
              className="rounded-full bg-bg-3 px-2 py-px text-fg-1"
              title={t(`pulls.review.${r.state}`)}
            >
              {r.name}{" "}
              <span
                className={
                  r.state === "approved"
                    ? "text-success"
                    : r.state === "changesRequested"
                      ? "text-danger"
                      : "text-fg-3"
                }
              >
                · {t(`pulls.review.${r.state}`)}
              </span>
            </span>
          ))}
          {p.labels.map((l) => (
            <span
              key={l.name}
              className="rounded-full px-2 py-px text-fg-0"
              style={{ boxShadow: `inset 0 0 0 1px #${l.color}`, background: `#${l.color}33` }}
            >
              {l.name}
            </span>
          ))}
        </div>
      )}
      {d.comments.map((c, i) => (
        <Entry
          key={i}
          author={c.author}
          date={c.date}
          label={c.review ? t(`pulls.reviewed.${c.review}`) : t("pulls.commented")}
          tone={c.review}
        >
          {c.body.trim() ? c.body : null}
        </Entry>
      ))}
      {p.state === "open" ? (
        <>
          <Composer path={path} d={d} />
          <MergeBox path={path} d={d} onCleanup={onCleanup} />
        </>
      ) : p.state === "merged" ? (
        <div className="flex items-center gap-3 rounded-ui bg-bg-2 p-3">
          <GitMerge size={18} className="shrink-0 text-[#a371f7]" />
          <p className="flex-1 text-fg-1">{t("pulls.mergedHint")}</p>
          <Button size="sm" onClick={() => onCleanup(p)}>
            <Trash2 size={13} />
            {t("pulls.cleanup")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function ChecksPill({ pull }: { pull: PullRequest }) {
  const { t } = useTranslation();
  if (!pull.checks) return null;
  const [Icon, color] =
    pull.checks === "success"
      ? [CircleCheck, "text-success"]
      : pull.checks === "failure"
        ? [CircleX, "text-danger"]
        : [CircleDot, "text-warning"];
  return (
    <span className="flex items-center gap-1 rounded-full bg-bg-3 px-2 py-px text-fg-1">
      <Icon size={12} className={color} />
      {t(`pulls.checks.${pull.checks}`)}
    </span>
  );
}

function Entry({
  author,
  date,
  label,
  tone,
  children,
}: {
  author: string | null;
  date: string;
  label: string;
  tone?: PullDetail["comments"][number]["review"];
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const ring =
    tone === "approved"
      ? "ring-success/50"
      : tone === "changesRequested"
        ? "ring-danger/50"
        : "ring-[var(--border)]";
  return (
    <article className={`rounded-ui bg-bg-2 ring-1 ${ring}`}>
      <header className="flex items-center gap-1.5 px-3 py-1.5 text-fg-2">
        <MessageSquare size={12} />
        <span className="font-medium text-fg-0">{author ?? t("pulls.ghost")}</span>
        <span>{label}</span>
        <span className="text-fg-3">·</span>
        <When date={date} />
      </header>
      {children && (
        <div className="border-t border-[var(--border)] px-3 py-2 break-words whitespace-pre-wrap text-fg-1">
          {children}
        </div>
      )}
    </article>
  );
}

function Composer({ path, d }: { path: string; d: PullDetail }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const [body, setBody] = useState("");
  const send = useMutation({
    mutationFn: async (event: ReviewEvent | "plain") => {
      const c = (await getBackend()).commands;
      return unwrap(
        event === "plain"
          ? await c.commentPullRequest(path, d.pull.number, body)
          : await c.reviewPullRequest(path, d.pull.number, event, body),
      );
    },
    onSuccess: (_, event) => {
      setBody("");
      toast.success(
        event === "approve"
          ? t("pulls.approvedToast", { number: d.pull.number })
          : event === "requestChanges"
            ? t("pulls.changesRequestedToast", { number: d.pull.number })
            : t("pulls.commentedToast"),
      );
      void qc.invalidateQueries({ queryKey: pullDetailKey(path, d.pull.number) });
      void qc.invalidateQueries({ queryKey: pullsKey(path) });
    },
    onError: (e) => toast.error(errorMessage(e), fixFor(e)),
  });
  const empty = !body.trim();
  return (
    <div className="space-y-2 rounded-ui bg-bg-2 p-3">
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder={t("pulls.commentHint")}
        aria-label={t("pulls.comment")}
        rows={3}
        className={`${inputClass} h-auto resize-y py-1.5`}
      />
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={empty || send.isPending}
          onClick={() => send.mutate("plain")}
        >
          {t("pulls.comment")}
        </Button>
        <Button
          size="sm"
          disabled={empty || send.isPending || d.viewerIsAuthor}
          title={d.viewerIsAuthor ? t("pulls.ownPull") : undefined}
          onClick={() => send.mutate("requestChanges")}
        >
          {t("pulls.requestChanges")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={send.isPending || d.viewerIsAuthor}
          title={d.viewerIsAuthor ? t("pulls.ownPull") : undefined}
          onClick={() => send.mutate("approve")}
        >
          <Check size={13} />
          {t("pulls.approve")}
        </Button>
      </div>
    </div>
  );
}

const METHOD_ICON = { merge: GitMerge, squash: GitCommitHorizontal, rebase: GitPullRequest };

function MergeBox({
  path,
  d,
  onCleanup,
}: {
  path: string;
  d: PullDetail;
  onCleanup: (p: PullRequest) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const [picked, setPicked] = useState<MergeMethod | null>(null);
  const method = picked ?? d.mergeMethods[0] ?? null;
  const p = d.pull;
  const merge = useMutation({
    mutationFn: async (m: MergeMethod) =>
      unwrap(await (await getBackend()).commands.mergePullRequest(path, p.number, m, p.headSha)),
    onSuccess: () => {
      toast.success(t("pulls.mergedToast", { number: p.number }), {
        label: t("pulls.cleanup"),
        run: () => onCleanup({ ...p, state: "merged" }),
      });
      void qc.invalidateQueries({ queryKey: pullDetailKey(path, p.number) });
      void qc.invalidateQueries({ queryKey: pullsKey(path) });
    },
    onError: (e) => {
      toast.error(errorMessage(e), fixFor(e));
      void qc.invalidateQueries({ queryKey: pullDetailKey(path, p.number) });
    },
  });
  const blocker = p.draft
    ? t("pulls.blockedDraft")
    : d.mergeable === false
      ? t("pulls.blockedConflicts")
      : d.mergeMethods.length === 0
        ? t("pulls.blockedNoMethod")
        : null;
  const run = async () => {
    if (!method) return;
    const ok = await confirmDialog({
      title: t(`pulls.mergeTitle.${method}`, { number: p.number }),
      body: t("pulls.mergeBody", { head: p.headBranch, base: p.baseBranch }),
      confirm: t(`pulls.mergeAction.${method}`),
    });
    if (ok) merge.mutate(method);
  };
  return (
    <div className="space-y-2 rounded-ui bg-bg-2 p-3">
      <div className="flex items-center gap-2">
        <GitMerge size={16} className={blocker ? "text-fg-3" : "text-success"} />
        <p className="flex-1 font-medium text-fg-0">
          {blocker ?? (d.mergeable === null ? t("pulls.mergeChecking") : t("pulls.mergeReady"))}
        </p>
      </div>
      {!blocker && (
        <div className="flex flex-wrap items-center gap-2">
          <div role="radiogroup" aria-label={t("pulls.mergeMethod")} className="flex gap-1">
            {d.mergeMethods.map((m) => {
              const Icon = METHOD_ICON[m];
              return (
                <button
                  key={m}
                  role="radio"
                  aria-checked={method === m}
                  onClick={() => setPicked(m)}
                  className={`flex h-7 items-center gap-1.5 rounded-[4px] px-2 ${
                    method === m ? "bg-bg-4 text-fg-0" : "text-fg-2 hover:bg-bg-3 hover:text-fg-0"
                  }`}
                >
                  <Icon size={13} />
                  {t(`pulls.method.${m}`)}
                </button>
              );
            })}
          </div>
          <span className="flex-1" />
          <Button
            size="sm"
            variant="primary"
            disabled={!method || merge.isPending}
            onClick={() => void run()}
          >
            <GitMerge size={13} />
            {method ? t(`pulls.mergeAction.${method}`) : t("pulls.merge")}
          </Button>
        </div>
      )}
    </div>
  );
}

function Commits({ d, onJump }: { d: PullDetail; onJump: (sha: string) => void }) {
  const { t } = useTranslation();
  return (
    <div className="p-2">
      {d.commits.map((c) => (
        <button
          key={c.sha}
          onClick={() => onJump(c.sha)}
          title={t("pulls.showInGraph")}
          className="flex h-7 w-full items-center gap-2 rounded-[4px] px-2 text-left hover:bg-bg-3"
        >
          <GitCommitHorizontal size={13} className="shrink-0 text-fg-3" />
          <span className="min-w-0 flex-1 truncate text-fg-0">{c.summary}</span>
          <span className="shrink-0 text-fg-2">{c.author}</span>
          <span className="w-28 shrink-0 text-right whitespace-nowrap text-fg-3">
            <When date={c.date} />
          </span>
          <code className="shrink-0 font-mono text-[0.846rem] text-fg-3">{c.sha.slice(0, 7)}</code>
        </button>
      ))}
      {d.totalCommits > d.commits.length && (
        <p className="px-2 py-1 text-fg-3">
          {t("pulls.moreOnSite", { count: d.totalCommits - d.commits.length })}
        </p>
      )}
    </div>
  );
}

const FILE_ICON: Record<string, [typeof FilePlus, string]> = {
  added: [FilePlus, "text-success"],
  deleted: [FileMinus, "text-danger"],
};

function Files({ d }: { d: PullDetail }) {
  const { t } = useTranslation();
  return (
    <div className="p-2">
      {d.files.map((f) => {
        const [Icon, color] = FILE_ICON[f.change] ?? [FilePen, "text-warning"];
        return (
          <div
            key={f.path}
            className="flex h-7 items-center gap-2 rounded-[4px] px-2"
            title={f.path}
          >
            <Icon size={13} className={`shrink-0 ${color}`} />
            <span className="min-w-0 flex-1 truncate font-mono text-[0.885rem] text-fg-0">
              {f.path}
            </span>
            <span className="shrink-0 text-success tabular-nums">+{f.additions}</span>
            <span className="w-12 shrink-0 text-danger tabular-nums">−{f.deletions}</span>
          </div>
        );
      })}
      {d.totalFiles > d.files.length && (
        <p className="px-2 py-1 text-fg-3">
          {t("pulls.moreOnSite", { count: d.totalFiles - d.files.length })}
        </p>
      )}
    </div>
  );
}

/**
 * The stack this pull request belongs to, and the way off a merged pull request below it:
 * restack on the base that one merged into, push, retarget.
 */
function Stack({
  path,
  remote,
  pull,
  pulls,
  localBranches,
  currentBranch,
  onOpen,
  onRestack,
}: {
  path: string;
  remote: string;
  pull: PullRequest;
  pulls: PullRequest[];
  localBranches: string[];
  currentBranch: string | null;
  onOpen: (number: number) => void;
  onRestack: (pull: PullRequest, below: PullRequest, todo: RestackTodo) => void;
}) {
  const { t } = useTranslation();
  const isOpen = pull.state === "open" && !pull.headFork;
  const hasLocal = isOpen && localBranches.includes(pull.headBranch);
  const merged = pulls.filter((p) => p.state === "merged" && !p.headFork);
  const candidates: [number, string, string][] = merged.map((m) => [
    m.number,
    m.headSha,
    `refs/remotes/${remote}/${m.baseBranch}`,
  ]);
  const stale = useQuery({
    queryKey: ["stale-stack", path, pull.headBranch, candidates],
    queryFn: async () =>
      unwrap(await (await getBackend()).commands.staleStackBase(path, pull.headBranch, candidates)),
    enabled: hasLocal && candidates.length > 0,
    staleTime: 30_000,
  });
  const staleBelow = hasLocal ? (merged.find((m) => m.number === stale.data) ?? null) : null;
  const retargetBelow = isOpen ? mergedBase(pulls, pull) : null;
  const below = staleBelow ?? retargetBelow;
  const entries = stackOf(
    pulls.map((p) => (p.number === pull.number ? pull : p)),
    pull,
  );
  if (entries.length === 0 && !below) return null;
  return (
    <div className="space-y-2 rounded-ui bg-bg-2 p-3">
      {entries.length > 0 && (
        <>
          <p className="flex items-center gap-1.5 font-medium text-fg-1">
            <Layers size={14} className="text-accent" />
            {t("pulls.stack", { count: entries.length })}
          </p>
          <ol className="space-y-0.5">
            {[...entries].reverse().map(({ pull: p, depth }) => (
              <li key={p.number} style={{ paddingLeft: depth * 12 }}>
                <button
                  onClick={() => onOpen(p.number)}
                  aria-current={p.number === pull.number || undefined}
                  className={`flex w-full min-w-0 items-center gap-1.5 rounded-[4px] px-1.5 py-0.5 text-left hover:bg-bg-3 ${
                    p.number === pull.number ? "bg-bg-3 font-medium text-fg-0" : "text-fg-1"
                  }`}
                >
                  <StateIcon pull={p} />
                  <span className="text-fg-3">#{p.number}</span>
                  <span className="min-w-0 flex-1 truncate">{p.title}</span>
                  <code className="shrink-0 font-mono text-[0.846rem] text-fg-3">
                    {p.headBranch} → {p.baseBranch}
                  </code>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
      {below && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-ui bg-[color-mix(in_srgb,#a371f7_14%,transparent)] px-3 py-2">
          <GitMerge size={16} className="shrink-0 text-[#a371f7]" />
          <p className="min-w-[14rem] flex-1 text-fg-1">
            {t(staleBelow ? "pulls.belowMergedRestack" : "pulls.belowMergedRetarget", {
              number: below.number,
              base: below.baseBranch,
              branch: pull.headBranch,
            })}
          </p>
          <Button
            size="sm"
            variant="primary"
            onClick={() =>
              onRestack(pull, below, {
                restack: !!staleBelow,
                retarget: pull.baseBranch !== below.baseBranch,
                hasLocal,
                current: currentBranch,
              })
            }
          >
            <Layers size={13} />
            {t(staleBelow ? "pulls.restackOn" : "pulls.retargetOn", { base: below.baseBranch })}
          </Button>
        </div>
      )}
    </div>
  );
}
