import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  GitBranchPlus,
  PanelLeft,
  PanelRight,
  Redo2,
  RefreshCw,
  Undo2,
  Crosshair,
} from "lucide-react";
import { Skeleton } from "@arbor/ui";
import {
  getBackend,
  type GraphRef,
  type GraphRow,
  type Issue,
  type PullRequest,
  type RepoInfo,
} from "../../ipc";
import { DEFAULT_LAYOUT, useUi } from "../../app/store";
import { Tip } from "../../components/Tip";
import { toast } from "../../components/Toaster";
import { useHistoryView } from "../history/store";
import { GraphView, type WorktreeWip } from "../graph/GraphView";
import { PausedBanner } from "./PausedBanner";
import { LfsBanner } from "../lfs/LfsBanner";
import { RebaseEditor } from "../rebase/RebaseEditor";
import { useComposer } from "../compose/store";
import { useConflictSession } from "../merge/useConflictSession";
import { sideLabels } from "../merge/labels";
import { dropActions } from "./dropActions";
import type { DiffFile } from "../diff/DiffView";
import { useAgentsUi } from "../agents/store";
import { NewAgentDialog } from "../agents/NewAgentDialog";
import { MainViewSwitch } from "../agents/MainViewSwitch";

const DiffView = lazy(() => import("../diff/DiffView"));
const MergeTool = lazy(() => import("../merge/MergeTool"));
const ComposeView = lazy(() => import("../compose/ComposeView"));
const HistoryView = lazy(() => import("../history/HistoryView"));
const TerminalPanel = lazy(() => import("../terminal/TerminalPanel"));
const AgentsView = lazy(() => import("../agents/AgentsView"));

function diffKey(f: DiffFile) {
  const t = f.target;
  const at =
    t.kind === "commit"
      ? t.sha
      : t.kind === "range" || t.kind === "compare"
        ? `${t.kind}:${t.from}..${t.to}`
        : t.kind === "worktree"
          ? `worktree:${t.from}`
          : t.kind;
  return `${at}:${f.path}`;
}
import { useGraphMeta, useGraphRows } from "../graph/useGraph";
import { LeftPanel } from "./LeftPanel";
import { CommitInfoPanel, RangePanel, WipPanel } from "./CommitPanel";
import {
  usePausedOperation,
  useRemotes,
  useSubmodules,
  useFlowConfig,
  useLfsStatus,
  useWorkingStatus,
  useWorktrees,
} from "./useRepoData";
import { useErrorMessage, useOpenRepository } from "../welcome/useRepoActions";
import { useRepoOps } from "./useRepoOps";
import { webUrl } from "../../lib/remoteUrl";
import {
  CommitMenu,
  CommitQuickActions,
  RefMenu,
  RemoteMenu,
  SubmoduleMenu,
  WorktreeMenu,
  type MenuContext,
} from "./menus";
import { PullButton } from "./PullButton";
import { useUndo } from "./useUndo";
import { useAutoFetch } from "./useAutoFetch";
import { useRepoWatcher } from "./useRepoWatcher";
import { useRepoCommands } from "./useRepoCommands";
import { GraphSearch, useGraphSearch } from "../graph/GraphSearch";
import { useShortcut } from "../../app/useShortcut";
import { useOpenInPalette } from "../tools/useExternalTools";
import { TrackingContext, useBranchTracking } from "../graph/TrackingBadge";
import {
  mergedPullOfBranch,
  pullOfBranch,
  useCreatePull,
  useMergedBranches,
  usePulls,
  usePullView,
} from "../pulls/usePulls";
import { PullView } from "../pulls/PullView";
import { MergedPill } from "../pulls/MergedPill";
import { PullRequestSection } from "../pulls/PullRequestSection";
import { CreatePullDialog } from "../pulls/CreatePullDialog";
import { RecoveryDialog } from "../recovery/RecoveryDialog";
import { IssueSection } from "../issues/IssueSection";
import { TeamSection } from "../team/TeamSection";
import { useTeam } from "../team/useTeam";
import { IssuePill } from "../issues/IssuePill";
import { CreateIssueDialog } from "../issues/CreateIssueDialog";
import { JiraProjectDialog } from "../issues/JiraProjectDialog";
import { issueKeyOfBranch, useCreateIssue, useIssues, useJiraProject } from "../issues/useIssues";
import { useAccounts } from "../integrations/useAccounts";

function ToolButton({
  icon,
  label,
  hint,
  onClick,
  disabled,
  badge,
}: {
  badge?: number;
  icon: React.ReactNode;
  label: string;
  hint?: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <Tip label={hint ?? label}>
      <span className="inline-flex">
        <button
          className="flex h-11 min-w-12 flex-col items-center justify-center gap-0.5 rounded-ui px-2 text-[0.846rem] text-fg-1 hover:bg-bg-3 hover:text-fg-0 disabled:pointer-events-none disabled:opacity-40"
          onClick={onClick}
          disabled={disabled}
        >
          <span className="relative">
            {icon}
            {badge !== undefined && (
              <span
                aria-hidden
                className="absolute -top-1.5 -right-2.5 rounded-full bg-accent px-1 text-[0.692rem] leading-[1.3] font-semibold text-accent-fg tabular-nums"
              >
                {badge}
              </span>
            )}
          </span>
          {/* The visible word is the name (voice control says what it sees); the tooltip's
              detail, such as how many commits a push sends, follows for screen readers. */}
          <span>{label}</span>
          {hint && hint !== label && <span className="sr-only">, {hint}</span>}
        </button>
      </span>
    </Tip>
  );
}

function Splitter({ side, className = "" }: { side: "left" | "right"; className?: string }) {
  const setPanelWidth = useUi((s) => s.setPanelWidth);
  const onPointerDown = (e: ReactPointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    // The rendered width, which the panel's max-width may hold below the saved one.
    const panel =
      side === "left" ? e.currentTarget.previousElementSibling : e.currentTarget.nextElementSibling;
    const startW =
      panel instanceof HTMLElement
        ? panel.offsetWidth
        : side === "left"
          ? useUi.getState().leftPanel.width
          : useUi.getState().rightPanel.width;
    const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
    const move = (ev: PointerEvent) => {
      const delta = (ev.clientX - startX) / zoom;
      const w = Math.round(side === "left" ? startW + delta : startW - delta);
      setPanelWidth(side, Math.max(180, Math.min(640, w)));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      className={`w-1 shrink-0 cursor-col-resize bg-bg-0 transition-colors hover:bg-accent ${className}`}
      onPointerDown={onPointerDown}
    />
  );
}

export function RepoView({ repo }: { repo: RepoInfo }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const layout = useUi((s) => s.graphLayouts[repo.path] ?? DEFAULT_LAYOUT);
  const meta = useGraphMeta(repo.path, layout);
  const isNamespace = (h: string) => h.endsWith("/") || h === "refs/stash";
  const hiddenBranches = layout.hidden.filter((h) => !isNamespace(h));
  const rows = useGraphRows(repo.path, meta.data);
  const status = useWorkingStatus(repo.path);
  const team = useTeam(repo.path, status.data);
  const left = useUi((s) => s.leftPanel);
  const right = useUi((s) => s.rightPanel);
  const toggleLeft = useUi((s) => s.toggleLeftPanel);
  const toggleRight = useUi((s) => s.toggleRightPanel);
  const ops = useRepoOps(repo.path);
  const history = useUndo(repo.path, true);
  useAutoFetch(repo.path);
  useRepoWatcher(repo.path);
  useOpenInPalette(repo.path);
  const tracking = useBranchTracking(repo.path);
  const trackingMap = useMemo(
    () => new Map((tracking ?? []).map((x) => [x.branch, x])),
    [tracking],
  );
  const remotes = useRemotes(repo.path);
  const worktrees = useWorktrees(repo.path);
  const submodules = useSubmodules(repo.path);
  const flow = useFlowConfig(repo.path);
  const lfs = useLfsStatus(repo.path);
  const openRepository = useOpenRepository();
  // This worktree's own changes are the WIP row; the others get a label on their commit.
  const worktreeWip = useMemo(() => {
    const map = new Map<string, WorktreeWip[]>();
    for (const w of worktrees.data ?? []) {
      if (w.isCurrent || !w.head || w.changes === 0) continue;
      map.set(w.head, [
        ...(map.get(w.head) ?? []),
        { name: w.name, path: w.path, changes: w.changes },
      ]);
    }
    return map;
  }, [worktrees.data]);
  const search = useGraphSearch(repo.path, meta.data);
  const branch = status.data?.branch ?? null;
  const terminalOpen = useUi((s) => s.terminal.open);
  const localBranches = useMemo(
    () => (meta.data?.refs ?? []).filter((r) => r.kind === "local").map((r) => r.short),
    [meta.data],
  );
  const hasUpstream = Boolean(status.data?.upstream);
  const [pickedBranches, setPickedBranches] = useState<string[]>([]);
  // Branches deleted or renamed meanwhile drop out of the selection.
  const branchSelection = useMemo(
    () =>
      pickedBranches.filter((n) =>
        meta.data?.refs.some((r) => r.kind === "local" && r.short === n),
      ),
    [pickedBranches, meta.data],
  );
  const deleteBranches = (names: string[]) =>
    void ops.deleteBranches(names).then((done) => done && setPickedBranches([]));
  const prs = usePulls(repo.path);
  const iss = useIssues(repo.path);
  const tracker = iss.tracker;
  const { accounts } = useAccounts();
  const trackerAccount = tracker ? accounts.find((a) => a.id === tracker.accountId) : undefined;
  // Jira names assignees by their display name, the others by login.
  const me = (tracker?.kind === "jira" ? trackerAccount?.name : trackerAccount?.login) ?? null;
  const jiraAccounts = accounts.filter((a) => a.kind === "jira");
  const jira = tracker?.kind === "jira";
  const hosted = prs.hosted;
  const localBranchNames = (meta.data?.refs ?? [])
    .filter((r) => r.kind === "local")
    .map((r) => r.short);
  // Issue key → local branch started for it.
  const issueBranches = new Map<string, string>();
  if (tracker)
    for (const b of localBranchNames) {
      const key = issueKeyOfBranch(b, iss.links, jira);
      if (key !== null && !issueBranches.has(key)) issueBranches.set(key, b);
    }
  const branchFromIssue = (i: Issue) =>
    void ops.branchFromIssue(i, issueBranches.get(i.key) ?? null);
  const createPull = hosted
    ? (head: string, base?: string) => useCreatePull.getState().show(head, base ?? null)
    : undefined;
  const cleanable = useMergedBranches(repo.path, prs.pulls, localBranchNames);
  const shownPull = usePullView((s) => (hosted ? (s.byPath[repo.path] ?? null) : null));
  const openPull = (p: PullRequest) => {
    setOpenDiff(null);
    closeHistory(repo.path);
    usePullView.getState().show(repo.path, p.number);
  };
  const cleanupPull = (p: PullRequest) => {
    if (!hosted) return;
    void ops.cleanupPull(p, hosted.remote, {
      local: localBranchNames,
      remote: (meta.data?.refs ?? []).filter((r) => r.kind === "remote").map((r) => r.short),
      current: branch,
    });
  };
  const menuCtx: MenuContext = {
    createPull,
    pullOf: (b) => pullOfBranch(prs.pulls, b),
    mergedPullOf: (b) => mergedPullOfBranch(prs.pulls, b, cleanable),
    openPull: hosted ? openPull : undefined,
    cleanupPull: hosted ? cleanupPull : undefined,
    ops,
    flow: flow.data ?? null,
    interactiveRebase: (onto, label) => {
      setOpenDiff(null);
      setRebase({ onto, label });
    },
    selectedBranches: branchSelection,
    deleteBranches,
    // Read when a menu opens, after `rangeRows` below is computed.
    selectedShas: () => rangeRows.filter((r) => r.kind !== "stash").map((r) => r.sha),
    currentBranch: branch,
    hasUpstream,
    layout,
    setLayout: (patch) => useUi.getState().setGraphLayout(repo.path, patch),
    openRepo: (path) => openRepository.mutate(path),
    headSha: status.data?.head ?? null,
    remoteWebUrl: (() => {
      const list = remotes.data ?? [];
      const upstreamRemote = status.data?.upstream?.split("/")[0];
      const remote =
        list.find((r) => r.name === upstreamRemote) ??
        list.find((r) => r.name === "origin") ??
        list[0];
      return remote ? webUrl(remote.fetchUrl) : null;
    })(),
    remoteBranches: (meta.data?.refs ?? [])
      .filter((r) => r.kind === "remote" && !r.short.endsWith("/HEAD"))
      .map((r) => r.short),
    compareWithWip: (sha) => {
      for (let i = 0; i < (meta.data?.total ?? 0); i++) {
        const row = rows.getRow(i);
        if (row?.sha !== sha) continue;
        setOpenDiff(null);
        setSelection([i]);
        setAnchor(i);
        setWipCompare(row);
        return;
      }
    },
    compareWithHead: (sha) => {
      const head = meta.data?.headRow ?? null;
      if (head === null) return;
      for (let i = 0; i < (meta.data?.total ?? 0); i++) {
        if (rows.getRow(i)?.sha !== sha) continue;
        setOpenDiff(null);
        setSelection([head, i]);
        setAnchor(i);
        setComparing(true);
        return;
      }
    },
    filterAuthor: (name) => search.showQuery(`author:"${name.replace(/"/g, "")}"`),
  };
  const stashCount = meta.data?.refs.filter((r) => r.kind === "stash").length ?? 0;

  const dirty = status.data
    ? status.data.staged.length + status.data.unstaged.length + status.data.conflicted.length
    : 0;
  const wip = useMemo(() => (dirty > 0 ? { files: dirty } : null), [dirty]);

  // -1 is the WIP row; null means "WIP if dirty, else HEAD".
  const [selection, setSelection] = useState<number[] | null>(null);
  // Ctrl/Cmd+click builds a set to compare; Shift+click a range to combine.
  const [comparing, setComparing] = useState(false);
  // A commit compared with the working tree, shown instead of the selection's panel.
  const [wipCompare, setWipCompare] = useState<GraphRow | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [scrollTo, setScrollTo] = useState<number | null>(null);
  const [openDiff, setOpenDiff] = useState<DiffFile | null>(null);
  const historyView = useHistoryView((s) => s.views[repo.path]);
  const composing = useComposer((s) => !!s.open[repo.path]);
  const mainView = useAgentsUi((s) => s.view[repo.path] ?? "list");
  const closeComposer = useComposer((s) => s.close);
  const setHistoryView = useHistoryView((s) => s.open);
  const closeHistory = useHistoryView((s) => s.close);
  /** Opens a file's diff, in place of the history view if one is open. */
  const openFile = useCallback(
    (f: DiffFile | null) => {
      closeHistory(repo.path);
      setOpenDiff(f);
    },
    [closeHistory, repo.path],
  );
  const paused = usePausedOperation(repo.path);
  const conflictSession = useConflictSession(
    repo.path,
    (status.data?.conflicted ?? []).map((f) => f.path),
  );
  /** The interactive rebase being prepared, shown in place of the graph. */
  const [rebase, setRebase] = useState<{ onto: string; label: string } | null>(null);
  // Classes that hide the branch list beside an open diff when the repository view is narrow.
  const narrowDiff = openDiff ? "@max-[960px]:hidden" : "";
  const openKey = openDiff ? diffKey(openDiff) : null;
  // A staged, committed or discarded file leaves its list: its diff follows it to the
  // other list, or closes, instead of showing changes that are gone.
  useEffect(() => {
    const s = status.data;
    const kind = openDiff?.target.kind;
    if (!s || !openDiff || (kind !== "unstaged" && kind !== "staged")) return;
    const [here, there] = kind === "unstaged" ? [s.unstaged, s.staged] : [s.staged, s.unstaged];
    if (here.some((c) => c.path === openDiff.path)) return;
    const moved = there.find((c) => c.path === openDiff.path);
    setOpenDiff(
      moved
        ? {
            ...openDiff,
            status: moved.status,
            target: { kind: kind === "unstaged" ? "staged" : "unstaged" },
          }
        : null,
    );
  }, [status.data, openDiff]);
  const headRowIndex = meta.data?.headRow ?? null;
  const effective = useMemo(
    () => selection ?? (wip ? [-1] : headRowIndex !== null ? [headRowIndex] : []),
    [selection, wip, headRowIndex],
  );
  const selectedSet = useMemo(() => new Set(effective.filter((r) => r >= 0)), [effective]);

  const onSelect = useCallback(
    (row: number, mode: "single" | "range" | "toggle") => {
      if (mode === "range" && anchor !== null && row >= 0 && anchor >= 0) {
        const [a, b] = anchor < row ? [anchor, row] : [row, anchor];
        setSelection(Array.from({ length: b - a + 1 }, (_, i) => a + i));
        setComparing(false);
        return;
      }
      if (mode === "toggle" && row >= 0) {
        setSelection((prev) => {
          const cur = (prev ?? []).filter((r) => r >= 0);
          return cur.includes(row) ? cur.filter((r) => r !== row) : [...cur, row];
        });
        setAnchor(row);
        setComparing(true);
        return;
      }
      setSelection([row]);
      setAnchor(row);
      setComparing(false);
      setWipCompare(null);
    },
    [anchor],
  );

  const jumpToRow = (row: number) => {
    setOpenDiff(null);
    setWipCompare(null);
    setSelection([row]);
    setAnchor(row);
    setScrollTo(row);
  };
  const onPickRef = (r: GraphRef) => jumpToRow(r.row);
  useRepoCommands({
    ops,
    flow: flow.data ?? null,
    lfs: lfs.data ?? null,
    path: repo.path,
    refs: meta.data?.refs ?? [],
    status: status.data,
    headRow: meta.data?.headRow ?? null,
    jumpToRow,
    openDiff: openFile,
    refresh: () => {
      void meta.refetch();
      void status.refetch();
    },
  });
  /** Closes the history view and selects `sha` in the graph, wherever it is. */
  const jumpToCommit = async (sha: string) => {
    const found = await (await getBackend()).commands.searchGraph(repo.path, `sha:${sha}`);
    const row = found.status === "ok" ? found.data[0] : undefined;
    if (row === undefined) return toast.error(t("history.notInGraph"));
    closeHistory(repo.path);
    jumpToRow(row);
  };
  const jumpToSha = (sha: string) => {
    for (let i = 0; i < (meta.data?.total ?? 0); i++) {
      if (rows.getRow(i)?.sha === sha) return jumpToRow(i);
    }
  };

  const single = effective.length === 1 ? effective[0] : undefined;
  const singleRow = single !== undefined && single >= 0 ? rows.getRow(single) : undefined;
  // Newest first (lower row index), whatever the order the commits were picked in.
  const rangeRows =
    effective.length > 1
      ? [...effective]
          .sort((a, b) => a - b)
          .map((i) => rows.getRow(i))
          .filter((r) => r !== undefined)
      : [];

  const headRow = meta.data?.headRow ?? null;
  const keysLeft = useShortcut("repo.toggleLeftPanel");
  const keysRight = useShortcut("repo.toggleRightPanel");
  const keysUndo = useShortcut("repo.undo");
  const keysRedo = useShortcut("repo.redo");

  return (
    <TrackingContext.Provider value={trackingMap}>
      <div className="flex h-full flex-col" data-testid="repo-view">
        {/* Empty space in the toolbar moves the window, like the tab bar. */}
        <div
          data-tauri-drag-region
          className="flex h-14 shrink-0 items-center gap-1 border-b border-border bg-bg-1 px-2"
        >
          <ToolButton
            icon={<PanelLeft size={16} />}
            label={t("toolbar.panel")}
            hint={keysLeft}
            onClick={toggleLeft}
          />
          <div data-tauri-drag-region className="mx-2 w-40 min-w-0 shrink leading-tight">
            <div className="truncate text-[0.846rem] text-fg-2">{t("toolbar.repository")}</div>
            <div className="truncate font-semibold">{repo.name}</div>
          </div>
          <div data-tauri-drag-region className="mx-2 w-40 min-w-0 shrink leading-tight">
            <div className="truncate text-[0.846rem] text-fg-2">{t("toolbar.branch")}</div>
            <div className="truncate font-semibold">
              {status.data?.branch ?? meta.data?.headBranch ?? t("repo.detached")}
            </div>
          </div>
          <MainViewSwitch path={repo.path} />
          <div data-tauri-drag-region className="flex flex-1 items-center justify-center gap-0.5">
            <span data-tour="undo" className="flex gap-0.5">
              <ToolButton
                icon={<Undo2 size={16} />}
                label={t("toolbar.undo")}
                hint={keysUndo ? `${history.undoLabel} (${keysUndo})` : history.undoLabel}
                onClick={history.undo}
                disabled={!history.canUndo}
              />
              <ToolButton
                icon={<Redo2 size={16} />}
                label={t("toolbar.redo")}
                hint={keysRedo ? `${history.redoLabel} (${keysRedo})` : history.redoLabel}
                onClick={history.redo}
                disabled={!history.canRedo}
              />
            </span>
            <span className="mx-1.5 h-7 w-px bg-border" />
            <span data-tour="sync" className="flex gap-0.5">
              <PullButton ops={ops} />
              <ToolButton
                icon={<ArrowUp size={16} />}
                label={t("toolbar.push")}
                hint={
                  status.data?.ahead
                    ? t("toolbar.pushAhead", { count: status.data.ahead })
                    : t("toolbar.push")
                }
                badge={status.data?.ahead || undefined}
                onClick={() => void ops.push({ hasUpstream, branch })}
                disabled={!status.data?.head}
              />
              <ToolButton
                icon={<GitBranchPlus size={16} />}
                label={t("toolbar.branchAction")}
                onClick={() => void ops.createBranch(singleRow?.sha ?? null)}
                disabled={!status.data?.head}
              />
              <ToolButton
                icon={<Archive size={16} />}
                label={t("toolbar.stash")}
                onClick={() => void ops.stash()}
                disabled={!wip}
              />
              <ToolButton
                icon={<ArchiveRestore size={16} />}
                label={t("toolbar.pop")}
                onClick={() => void ops.applyStash(0, true)}
                disabled={stashCount === 0}
              />
            </span>
          </div>
          <ToolButton
            icon={<Crosshair size={16} />}
            label={t("toolbar.head")}
            onClick={() => headRow !== null && jumpToRow(headRow)}
            disabled={headRow === null}
          />
          <ToolButton
            icon={<RefreshCw size={16} />}
            label={t("toolbar.refresh")}
            onClick={() => void meta.refetch()}
          />
          <ToolButton
            icon={<PanelRight size={16} />}
            label={t("toolbar.details")}
            hint={keysRight}
            onClick={toggleRight}
          />
        </div>
        <div className="@container flex min-h-0 flex-1">
          {left.open && (
            <>
              {/* Side panels give way in a narrow window or at high zoom, so the graph and
                  diffs keep at least ~40 % of the width. A diff needs more: below 960 px the
                  branch list steps aside while one is open. */}
              <div
                data-tour="sidebar"
                style={{ width: left.width, maxWidth: "25%" }}
                className={`shrink-0 ${narrowDiff}`}
              >
                {meta.data ? (
                  <LeftPanel
                    repoPath={repo.path}
                    sectionVisibility={Object.fromEntries(
                      (
                        [
                          ["remote", "refs/remotes/"],
                          ["tags", "refs/tags/"],
                          ["stashes", "refs/stash"],
                        ] as const
                      ).map(([id, ns]) => {
                        const shown = !layout.hidden.includes(ns);
                        return [
                          id,
                          {
                            shown,
                            toggle: () =>
                              useUi.getState().setGraphLayout(repo.path, {
                                hidden: shown
                                  ? [...layout.hidden, ns]
                                  : layout.hidden.filter((h) => h !== ns),
                              }),
                          },
                        ];
                      }),
                    )}
                    viewFilter={
                      hiddenBranches.length || layout.solo.length
                        ? {
                            hidden: hiddenBranches.length,
                            solo: layout.solo.length,
                            // Section toggles (whole namespaces) keep their own state.
                            onReset: () =>
                              useUi.getState().setGraphLayout(repo.path, {
                                hidden: layout.hidden.filter(isNamespace),
                                solo: [],
                              }),
                          }
                        : null
                    }
                    refs={meta.data.refs}
                    onPick={onPickRef}
                    selectedRow={single ?? null}
                    selection={branchSelection}
                    onSelectionChange={setPickedBranches}
                    onDeleteSelection={deleteBranches}
                    teams={(filter) => (
                      <TeamSection
                        query={team}
                        filter={filter}
                        onPickBranch={(name) => {
                          const ref = meta.data.refs.find(
                            (r) => r.kind === "remote" && r.short === name,
                          );
                          if (ref) onPickRef(ref);
                        }}
                      />
                    )}
                    pullRequests={
                      hosted || tracker || jiraAccounts.length > 0
                        ? (filter) => (
                            <>
                              {hosted && (
                                <PullRequestSection
                                  hosted={hosted}
                                  pulls={prs.pulls}
                                  query={prs.query}
                                  filter={filter}
                                  currentBranch={branch}
                                  onCreate={() => useCreatePull.getState().show(branch ?? "")}
                                  onCheckout={(p) =>
                                    void ops.checkoutPull(p, hosted.remote, localBranchNames)
                                  }
                                  onOpen={openPull}
                                  shownNumber={shownPull}
                                  onCopy={(text) => ops.copy(text)}
                                />
                              )}
                              {(tracker || jiraAccounts.length > 0) && (
                                <IssueSection
                                  tracker={tracker}
                                  issues={iss.issues}
                                  query={iss.query}
                                  filter={filter}
                                  me={me}
                                  linked={new Set(issueBranches.keys())}
                                  onCreate={() => useCreateIssue.getState().show()}
                                  onBranch={branchFromIssue}
                                  onAgent={(i) => useAgentsUi.getState().openDialog(repo.path, i)}
                                  onCopy={(text) => ops.copy(text)}
                                  onChooseTracker={
                                    jiraAccounts.length > 0
                                      ? () => useJiraProject.getState().show()
                                      : undefined
                                  }
                                />
                              )}
                            </>
                          )
                        : undefined
                    }
                    branchBadge={(b) => {
                      const merged = hosted ? mergedPullOfBranch(prs.pulls, b, cleanable) : null;
                      const key = tracker ? issueKeyOfBranch(b, iss.links, jira) : null;
                      const issue =
                        key !== null ? (iss.issues.find((i) => i.key === key) ?? null) : null;
                      // A key from the name alone counts only for an open issue.
                      const linked = iss.links.some(([l, k]) => l === b && k === key);
                      const pill =
                        key !== null && tracker && (issue || linked) ? (
                          <IssuePill
                            issueKey={key}
                            issue={issue}
                            url={`${tracker.issueUrl}${key}`}
                          />
                        ) : null;
                      return merged || pill ? (
                        <>
                          {pill}
                          {merged && <MergedPill pull={merged} onClick={() => openPull(merged)} />}
                        </>
                      ) : null;
                    }}
                    onActivate={(r) =>
                      r.kind === "local"
                        ? void ops.checkout(r.short, "local")
                        : r.kind === "remote"
                          ? void ops.checkout(r.short, "remote")
                          : undefined
                    }
                    wrapRef={(r, el) => (
                      <RefMenu r={r} ctx={menuCtx}>
                        {el}
                      </RefMenu>
                    )}
                    remotes={remotes.data}
                    onAdd={{
                      local: () => void ops.createBranch(null),
                      remote: () => void ops.addRemote(),
                      worktrees: () => void ops.addWorktree({}),
                      gitflow: () => void ops.flowStart(),
                      submodules: () => void ops.addSubmodule(),
                      tags: () => void ops.createTag("HEAD"),
                      // Nothing to stash in a clean working tree.
                      stashes: dirty > 0 ? () => void ops.stash() : undefined,
                    }}
                    worktrees={worktrees.data}
                    wrapWorktree={(w, el) => (
                      <WorktreeMenu worktree={w} ctx={menuCtx}>
                        {el}
                      </WorktreeMenu>
                    )}
                    onOpenWorktree={(w) => openRepository.mutate(w.path)}
                    submodules={submodules.data}
                    flow={flow.data ?? null}
                    wrapSubmodule={(m, el) => (
                      <SubmoduleMenu submodule={m} repoPath={repo.path} ctx={menuCtx}>
                        {el}
                      </SubmoduleMenu>
                    )}
                    onOpenSubmodule={(m) => {
                      const sep = repo.path.includes("\\") ? "\\" : "/";
                      openRepository.mutate(repo.path + sep + m.path.split("/").join(sep));
                    }}
                    wrapRemote={(r, el) => (
                      <RemoteMenu remote={r} ctx={menuCtx}>
                        {el}
                      </RemoteMenu>
                    )}
                  />
                ) : (
                  <div className="space-y-2 p-3">
                    {Array.from({ length: 6 }, (_, i) => (
                      <Skeleton key={i} className="h-4" />
                    ))}
                  </div>
                )}
              </div>
              <Splitter side="left" className={narrowDiff} />
            </>
          )}
          <div data-tour="graph" className="flex min-w-0 flex-1 flex-col">
            <PausedBanner path={repo.path} ops={ops} onOpenFile={openFile} />
            {lfs.data?.ready && lfs.data.missing > 0 && (
              <LfsBanner missing={lfs.data.missing} onPull={() => void ops.lfsPull()} />
            )}
            <div className="min-h-0 flex-1">
              {meta.isError ? (
                <div className="flex h-full items-center justify-center text-danger">
                  {errorMessage(meta.error)}
                </div>
              ) : composing ? (
                <Suspense fallback={<div className="h-full bg-bg-1" />}>
                  <ComposeView path={repo.path} onClose={() => closeComposer(repo.path)} />
                </Suspense>
              ) : rebase ? (
                <RebaseEditor
                  key={rebase.onto}
                  path={repo.path}
                  onto={rebase.onto}
                  ontoLabel={rebase.label}
                  onClose={() => setRebase(null)}
                  onStart={(b, steps) => ops.interactiveRebase(b, rebase.onto, steps)}
                />
              ) : openDiff?.status === "conflicted" ? (
                <Suspense fallback={<div className="h-full bg-bg-1" />}>
                  <MergeTool
                    repoPath={repo.path}
                    file={openDiff.path}
                    files={conflictSession.files}
                    labels={sideLabels(paused.data ?? null, branch, t)}
                    ops={ops}
                    onSelect={(path) =>
                      setOpenDiff({
                        path,
                        oldPath: null,
                        status: "conflicted",
                        target: { kind: "unstaged" },
                      })
                    }
                    onClose={() => setOpenDiff(null)}
                  />
                </Suspense>
              ) : historyView ? (
                <Suspense fallback={<div className="h-full bg-bg-1" />}>
                  <HistoryView
                    repoPath={repo.path}
                    target={historyView}
                    onChange={(v) => setHistoryView(repo.path, v)}
                    onClose={() => closeHistory(repo.path)}
                    onJump={(sha) => void jumpToCommit(sha)}
                  />
                </Suspense>
              ) : openDiff ? (
                <Suspense fallback={<div className="h-full bg-bg-1" />}>
                  <DiffView
                    key={openKey}
                    repoPath={repo.path}
                    file={openDiff}
                    onClose={() => setOpenDiff(null)}
                  />
                </Suspense>
              ) : hosted && shownPull !== null ? (
                <PullView
                  key={shownPull}
                  path={repo.path}
                  hosted={hosted}
                  number={shownPull}
                  onClose={() => usePullView.getState().close(repo.path)}
                  onCheckout={(p) => void ops.checkoutPull(p, hosted.remote, localBranchNames)}
                  onCleanup={cleanupPull}
                  pulls={prs.pulls}
                  localBranches={localBranchNames}
                  currentBranch={branch}
                  onOpen={(n) => usePullView.getState().show(repo.path, n)}
                  onRestack={(p, below, todo) =>
                    void ops.restackPull(p, below, hosted.remote, todo)
                  }
                  onJump={(sha) => {
                    usePullView.getState().close(repo.path);
                    void jumpToCommit(sha);
                  }}
                />
              ) : mainView === "agents" ? (
                <Suspense fallback={<div className="h-full bg-bg-0" />}>
                  <AgentsView path={repo.path} onOpenRepo={(p) => openRepository.mutate(p)} />
                </Suspense>
              ) : meta.data ? (
                meta.data.total === 0 && !wip ? (
                  <div className="flex h-full items-center justify-center text-fg-2">
                    {t("graph.empty")}
                  </div>
                ) : (
                  <div className="flex h-full flex-col">
                    {search.open && (
                      <GraphSearch
                        search={search}
                        onGoTo={(row) => {
                          setSelection([row]);
                          setAnchor(row);
                          setScrollTo(row);
                        }}
                      />
                    )}
                    <div className="min-h-0 flex-1">
                      <GraphView
                        layoutKey={repo.path}
                        highlight={search.open && search.query.trim() ? search.matchSet : null}
                        rowMap={
                          search.open && search.filter && search.query.trim()
                            ? search.matches
                            : null
                        }
                        meta={meta.data}
                        getRow={rows.getRow}
                        ensure={rows.ensure}
                        version={rows.version}
                        selected={selectedSet}
                        onSelect={onSelect}
                        wip={wip}
                        wipSelected={effective.includes(-1)}
                        scrollToRow={scrollTo}
                        wrapRow={(i, refs, el) => (
                          <CommitMenu row={rows.getRow(i)} refs={refs} ctx={menuCtx}>
                            {el}
                          </CommitMenu>
                        )}
                        onCreateBranch={(sha, name) => ops.createBranchAt(name, sha)}
                        worktreeWip={worktreeWip}
                        getDropActions={(source, target) =>
                          dropActions(source, target, {
                            ops,
                            interactiveRebase: menuCtx.interactiveRebase,
                            createPull,
                            pullOf: menuCtx.pullOf,
                            openPull: menuCtx.openPull,
                            current: branch,
                            getRow: rows.getRow,
                            t,
                          })
                        }
                        onActivate={(i, refs) => {
                          const local = refs.find((r) => r.kind === "local");
                          const remote = refs.find((r) => r.kind === "remote");
                          const row = rows.getRow(i);
                          if (local) {
                            if (local.short !== branch) void ops.checkout(local.short, "local");
                          } else if (remote) void ops.checkout(remote.short, "remote");
                          else if (row && row.kind !== "stash")
                            void ops.checkout(row.sha, "detached");
                        }}
                      />
                    </div>
                  </div>
                )
              ) : (
                <div className="space-y-2.5 p-4">
                  {Array.from({ length: 14 }, (_, i) => (
                    <Skeleton
                      key={i}
                      className="h-4"
                      style={{ width: `${90 - ((i * 13) % 40)}%` }}
                    />
                  ))}
                </div>
              )}
            </div>
            {terminalOpen && (
              <Suspense fallback={<div className="h-60 shrink-0 bg-bg-1" />}>
                <TerminalPanel
                  repo={repo.path}
                  onGitCommand={() => void ops.refresh()}
                  branches={() => localBranches}
                />
              </Suspense>
            )}
          </div>
          {right.open && (
            <>
              <Splitter side="right" />
              <div
                data-tour="details"
                style={{ width: right.width, maxWidth: "33%" }}
                className="shrink-0 bg-bg-1"
              >
                {effective.includes(-1) && status.data ? (
                  <WipPanel
                    path={repo.path}
                    status={status.data}
                    onOpenFile={openFile}
                    openPath={openKey}
                  />
                ) : wipCompare ? (
                  <RangePanel
                    path={repo.path}
                    rows={[wipCompare]}
                    worktree
                    onClear={() => setWipCompare(null)}
                    onOpenFile={openFile}
                    openPath={openKey}
                  />
                ) : rangeRows.length > 1 ? (
                  <RangePanel
                    path={repo.path}
                    rows={rangeRows}
                    compare={comparing && rangeRows.length === 2}
                    onClear={() => setSelection(null)}
                    onOpenFile={openFile}
                    openPath={openKey}
                  />
                ) : singleRow ? (
                  <CommitInfoPanel
                    path={repo.path}
                    row={singleRow}
                    onJump={jumpToSha}
                    onClose={() => setSelection(null)}
                    onOpenFile={openFile}
                    openPath={openKey}
                    actions={<CommitQuickActions row={singleRow} ctx={menuCtx} />}
                  />
                ) : (
                  <div className="space-y-2 p-3">
                    <Skeleton className="h-5 w-2/3" />
                    <Skeleton className="h-4" />
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      <CreateIssueDialog path={repo.path} tracker={tracker} onBranch={branchFromIssue} />
      <NewAgentDialog path={repo.path} currentBranch={status.data?.branch ?? null} />
      <RecoveryDialog path={repo.path} localBranches={localBranchNames} refresh={ops.refresh} />
      <JiraProjectDialog path={repo.path} tracker={tracker} accounts={jiraAccounts} />
      <CreatePullDialog
        path={repo.path}
        hosted={hosted}
        localBranches={localBranchNames}
        remoteBranches={(meta.data?.refs ?? [])
          .filter((r) => r.kind === "remote" && hosted && r.remote === hosted.remote)
          .map((r) => r.short.slice((hosted?.remote.length ?? 0) + 1))}
      />
    </TrackingContext.Provider>
  );
}
