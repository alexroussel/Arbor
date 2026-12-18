import { rowGridProps } from "../../lib/rowNav";
import { command, learn } from "../learning/lessons";
import { copyText } from "../../lib/clipboard";
import { HookOutput } from "../hooks/HookOutput";
import { hookText, useHookOutput } from "../hooks/store";
import { SignatureBadge } from "../signing/SignatureBadge";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Copy,
  GitCommitHorizontal,
  Layers,
  List,
  ListTree,
  Loader2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Button, Skeleton, laneColor } from "@arbor/ui";
import {
  IpcFailure,
  getBackend,
  unwrap,
  type DiffTarget,
  type FileChange,
  type GraphRow,
  type WorkingStatus,
} from "../../ipc";
import { useQuery } from "@tanstack/react-query";
import { useUi } from "../../app/store";
import { Tip } from "../../components/Tip";
import { toast } from "../../components/Toaster";
import { renderMarkdown } from "../../lib/markdown";
import { formatKeys } from "../../lib/keys";
import { initials } from "../graph/drawGraph";
import { OverlapBanner } from "../team/OverlapBanner";
import { FileRow, FileTree } from "./FileList";
import { useCommitDetails, useLfsStatus, useStaging, useWorkingStatus } from "./useRepoData";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { useDrafts } from "./drafts";
import type { DiffFile } from "../diff/DiffView";
import { FileMenu } from "./FileMenu";
import { CoAuthors } from "./CoAuthors";
import { useComposer } from "../compose/store";
import { useRepoOps } from "./useRepoOps";
import { useAiCommitMessage } from "../ai/useAiCommitMessage";
import { AiExplanation } from "../ai/AiExplanation";

const SUMMARY_SOFT_LIMIT = 72;

function IconButton({
  label,
  onClick,
  children,
  danger,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  danger?: boolean;
}) {
  return (
    <Tip label={label}>
      <button
        aria-label={label}
        className={`flex h-5 w-5 items-center justify-center rounded-[4px] text-fg-1 hover:bg-bg-4 ${
          danger ? "hover:text-danger" : "hover:text-fg-0"
        }`}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
      >
        {children}
      </button>
    </Tip>
  );
}

/** Switches every file list between flat paths and a folder tree. */
function FileViewToggle() {
  const { t } = useTranslation();
  const view = useUi((s) => s.fileView);
  const setView = useUi((s) => s.setFileView);
  return view === "tree" ? (
    <IconButton label={t("staging.viewAsPaths")} onClick={() => setView("path")}>
      <List size={14} />
    </IconButton>
  ) : (
    <IconButton label={t("staging.viewAsTree")} onClick={() => setView("tree")}>
      <ListTree size={14} />
    </IconButton>
  );
}

/** A list of files, flat or as a tree depending on the chosen view. */
function Files<T extends { path: string }>({
  items,
  render,
  folderActions,
  repo,
}: {
  items: readonly T[];
  /** `depth` is undefined in the flat view. */
  render: (item: T, depth?: number) => React.ReactNode;
  folderActions?: (items: T[]) => React.ReactNode;
  repo?: string;
}) {
  const view = useUi((s) => s.fileView);
  return view === "tree" ? (
    <FileTree items={items} renderFile={render} folderActions={folderActions} repo={repo} />
  ) : (
    <>{items.map((item) => render(item))}</>
  );
}

function SectionHeader({
  title,
  count,
  action,
}: {
  title: string;
  count: number;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-[0.846rem] font-semibold uppercase tracking-wide text-fg-2">
      <span className="flex-1">
        {title} <span className="ml-1 rounded-full bg-bg-3 px-1.5 tabular-nums">{count}</span>
      </span>
      {action}
    </div>
  );
}

/** WIP mode: staging lists and the commit form. */

/** Hooks that run during `git commit` and can stop it. */
const COMMIT_HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg"];
export function WipPanel({
  path,
  status,
  onOpenFile,
  openPath,
}: {
  path: string;
  status: WorkingStatus;
  onOpenFile: (file: DiffFile) => void;
  openPath: string | null;
}) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const { stage, unstage, stageAll, unstageAll, discard, commit } = useStaging(path);
  const [focused, setFocused] = useState<{ list: "staged" | "unstaged"; path: string } | null>(
    null,
  );
  const draftKey = `${path}::${status.branch ?? "HEAD"}`;
  const draft = useDrafts((s) => s.drafts[draftKey]) ?? { summary: "", description: "" };
  const setDraft = useDrafts((s) => s.setDraft);
  const [amend, setAmend] = useState(false);
  const [skipHooks, setSkipHooks] = useState(false);
  const signing = useQuery({
    queryKey: ["signing-config", path],
    queryFn: async () => unwrap(await (await getBackend()).commands.signingConfig(path)),
  });
  /** The user's choice for this commit; `null` follows git's `commit.gpgsign`. */
  const hooks = useQuery({
    queryKey: ["hooks", path],
    queryFn: async () => unwrap(await (await getBackend()).commands.listHooks(path)),
  });
  const showHooks = useHookOutput((s) => s.show);
  const clearHooks = useHookOutput((s) => s.clear);
  const [signChoice, setSignChoice] = useState<boolean | null>(null);
  const sign = signChoice ?? signing.data?.signCommits ?? false;
  const setSign = (v: boolean) => setSignChoice(v);
  const [coAuthors, setCoAuthors] = useState<string[]>([]);
  const [showCoAuthors, setShowCoAuthors] = useState(false);
  const pushAfterCommit = useUi((s) => s.pushAfterCommit);
  const setPushAfterCommit = useUi((s) => s.setPushAfterCommit);
  const ops = useRepoOps(path);
  const lfs = useLfsStatus(path);
  const summaryRef = useRef<HTMLInputElement>(null);
  const ai = useAiCommitMessage(path, draftKey, amend);

  const fail = (e: unknown) => toast.error(errorMessage(e), fixFor(e));

  /** Amending starts from the last commit's message when nothing is typed yet; turning it
   * off again clears that message if it was not edited. */
  const [prefilled, setPrefilled] = useState<{ summary: string; description: string } | null>(null);
  const toggleAmend = (on: boolean) => {
    setAmend(on);
    if (!on) {
      if (
        prefilled &&
        prefilled.summary === draft.summary &&
        prefilled.description === draft.description
      )
        setDraft(draftKey, null);
      setPrefilled(null);
      return;
    }
    const head = status.head;
    if (!head || draft.summary.trim() || draft.description.trim()) return;
    void (async () => {
      const details = await (await getBackend()).commands.commitDetails(path, head);
      if (details.status !== "ok") return;
      const [summary = "", ...rest] = details.data.message.split("\n");
      const message = { summary, description: rest.join("\n").trim() };
      setPrefilled(message);
      setDraft(draftKey, message);
    })();
  };
  const total = status.staged.length + status.unstaged.length + status.conflicted.length;
  const canCommit = (status.staged.length > 0 || amend) && draft.summary.trim().length > 0;

  const submit = () => {
    if (!canCommit || commit.isPending) return;
    commit.mutate(
      {
        summary: draft.summary,
        description: draft.description || null,
        amend,
        sign: signChoice,
        skipHooks,
        coAuthors,
      },
      {
        onSuccess: ({ sha, hookOutput }) => {
          toast.success(t("commit.done", { sha: sha.slice(0, 7) }));
          learn(amend ? "amend" : "commit", command.commit(draft.summary, amend));
          if (hookOutput) showHooks(path, { op: "commit", output: hookOutput, failed: false });
          else clearHooks(path);
          setDraft(draftKey, null);
          setAmend(false);
          setCoAuthors([]);
          setShowCoAuthors(false);
          // A detached HEAD has no branch to push.
          if (pushAfterCommit && status.branch)
            void ops.push({ hasUpstream: !!status.upstream, branch: status.branch });
        },
        onError: (e) => {
          // A hook that stops the commit gets its output shown in full, not in a toast.
          if (
            !skipHooks &&
            e instanceof IpcFailure &&
            e.code === "git_failed" &&
            hooks.data?.some((h) => COMMIT_HOOKS.includes(h))
          )
            showHooks(path, { op: "commit", output: hookText(e.message), failed: true });
          else fail(e);
        },
      },
    );
  };

  // S / U on the focused file (outside text fields).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!focused) return;
      if (e.key.toLowerCase() === "s" && focused.list === "unstaged")
        stage.mutate([focused.path], { onError: fail });
      if (e.key.toLowerCase() === "u" && focused.list === "staged")
        unstage.mutate([focused.path], { onError: fail });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const row = (f: FileChange, list: "staged" | "unstaged", depth?: number) => (
    <FileMenu
      key={`${list}:${f.path}`}
      repo={path}
      path={f.path}
      exists={f.status !== "deleted"}
      diff={{ oldPath: f.oldPath, target: { kind: list } }}
      untracked={f.status === "untracked"}
      lfsTrack={
        lfs.data?.ready && f.status !== "deleted"
          ? (pattern) => void ops.lfsTrack(pattern)
          : undefined
      }
      lfsTracked={lfs.data?.patterns.map((p) => p.pattern)}
    >
      <FileRow
        path={f.path}
        oldPath={f.oldPath}
        status={f.status}
        depth={depth}
        selected={
          (focused?.list === list && focused.path === f.path) || openPath === `${list}:${f.path}`
        }
        onClick={() => {
          setFocused({ list, path: f.path });
          onOpenFile({
            path: f.path,
            oldPath: f.oldPath,
            status: f.status,
            target: { kind: list },
          });
        }}
        actions={
          list === "unstaged" ? (
            <>
              <IconButton
                label={t("staging.discardFile")}
                danger
                onClick={() =>
                  discard.mutate([f.path], {
                    onSuccess: () => toast.success(t("staging.discarded")),
                    onError: fail,
                  })
                }
              >
                <Trash2 size={13} />
              </IconButton>
              <IconButton
                label={t("staging.stageFile")}
                onClick={() => stage.mutate([f.path], { onError: fail })}
              >
                <ArrowDownToLine size={13} />
              </IconButton>
            </>
          ) : (
            <IconButton
              label={t("staging.unstageFile")}
              onClick={() => unstage.mutate([f.path], { onError: fail })}
            >
              <ArrowUpFromLine size={13} />
            </IconButton>
          )
        }
      />
    </FileMenu>
  );

  const over = draft.summary.length - SUMMARY_SOFT_LIMIT;

  return (
    // When the panel is too short (high zoom, small window), it scrolls as a whole instead of
    // letting the file lists run under the commit form.
    <div className="flex h-full flex-col overflow-y-auto" data-testid="wip-panel">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <GitCommitHorizontal size={15} className="text-fg-2" />
        <span className="flex-1 truncate font-medium">
          {t("staging.changes", { count: total })}{" "}
          <span className="text-fg-2">
            {t("staging.onBranch", { branch: status.branch ?? "HEAD" })}
          </span>
        </span>
        {total > 0 && status.conflicted.length === 0 && (
          <Button
            size="sm"
            variant="ghost"
            title={t("compose.open")}
            aria-label={t("compose.open")}
            data-testid="open-composer"
            onClick={() => useComposer.getState().show(path)}
          >
            <Layers size={14} />
          </Button>
        )}
        <FileViewToggle />
      </div>
      <OverlapBanner path={path} status={status} />
      {/* Never shorter than its two headers (h-8) and two lists (min-h-12). */}
      <div className="flex min-h-40 flex-1 flex-col">
        <SectionHeader
          title={t("staging.unstaged")}
          count={status.unstaged.length + status.conflicted.length}
          action={
            status.unstaged.length > 0 && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => stageAll.mutate(undefined, { onError: fail })}
              >
                {t("staging.stageAll")}
              </Button>
            )
          }
        />
        <div
          {...rowGridProps(t("staging.unstaged"))}
          className="min-h-12 flex-1 overflow-y-auto px-1.5"
        >
          {status.conflicted.map((f) => (
            <FileMenu key={`c:${f.path}`} repo={path} path={f.path}>
              <FileRow
                path={f.path}
                status="conflicted"
                selected={openPath === `unstaged:${f.path}`}
                onClick={() =>
                  onOpenFile({
                    path: f.path,
                    oldPath: null,
                    status: "conflicted",
                    target: { kind: "unstaged" },
                  })
                }
              />
            </FileMenu>
          ))}
          <Files
            repo={path}
            items={status.unstaged}
            render={(f, depth) => row(f, "unstaged", depth)}
            folderActions={(files) => (
              <IconButton
                label={t("staging.stageFolder")}
                onClick={() =>
                  stage.mutate(
                    files.map((f) => f.path),
                    { onError: fail },
                  )
                }
              >
                <ArrowDownToLine size={13} />
              </IconButton>
            )}
          />
          {status.unstaged.length === 0 && status.conflicted.length === 0 && (
            <p className="px-2 py-1.5 text-fg-3">{t("staging.noUnstaged")}</p>
          )}
        </div>
        <SectionHeader
          title={t("staging.staged")}
          count={status.staged.length}
          action={
            status.staged.length > 0 && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => unstageAll.mutate(undefined, { onError: fail })}
              >
                {t("staging.unstageAll")}
              </Button>
            )
          }
        />
        <div
          {...rowGridProps(t("staging.staged"))}
          className="min-h-12 flex-1 overflow-y-auto px-1.5"
        >
          <Files
            repo={path}
            items={status.staged}
            render={(f, depth) => row(f, "staged", depth)}
            folderActions={(files) => (
              <IconButton
                label={t("staging.unstageFolder")}
                onClick={() =>
                  unstage.mutate(
                    files.map((f) => f.path),
                    { onError: fail },
                  )
                }
              >
                <ArrowUpFromLine size={13} />
              </IconButton>
            )}
          />
          {status.staged.length === 0 && (
            <p className="px-2 py-1.5 text-fg-3">{t("staging.noStaged")}</p>
          )}
        </div>
      </div>
      <HookOutput repo={path} />
      <form
        className="shrink-0 border-t border-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submit();
          }
        }}
      >
        <div className="mb-1.5 flex items-baseline justify-between text-[0.846rem] font-semibold uppercase tracking-wide text-fg-2">
          <label htmlFor="commit-summary">{t("commit.message")}</label>
          {ai.available &&
            (ai.running ? (
              <button
                type="button"
                onClick={ai.stop}
                className="ml-auto mr-2 flex items-center gap-1 rounded-ui px-1.5 font-normal normal-case tracking-normal text-accent hover:bg-bg-3"
              >
                <Loader2 size={12} className="animate-spin" />
                {t("ai.commitStop")}
              </button>
            ) : (
              <Tip label={t("ai.commitHint", { model: ai.model })} side="top">
                <button
                  type="button"
                  onClick={ai.generate}
                  disabled={status.staged.length === 0 && !amend}
                  data-testid="ai-commit-message"
                  className="ml-auto mr-2 flex items-center gap-1 rounded-ui px-1.5 font-normal normal-case tracking-normal text-fg-1 hover:bg-bg-3 hover:text-fg-0 disabled:pointer-events-none disabled:opacity-40"
                >
                  <Sparkles size={12} />
                  {t("ai.commitWrite")}
                </button>
              </Tip>
            ))}
          <span className={`tabular-nums normal-case ${over > 0 ? "text-warning" : "text-fg-3"}`}>
            {over > 0
              ? t("commit.tooLong", { count: over })
              : SUMMARY_SOFT_LIMIT - draft.summary.length}
          </span>
        </div>
        <input
          id="commit-summary"
          ref={summaryRef}
          value={draft.summary}
          readOnly={ai.running}
          onChange={(e) => setDraft(draftKey, { ...draft, summary: e.target.value })}
          placeholder={t("commit.summary")}
          className="h-8 w-full rounded-ui bg-bg-2 px-2.5 text-fg-0 outline-none placeholder:text-fg-3 focus:ring-1 focus:ring-focus"
        />
        <textarea
          value={draft.description}
          readOnly={ai.running}
          onChange={(e) => setDraft(draftKey, { ...draft, description: e.target.value })}
          placeholder={t("commit.description")}
          rows={3}
          className="mt-1.5 w-full resize-none rounded-ui bg-bg-2 px-2.5 py-1.5 text-fg-0 outline-none placeholder:text-fg-3 focus:ring-1 focus:ring-focus"
        />
        {(showCoAuthors || coAuthors.length > 0) && (
          <CoAuthors path={path} value={coAuthors} onChange={setCoAuthors} />
        )}
        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-fg-1">
          {(
            [
              ["amend", amend, toggleAmend],
              ["skipHooks", skipHooks, setSkipHooks],
              ["sign", sign, setSign],
              ["pushAfterCommit", pushAfterCommit, setPushAfterCommit],
              ["coAuthors", showCoAuthors || coAuthors.length > 0, setShowCoAuthors],
            ] as const
          ).map(([key, value, set]) => (
            <label key={key} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={value}
                onChange={(e) => set(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              {t(`commit.${key}`)}
            </label>
          ))}
        </div>
        <Tip label={formatKeys("$mod+Enter")} side="top">
          <Button
            type="submit"
            className="mt-2.5 w-full justify-center"
            disabled={!canCommit || commit.isPending || ai.running}
          >
            <Check size={14} />
            {amend
              ? t("commit.amendSubmit")
              : t("commit.submit", { branch: status.branch ?? "HEAD" })}
          </Button>
        </Tip>
      </form>
    </div>
  );
}

/** Commit mode: metadata, message and changed files of one commit. */
export function CommitInfoPanel({
  path,
  row,
  onJump,
  onClose,
  onOpenFile,
  openPath,
  actions,
}: {
  path: string;
  row: GraphRow;
  /** Quick actions shown under the author. */
  actions?: React.ReactNode;
  onJump: (sha: string) => void;
  onClose: () => void;
  onOpenFile: (file: DiffFile) => void;
  openPath: string | null;
}) {
  const { t, i18n } = useTranslation();
  const theme = useUi((s) => s.theme) === "light" ? "light" : "dark";
  const { data, isLoading } = useCommitDetails(path, row.sha);
  const ops = useRepoOps(path);
  const head = useWorkingStatus(path).data?.head ?? null;
  const color = laneColor(row.color, theme);
  const fmt = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }),
    [i18n.language],
  );
  const copy = (text: string) => {
    void copyText(text).then((ok) =>
      ok ? toast.success(t("commit.copied")) : toast.error(t("commit.copyFailed")),
    );
  };
  const additions = data?.files.reduce((n, f) => n + f.additions, 0) ?? 0;
  const deletions = data?.files.reduce((n, f) => n + f.deletions, 0) ?? 0;

  return (
    <div className="flex h-full flex-col" data-testid="commit-panel">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <span className="text-fg-2">{t("commit.commit")}</span>
        <button
          className="flex items-center gap-1 rounded-[4px] px-1 font-mono text-fg-0 hover:bg-bg-3"
          onClick={() => copy(row.sha)}
          title={t("commit.copySha")}
        >
          {row.sha.slice(0, 7)} <Copy size={11} className="text-fg-2" />
        </button>
        <span className="flex-1" />
        <IconButton label={t("commit.close")} onClick={onClose}>
          <X size={14} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="border-b border-border px-3 py-3">
          <h2 className="text-[1.077rem] font-semibold leading-snug">{row.summary}</h2>
          {data && data.message.includes("\n") && (
            <div className="mt-1 text-fg-1">
              {renderMarkdown(data.message.split("\n").slice(1).join("\n").trim())}
            </div>
          )}
          {row.kind === "commit" && (
            <AiExplanation
              key={row.sha}
              path={path}
              request={{ kind: "explainCommit", sha: row.sha }}
            />
          )}
          <div className="mt-3 flex items-center gap-2.5">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[0.846rem] font-semibold"
              style={{ background: `${color}33`, color, boxShadow: `inset 0 0 0 2px ${color}` }}
            >
              {initials(row.authorName)}
            </span>
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate font-medium">{row.authorName}</div>
              <div className="truncate text-fg-2">
                {t("commit.authored", { date: fmt.format(new Date(row.authorTime * 1000)) })}
              </div>
            </div>
            {row.kind === "commit" && <SignatureBadge path={path} sha={row.sha} />}
          </div>
          {data && data.committerTime !== data.authorTime && (
            <div className="mt-1.5 text-fg-2">
              {t("commit.committed", {
                name: data.committerName,
                date: fmt.format(new Date(data.committerTime * 1000)),
              })}
            </div>
          )}
          {data && data.parents.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-fg-2">
              {t("commit.parents", { count: data.parents.length })}
              {data.parents.map((p) => (
                <button
                  key={p}
                  className="rounded-[4px] bg-bg-3 px-1.5 font-mono text-fg-1 hover:text-accent"
                  onClick={() => onJump(p)}
                >
                  {p.slice(0, 7)}
                </button>
              ))}
            </div>
          )}
          {actions}
        </div>
        <SectionHeader
          title={t("commit.files")}
          count={data?.files.length ?? 0}
          action={
            <>
              {data && (
                <span className="font-mono normal-case tracking-normal">
                  <span className="text-[var(--file-added)]">+{additions}</span>{" "}
                  <span className="text-[var(--file-deleted)]">−{deletions}</span>
                </span>
              )}
              <FileViewToggle />
            </>
          }
        />
        <div className="px-1.5 pb-3" {...rowGridProps(t("commit.files"))}>
          {isLoading &&
            Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="mx-2 my-1.5 h-3" />)}
          <Files
            repo={path}
            items={data?.files ?? []}
            render={(f, depth) => (
              <FileMenu
                key={f.path}
                repo={path}
                path={f.path}
                exists={f.status !== "deleted"}
                diff={{ oldPath: f.oldPath, target: { kind: "commit", sha: row.sha } }}
                cherryPick={
                  row.kind === "commit" && row.sha !== head
                    ? () => void ops.cherryPickFile(row.sha, f.path)
                    : undefined
                }
              >
                <FileRow
                  path={f.path}
                  oldPath={f.oldPath}
                  status={f.status}
                  depth={depth}
                  selected={openPath === `${row.sha}:${f.path}`}
                  onClick={() =>
                    onOpenFile({
                      path: f.path,
                      oldPath: f.oldPath,
                      status: f.status,
                      target: { kind: "commit", sha: row.sha },
                    })
                  }
                  trailing={
                    <span className="shrink-0 font-mono text-[0.846rem]">
                      {f.binary ? (
                        <span className="text-fg-2">{t("commit.binary")}</span>
                      ) : (
                        <>
                          <span className="text-[var(--file-added)]">+{f.additions}</span>{" "}
                          <span className="text-[var(--file-deleted)]">−{f.deletions}</span>
                        </>
                      )}
                    </span>
                  }
                />
              </FileMenu>
            )}
          />
          {data && data.files.length === 0 && (
            <p className="px-2 py-1.5 text-fg-3">{t("commit.noFiles")}</p>
          )}
        </div>
      </div>
    </div>
  );
}

/** Range mode: several selected commits. */
/**
 * Several selected commits: their list, then the files changed between the parent of the
 * oldest and the newest (rows are ordered newest first).
 */
export function RangePanel({
  path,
  rows,
  compare = false,
  worktree = false,
  onClear,
  onOpenFile,
  openPath,
}: {
  path: string;
  rows: GraphRow[];
  /** Two commits compared directly (Ctrl/Cmd+click) rather than combined. */
  compare?: boolean;
  /** The single commit in `rows` compared with the working tree. */
  worktree?: boolean;
  onClear: () => void;
  onOpenFile: (file: DiffFile) => void;
  openPath: string | null;
}) {
  const { t } = useTranslation();
  const newest = rows[0]?.sha ?? "";
  const oldest = rows[rows.length - 1]?.sha ?? "";
  const files = useQuery({
    // Under "diff": refreshed with every working tree change.
    queryKey: worktree
      ? ["diff", path, "worktree-files", oldest]
      : ["graph", path, compare ? "compare" : "range", oldest, newest],
    enabled: Boolean(oldest && newest),
    queryFn: async () => {
      const { commands } = await getBackend();
      return unwrap(
        worktree
          ? await commands.worktreeFiles(path, oldest)
          : compare
            ? await commands.compareFiles(path, oldest, newest)
            : await commands.rangeFiles(path, oldest, newest),
      );
    },
  });
  const kind = compare ? ("compare" as const) : ("range" as const);
  const targetOf = (): DiffTarget =>
    worktree ? { kind: "worktree", from: oldest } : { kind, from: oldest, to: newest };
  const keyOf = (file: string) =>
    worktree ? `worktree:${oldest}:${file}` : `${kind}:${oldest}..${newest}:${file}`;
  return (
    <div className="flex h-full flex-col" data-testid="range-panel">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <span className="flex-1 truncate font-medium">
          {worktree
            ? t("commit.compareWorktree", { from: oldest.slice(0, 7) })
            : compare
              ? t("commit.compare", { from: oldest.slice(0, 7), to: newest.slice(0, 7) })
              : t("commit.range", { count: rows.length })}
        </span>
        <IconButton label={t("commit.close")} onClick={onClear}>
          <X size={14} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="max-h-[40%] overflow-y-auto px-1.5 py-1.5">
          {rows.map((r) => (
            <div
              key={r.sha}
              className="flex h-6 items-center gap-2 rounded-[4px] px-2 hover:bg-bg-3"
            >
              <span className="font-mono text-fg-2">{r.sha.slice(0, 7)}</span>
              <span className="truncate">{r.summary}</span>
            </div>
          ))}
          {!compare && !worktree && oldest && newest && (
            <div className="px-2 pb-1">
              <AiExplanation
                key={`${oldest}..${newest}`}
                path={path}
                request={{ kind: "explainRange", from: oldest, to: newest }}
              />
            </div>
          )}
        </div>
        <SectionHeader
          title={compare || worktree ? t("commit.comparedFiles") : t("commit.combinedFiles")}
          count={files.data?.length ?? 0}
          action={<FileViewToggle />}
        />
        <div
          className="px-1.5 pb-3"
          {...rowGridProps(
            compare || worktree ? t("commit.comparedFiles") : t("commit.combinedFiles"),
          )}
        >
          {files.isPending &&
            Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="mx-2 my-1.5 h-3" />)}
          <Files
            repo={path}
            items={files.data ?? []}
            render={(f, depth) => (
              <FileMenu
                key={f.path}
                repo={path}
                path={f.path}
                exists={f.status !== "deleted"}
                diff={{ oldPath: f.oldPath, target: targetOf() }}
              >
                <FileRow
                  path={f.path}
                  oldPath={f.oldPath}
                  status={f.status}
                  depth={depth}
                  selected={openPath === keyOf(f.path)}
                  onClick={() =>
                    onOpenFile({
                      path: f.path,
                      oldPath: f.oldPath,
                      status: f.status,
                      target: targetOf(),
                    })
                  }
                />
              </FileMenu>
            )}
          />
          {files.data && files.data.length === 0 && (
            <p className="px-2 py-1.5 text-fg-3">{t("commit.noFiles")}</p>
          )}
        </div>
      </div>
    </div>
  );
}
