import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  CircleAlert,
  CircleCheck,
  CloudDownload,
  Download,
  FolderGit2,
  FolderX,
  GitBranch,
  LayoutGrid,
  LoaderCircle,
  MinusCircle,
  RefreshCw,
} from "lucide-react";
import { Button } from "@arbor/ui";
import { getBackend, unwrap, type RecentRepo, type RepoSummary } from "../../ipc";
import { useUi } from "../../app/store";
import { Tip } from "../../components/Tip";
import { toast } from "../../components/Toaster";
import { relativeTime, useNow } from "../../lib/time";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { CloneManyDialog } from "./CloneManyDialog";
import {
  pullSkip,
  runPool,
  summariesKey,
  useSummaries,
  useWorkspaceRepos,
  type RowRun,
} from "./useWorkspace";

let counter = 0;
const opId = (kind: string) => `${kind}-ws-${Date.now().toString(36)}-${counter++}`;
const PARALLEL = 3;

/** A project folder as a workspace: the state of its repositories, and batch actions. */
export function WorkspaceView({ folder }: { folder: string }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const now = useNow(30_000);
  const repos = useWorkspaceRepos(folder);
  const list = repos.data ?? [];
  const paths = list.map((r) => r.path);
  const summaries = useSummaries(folder, paths);
  const byPath = new Map((summaries.data ?? []).map((s) => [s.path, s]));
  const [runs, setRuns] = useState<Record<string, RowRun>>({});
  const [batch, setBatch] = useState<"fetch" | "pull" | null>(null);
  const [cloning, setCloning] = useState(false);

  const setRun = (path: string, run: RowRun) => setRuns((r) => ({ ...r, [path]: run }));
  const refresh = () => qc.invalidateQueries({ queryKey: summariesKey(folder) });

  const runBatch = async (kind: "fetch" | "pull", targets: RecentRepo[]) => {
    setBatch(kind);
    const todo: RecentRepo[] = [];
    const next: Record<string, RowRun> = {};
    for (const r of targets) {
      const s = byPath.get(r.path);
      const skip = !r.exists || !s?.exists ? "missing" : kind === "pull" ? pullSkip(s) : null;
      if (skip) next[r.path] = { state: "skipped", reason: skip };
      else {
        next[r.path] = { state: "queued" };
        todo.push(r);
      }
    }
    setRuns((old) => ({ ...old, ...next }));
    const c = (await getBackend()).commands;
    let failed = 0;
    await runPool(todo, PARALLEL, async (r) => {
      setRun(r.path, { state: "running" });
      try {
        unwrap(
          kind === "fetch"
            ? await c.fetchRemote(opId("fetch"), r.path, null, false)
            : await c.pull(opId("pull"), r.path, "fastForwardOnly"),
        );
        setRun(r.path, { state: "done" });
      } catch (e) {
        failed++;
        setRun(r.path, { state: "failed", message: errorMessage(e) });
      }
    });
    setBatch(null);
    await refresh();
    void qc.invalidateQueries({ queryKey: ["last-fetch"] });
    const key = kind === "fetch" ? "workspace.fetched" : "workspace.pulled";
    if (failed === 0) toast.success(t(key, { count: todo.length }));
    else toast.error(t("workspace.someFailed", { count: failed }));
  };

  const openRepo = async (r: RecentRepo) => {
    try {
      const info = unwrap(await (await getBackend()).commands.openRepository(r.path));
      useUi.getState().openRepoInTab(info);
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    }
  };

  const totals = (summaries.data ?? []).reduce(
    (acc, s) => ({
      changed: acc.changed + (s.changes > 0 ? 1 : 0),
      behind: acc.behind + (s.behind > 0 ? 1 : 0),
      ahead: acc.ahead + (s.ahead > 0 ? 1 : 0),
    }),
    { changed: 0, behind: 0, ahead: 0 },
  );
  const busy = batch !== null;

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-5 py-3">
        <LayoutGrid size={16} className="text-accent" />
        <h1 className="text-[1.077rem] font-semibold">{folder}</h1>
        <span className="text-fg-3">
          {t("workspace.count", { count: list.length })}
          {summaries.data &&
            ` · ${t("workspace.totals", {
              changed: totals.changed,
              behind: totals.behind,
              ahead: totals.ahead,
            })}`}
        </span>
        <span className="flex-1" />
        <Tip label={t("workspace.refresh")}>
          <button
            onClick={() => void refresh()}
            aria-label={t("workspace.refresh")}
            className="rounded-[4px] p-1.5 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
          >
            <RefreshCw
              size={14}
              className={summaries.isFetching ? "animate-spin motion-reduce:animate-none" : ""}
            />
          </button>
        </Tip>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy || list.length === 0}
          onClick={() => void runBatch("fetch", list)}
        >
          <CloudDownload size={14} /> {t("workspace.fetchAll")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy || list.length === 0}
          onClick={() => void runBatch("pull", list)}
        >
          <ArrowDown size={14} /> {t("workspace.pullAll")}
        </Button>
        <Button size="sm" onClick={() => setCloning(true)} disabled={busy}>
          <Download size={14} /> {t("workspace.clone")}
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
        {repos.isSuccess && list.length === 0 ? (
          <div className="mx-auto mt-16 flex max-w-md flex-col items-center gap-2 text-center">
            <LayoutGrid size={28} className="text-fg-3" />
            <p className="font-medium text-fg-1">{t("workspace.empty")}</p>
            <p className="text-fg-3">{t("workspace.emptyHint")}</p>
          </div>
        ) : (
          <table className="w-full border-separate border-spacing-0 text-left">
            <thead className="text-[0.846rem] text-fg-2">
              <tr>
                {(["name", "branch", "sync", "changes", "fetched", "result"] as const).map((c) => (
                  <th key={c} className="border-b border-line px-3 py-1.5 font-semibold">
                    {t(`workspace.columns.${c}`)}
                  </th>
                ))}
                <th className="border-b border-line" />
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <Row
                  key={r.path}
                  repo={r}
                  summary={byPath.get(r.path)}
                  loading={summaries.isPending}
                  run={runs[r.path]}
                  now={now}
                  locale={i18n.language}
                  busy={busy}
                  onOpen={() => void openRepo(r)}
                  onFetch={() => void runBatch("fetch", [r])}
                  onPull={() => void runBatch("pull", [r])}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
      {cloning && (
        <CloneManyDialog
          folder={folder}
          existing={list}
          onClose={() => setCloning(false)}
          onCloned={() => void refresh()}
        />
      )}
    </div>
  );
}

function Row({
  repo,
  summary: s,
  loading,
  run,
  now,
  locale,
  busy,
  onOpen,
  onFetch,
  onPull,
}: {
  repo: RecentRepo;
  summary: RepoSummary | undefined;
  loading: boolean;
  run: RowRun | undefined;
  now: number;
  locale: string;
  busy: boolean;
  onOpen: () => void;
  onFetch: () => void;
  onPull: () => void;
}) {
  const { t } = useTranslation();
  const missing = !repo.exists || (s && !s.exists);
  const cell = "border-b border-line px-3 py-2 align-middle";
  const dim = <span className="text-fg-3">—</span>;
  return (
    <tr className="group hover:bg-bg-2">
      <td className={cell}>
        <button
          onClick={onOpen}
          disabled={missing}
          className="flex items-center gap-2 text-left disabled:cursor-default"
          title={repo.path}
        >
          {missing ? (
            <FolderX size={14} className="shrink-0 text-danger" />
          ) : (
            <FolderGit2 size={14} className="shrink-0 text-fg-2" />
          )}
          <span className={missing ? "text-fg-3 line-through" : "font-medium text-fg-0"}>
            {repo.name}
          </span>
        </button>
      </td>
      <td className={cell}>
        {loading ? (
          <span className="block h-3 w-24 animate-pulse rounded bg-bg-3" />
        ) : missing ? (
          <span className="text-danger">{t("workspace.missing")}</span>
        ) : s?.error ? (
          <Tip label={s.error}>
            <span className="text-danger">{t("workspace.unreadable")}</span>
          </Tip>
        ) : s?.branch ? (
          <span className="flex items-center gap-1.5 font-mono text-[0.923rem]">
            <GitBranch size={12} className="text-fg-3" /> {s.branch}
          </span>
        ) : s?.detachedAt ? (
          <span className="font-mono text-[0.923rem] text-warning">
            {t("workspace.detached", { sha: s.detachedAt })}
          </span>
        ) : (
          dim
        )}
      </td>
      <td className={cell}>
        {!s || missing || s.error ? (
          dim
        ) : !s.upstream ? (
          <span className="text-fg-3">{t("workspace.noUpstream")}</span>
        ) : s.ahead === 0 && s.behind === 0 ? (
          <span className="text-fg-3">{t("workspace.inSync")}</span>
        ) : (
          <span className="flex items-center gap-2 tabular-nums">
            {s.ahead > 0 && (
              <span
                className="flex items-center gap-0.5 text-accent"
                aria-label={t("workspace.ahead", { count: s.ahead })}
              >
                <ArrowUp size={12} />
                {s.ahead}
              </span>
            )}
            {s.behind > 0 && (
              <span
                className="flex items-center gap-0.5 text-warning"
                aria-label={t("workspace.behind", { count: s.behind })}
              >
                <ArrowDown size={12} />
                {s.behind}
              </span>
            )}
          </span>
        )}
      </td>
      <td className={cell}>
        {!s || missing || s.error ? (
          dim
        ) : s.conflicts > 0 ? (
          <span className="text-danger">{t("workspace.conflicts", { count: s.conflicts })}</span>
        ) : s.changes > 0 ? (
          <span className="text-fg-1">{t("workspace.changes", { count: s.changes })}</span>
        ) : (
          <span className="text-fg-3">{t("workspace.clean")}</span>
        )}
      </td>
      <td className={`${cell} text-fg-2`}>
        {s?.lastFetch
          ? relativeTime(t, s.lastFetch * 1000, now, locale)
          : s && !missing
            ? t("workspace.never")
            : dim}
      </td>
      <td className={cell}>
        <RunState run={run} />
      </td>
      <td className={`${cell} w-0 whitespace-nowrap`}>
        <span className="flex gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
          <Tip label={t("workspace.fetch")}>
            <button
              onClick={onFetch}
              disabled={busy || missing}
              aria-label={t("workspace.fetchOne", { name: repo.name })}
              className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-4 hover:text-fg-0 disabled:opacity-40"
            >
              <CloudDownload size={14} />
            </button>
          </Tip>
          <Tip label={t("workspace.pull")}>
            <button
              onClick={onPull}
              disabled={busy || missing}
              aria-label={t("workspace.pullOne", { name: repo.name })}
              className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-4 hover:text-fg-0 disabled:opacity-40"
            >
              <ArrowDown size={14} />
            </button>
          </Tip>
        </span>
      </td>
    </tr>
  );
}

function RunState({ run }: { run: RowRun | undefined }) {
  const { t } = useTranslation();
  if (!run) return null;
  switch (run.state) {
    case "queued":
      return <span className="text-fg-3">{t("workspace.run.queued")}</span>;
    case "running":
      return (
        <span className="flex items-center gap-1.5 text-fg-1">
          <LoaderCircle size={13} className="animate-spin motion-reduce:animate-none" />
          {t("workspace.run.running")}
        </span>
      );
    case "done":
      return (
        <span className="flex items-center gap-1.5 text-success">
          <CircleCheck size={13} /> {t("workspace.run.done")}
        </span>
      );
    case "skipped":
      return (
        <span className="flex items-center gap-1.5 text-fg-3">
          <MinusCircle size={13} /> {t(`workspace.skip.${run.reason}`)}
        </span>
      );
    case "failed":
      return (
        <Tip label={run.message}>
          <span className="flex items-center gap-1.5 text-danger">
            <CircleAlert size={13} /> {t("workspace.run.failed")}
          </span>
        </Tip>
      );
  }
}
