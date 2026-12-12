import { Fragment, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Folder,
  GitBranch,
  Laptop,
  Eye,
  EyeOff,
  Focus,
  FolderGit2,
  Package,
  Plus,
  Search,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import type { FlowConfig, GraphRef, RemoteInfo, Submodule, Worktree } from "../../ipc";
import { flowBranch } from "../flow/flow";
import { fuzzyMatch } from "../../lib/fuzzy";
import { useUi } from "../../app/store";
import { TrackingBadge } from "../graph/TrackingBadge";

export type SectionId =
  "local" | "gitflow" | "remote" | "worktrees" | "tags" | "stashes" | "submodules";

interface TreeNode {
  name: string;
  path: string;
  children: Map<string, TreeNode>;
  ref?: GraphRef;
}

function buildTree(refs: GraphRef[], label: (r: GraphRef) => string): TreeNode {
  const root: TreeNode = { name: "", path: "", children: new Map() };
  for (const r of refs) {
    const parts = label(r).split("/");
    let node = root;
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      let child = node.children.get(part);
      if (!child) {
        child = { name: part, path, children: new Map() };
        node.children.set(part, child);
      }
      node = child;
    });
    node.ref = r;
  }
  return root;
}

/** `origin/` or `origin:` restricts the filter to one remote. */
export function parseRefFilter(query: string): { remote: string | null; text: string } {
  const m = /^([\w.-]+)[/:](.*)$/.exec(query.trim());
  if (m?.[1] && m[2] !== undefined) return { remote: m[1], text: m[2] };
  return { remote: null, text: query.trim() };
}

const NO_KEYS: string[] = [];

interface Props {
  /** Repository path, under which the collapsed folders are remembered. */
  repoPath: string;
  refs: GraphRef[];
  onPick: (ref: GraphRef) => void;
  onActivate?: (ref: GraphRef) => void;
  wrapRef?: (ref: GraphRef, element: React.ReactElement) => React.ReactNode;
  /** Configured remotes, including those without any fetched branch yet. */
  remotes?: RemoteInfo[];
  wrapRemote?: (remote: RemoteInfo, element: React.ReactElement) => React.ReactNode;
  /** "+" button actions of section headers (create a branch, remote, tag, stash). */
  onAdd?: Partial<Record<SectionId, () => void>>;
  /** Branches left out of the graph (hidden or not soloed), with a way to show them all. */
  viewFilter?: { hidden: number; solo: number; onReset: () => void } | null;
  /** Eye toggle on a section header: show or hide all its refs in the graph. */
  sectionVisibility?: Partial<Record<SectionId, { shown: boolean; toggle: () => void }>>;
  selectedRow: number | null;
  worktrees?: Worktree[];
  wrapWorktree?: (w: Worktree, element: React.ReactElement) => React.ReactNode;
  submodules?: Submodule[];
  /** Git Flow settings: its branches get their own section. */
  flow?: FlowConfig | null;
  wrapSubmodule?: (m: Submodule, element: React.ReactElement) => React.ReactNode;
  /** Double-click on a worktree or submodule: open it in a tab. */
  onOpenWorktree?: (w: Worktree) => void;
  onOpenSubmodule?: (m: Submodule) => void;
  /** Local branches picked with Ctrl/Cmd or Shift + click (short names). */
  selection?: string[];
  onSelectionChange?: (names: string[]) => void;
  onDeleteSelection?: (names: string[]) => void;
  /** The pull requests section, shown after the remote branches; gets the filter text. */
  pullRequests?: (filter: string) => React.ReactNode;
  /** The Teams section, after the pull requests; gets the filter text. */
  teams?: (filter: string) => React.ReactNode;
  /** Extra badge after a local branch name (the "merged" pill). */
  branchBadge?: (branch: string) => React.ReactNode;
}

export function LeftPanel({
  repoPath,
  refs,
  onPick,
  onActivate,
  wrapRef,
  remotes: configured = [],
  wrapRemote,
  onAdd = {},
  viewFilter,
  sectionVisibility,
  selectedRow,
  worktrees = [],
  wrapWorktree,
  submodules = [],
  flow = null,
  wrapSubmodule,
  onOpenWorktree,
  onOpenSubmodule,
  selection = NO_KEYS,
  onSelectionChange,
  onDeleteSelection,
  pullRequests,
  teams,
  branchBadge,
}: Props) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const stored = useUi((s) => s.collapsedRefs[repoPath] ?? NO_KEYS);
  const collapsed = useMemo(() => new Set(stored), [stored]);

  const filtered = useMemo(() => {
    const { remote, text } = parseRefFilter(query);
    return refs.filter((r) => {
      if (remote && r.kind === "remote" && r.remote !== remote) return false;
      if (remote && r.kind !== "remote" && refs.some((x) => x.remote === remote)) return false;
      if (!text) return true;
      return (
        fuzzyMatch(
          text,
          r.kind === "remote" && remote ? r.short.slice(remote.length + 1) : r.short,
        ) !== null
      );
    });
  }, [refs, query]);

  const shownWorktrees = useMemo(() => {
    const text = parseRefFilter(query).text;
    return worktrees.filter(
      (w) =>
        !text || fuzzyMatch(text, w.name) !== null || fuzzyMatch(text, w.branch ?? "") !== null,
    );
  }, [worktrees, query]);
  const shownSubmodules = useMemo(() => {
    const text = parseRefFilter(query).text;
    return submodules.filter((m) => !text || fuzzyMatch(text, m.path) !== null);
  }, [submodules, query]);

  const sections: { id: SectionId; title: string; refs: GraphRef[]; count?: number }[] = [
    { id: "local", title: t("panel.local"), refs: filtered.filter((r) => r.kind === "local") },
    ...(flow
      ? [
          {
            id: "gitflow" as const,
            title: t("panel.gitflow"),
            refs: filtered.filter((r) => r.kind === "local" && flowBranch(flow, r.short)),
          },
        ]
      : []),
    { id: "remote", title: t("panel.remote"), refs: filtered.filter((r) => r.kind === "remote") },
    { id: "worktrees", title: t("panel.worktrees"), refs: [], count: shownWorktrees.length },
    { id: "tags", title: t("panel.tags"), refs: filtered.filter((r) => r.kind === "tag") },
    { id: "stashes", title: t("panel.stashes"), refs: filtered.filter((r) => r.kind === "stash") },
    // Most repositories have none: the section only shows when there is one.
    ...(submodules.length
      ? [
          {
            id: "submodules" as const,
            title: t("panel.submodules"),
            refs: [],
            count: shownSubmodules.length,
          },
        ]
      : []),
  ];

  const worktreeRow = (w: Worktree) => {
    const element = (
      <button
        key={w.path}
        className={`flex h-6 w-full items-center gap-1.5 rounded-[4px] pr-2 pl-[21px] text-left hover:bg-bg-3 ${
          w.isCurrent ? "font-medium text-fg-0" : w.prunable ? "text-fg-3" : "text-fg-1"
        }`}
        title={w.prunable ? t("worktrees.missing", { path: w.path }) : w.path}
        onDoubleClick={() => !w.isCurrent && !w.prunable && onOpenWorktree?.(w)}
      >
        {w.isCurrent ? (
          <Check size={13} className="text-accent" />
        ) : (
          <FolderGit2 size={13} className="text-fg-2" />
        )}
        <span className="truncate">{w.name}</span>
        <span className="min-w-0 flex-1 truncate text-[0.885rem] text-fg-3">
          {w.branch ?? (w.head ? w.head.slice(0, 7) : "")}
        </span>
        {w.prunable && (
          <span className="shrink-0 text-[0.769rem] text-warning">{t("worktrees.gone")}</span>
        )}
        {w.changes > 0 && (
          <span
            className="shrink-0 rounded-full bg-bg-3 px-1.5 text-[0.769rem] tabular-nums text-warning"
            title={t("worktrees.changes", { count: w.changes })}
          >
            {w.changes}
          </span>
        )}
      </button>
    );
    return wrapWorktree ? <Fragment key={w.path}>{wrapWorktree(w, element)}</Fragment> : element;
  };

  const submoduleRow = (m: Submodule) => {
    const element = (
      <button
        key={m.path}
        className={`flex h-6 w-full items-center gap-1.5 rounded-[4px] pr-2 pl-[21px] text-left hover:bg-bg-3 ${
          m.state === "notInitialized" ? "text-fg-3" : "text-fg-1"
        }`}
        title={`${m.path} · ${m.sha.slice(0, 7)}`}
        onDoubleClick={() => m.state !== "notInitialized" && onOpenSubmodule?.(m)}
      >
        <Package size={13} className="text-fg-2" />
        <span className="min-w-0 flex-1 truncate">{m.path}</span>
        {m.state !== "upToDate" && (
          <span
            className={`shrink-0 text-[0.769rem] ${
              m.state === "conflict"
                ? "text-danger"
                : m.state === "modified"
                  ? "text-warning"
                  : "text-fg-3"
            }`}
          >
            {t(`submodules.states.${m.state}`)}
          </span>
        )}
      </button>
    );
    return wrapSubmodule ? <Fragment key={m.path}>{wrapSubmodule(m, element)}</Fragment> : element;
  };

  const toggle = (key: string) => {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    useUi.getState().setCollapsedRefs(repoPath, [...next]);
  };

  const selected = useMemo(() => new Set(selection), [selection]);
  /** Local branches in display order, filled while rendering, for Shift + click ranges. */
  const order: string[] = [];
  const [anchor, setAnchor] = useState<string | null>(null);
  const selectable = (r: GraphRef) => r.kind === "local" && !r.isHead && !!onSelectionChange;

  const clickRef = (r: GraphRef, e: React.MouseEvent) => {
    if (selectable(r) && (e.ctrlKey || e.metaKey)) {
      const next = new Set(selected);
      if (next.has(r.short)) next.delete(r.short);
      else next.add(r.short);
      setAnchor(r.short);
      onSelectionChange?.([...next]);
      return;
    }
    if (selectable(r) && e.shiftKey) {
      const from = order.indexOf(anchor ?? r.short);
      const to = order.indexOf(r.short);
      const [a, b] = from <= to ? [from, to] : [to, from];
      const range = order.slice(Math.max(a, 0), b + 1);
      onSelectionChange?.([...new Set([...selection, ...range])]);
      return;
    }
    if (selection.length) onSelectionChange?.([]);
    setAnchor(selectable(r) ? r.short : null);
    // A hidden branch has no row to scroll to.
    if (!r.hidden) onPick(r);
  };

  const renderTree = (node: TreeNode, depth: number, section: SectionId): React.ReactNode =>
    [...node.children.values()]
      .sort(
        (a, b) =>
          Number(b.children.size > 0) - Number(a.children.size > 0) || a.name.localeCompare(b.name),
      )
      .map((child) => {
        const key = `${section}:${child.path}`;
        if (child.children.size > 0 && !child.ref) {
          const open = !collapsed.has(key) || query !== "";
          return (
            <div key={key}>
              <button
                className="flex h-6 w-full items-center gap-1 rounded-[4px] pr-2 text-left text-fg-1 hover:bg-bg-3"
                style={{ paddingLeft: 8 + depth * 14 }}
                onClick={() => toggle(key)}
                aria-expanded={open}
              >
                {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <Folder size={13} className="text-fg-2" />
                <span className="truncate">{child.name}</span>
              </button>
              {open && renderTree(child, depth + 1, section)}
            </div>
          );
        }
        const r = child.ref;
        if (!r) return null;
        if (selectable(r)) order.push(r.short);
        const isSelected = selected.has(r.short) && r.kind === "local";
        const Icon =
          r.kind === "tag"
            ? Tag
            : r.kind === "stash"
              ? Archive
              : r.kind === "remote"
                ? Cloud
                : r.isHead
                  ? Check
                  : GitBranch;
        const element = (
          <button
            key={key}
            className={`flex h-6 w-full items-center gap-1.5 rounded-[4px] pr-2 text-left hover:bg-bg-3 ${
              isSelected
                ? "bg-accent-soft text-fg-0"
                : r.hidden
                  ? "text-fg-3"
                  : selectedRow === r.row
                    ? "bg-bg-4 text-fg-0"
                    : r.isHead
                      ? "text-fg-0 font-medium"
                      : "text-fg-1"
            }`}
            style={{ paddingLeft: 21 + depth * 14 }}
            aria-selected={isSelected || undefined}
            onClick={(e) => clickRef(r, e)}
            onDoubleClick={() => onActivate?.(r)}
            title={r.hidden ? t("panel.hiddenRef", { name: r.short }) : (r.message ?? r.name)}
          >
            <Icon size={13} className={r.isHead ? "text-accent" : "text-fg-2"} />
            <span className="flex-1 truncate">
              {r.kind === "stash" ? (r.message ?? child.name) : child.name}
            </span>
            {r.hidden && <EyeOff size={12} aria-label={t("panel.hiddenRef", { name: r.short })} />}
            {r.kind === "local" && branchBadge?.(r.short)}
            {r.kind === "local" && !r.hidden && <TrackingBadge branch={r.short} />}
          </button>
        );
        return wrapRef ? <Fragment key={key}>{wrapRef(r, element)}</Fragment> : element;
      });

  return (
    <aside className="flex h-full flex-col bg-bg-1" aria-label={t("panel.label")}>
      <div className="p-2">
        <label className="flex h-7 items-center gap-1.5 rounded-ui bg-bg-2 px-2 text-fg-2 focus-within:ring-1 focus-within:ring-focus">
          <Search size={13} />
          <input
            id="left-panel-filter"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("panel.filter")}
            className="min-w-0 flex-1 bg-transparent text-fg-0 outline-none placeholder:text-fg-3"
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          />
        </label>
        {viewFilter && (
          <div className="mt-1.5 flex items-center gap-1.5 rounded-ui bg-accent-soft px-2 py-1 text-[0.885rem] text-fg-1">
            {viewFilter.solo > 0 ? <Focus size={12} /> : <EyeOff size={12} />}
            <span className="flex-1 truncate">
              {viewFilter.solo > 0
                ? t("panel.soloActive", { count: viewFilter.solo })
                : t("panel.hiddenActive", { count: viewFilter.hidden })}
            </span>
            <button
              className="shrink-0 font-medium text-accent hover:underline"
              onClick={viewFilter.onReset}
            >
              {t("panel.showAll")}
            </button>
          </div>
        )}
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3"
        onKeyDown={(e) => {
          if (!selection.length) return;
          if (e.key === "Delete" || e.key === "Backspace") {
            e.preventDefault();
            onDeleteSelection?.(selection);
          } else if (e.key === "Escape") onSelectionChange?.([]);
        }}
      >
        {sections.map((s) => {
          const open = !collapsed.has(s.id);
          const { remote: remoteFilter, text: remoteText } = parseRefFilter(query);
          const remotes =
            s.id === "remote"
              ? [
                  ...new Set([
                    // Remotes without branches only show when the filter does not hide them.
                    ...configured
                      .map((r) => r.name)
                      .filter((n) =>
                        remoteFilter
                          ? n === remoteFilter
                          : !remoteText || fuzzyMatch(remoteText, n) !== null,
                      ),
                    ...s.refs.map((r) => r.remote ?? ""),
                  ]),
                ].sort((a, b) => a.localeCompare(b))
              : [];
          const section = (
            <section key={s.id} className="mb-1">
              <div className="group/header flex items-center">
                <button
                  className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-[4px] px-1.5 text-[0.846rem] font-semibold uppercase tracking-wide text-fg-2 hover:text-fg-0"
                  onClick={() => toggle(s.id)}
                  aria-expanded={open}
                >
                  {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  {s.id === "local" ? (
                    <Laptop size={12} />
                  ) : s.id === "remote" ? (
                    <Cloud size={12} />
                  ) : null}
                  <span className="flex-1 text-left">{s.title}</span>
                  <span className="rounded-full bg-bg-3 px-1.5 font-medium tabular-nums">
                    {s.count ?? s.refs.length}
                  </span>
                </button>
                {sectionVisibility?.[s.id] && (
                  <button
                    onClick={sectionVisibility[s.id]?.toggle}
                    aria-label={t(
                      sectionVisibility[s.id]?.shown ? "panel.hideInGraph" : "panel.showInGraph",
                    )}
                    title={t(
                      sectionVisibility[s.id]?.shown ? "panel.hideInGraph" : "panel.showInGraph",
                    )}
                    className={`ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] hover:bg-bg-3 hover:text-fg-0 ${
                      sectionVisibility[s.id]?.shown ? "text-fg-3" : "text-accent"
                    }`}
                  >
                    {sectionVisibility[s.id]?.shown ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                )}
                {onAdd[s.id] && (
                  <button
                    onClick={onAdd[s.id]}
                    aria-label={t(`panel.add.${s.id}`)}
                    title={t(`panel.add.${s.id}`)}
                    className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-fg-2 hover:bg-bg-3 hover:text-fg-0"
                  >
                    <Plus size={13} />
                  </button>
                )}
              </div>
              {open &&
                (s.id === "worktrees"
                  ? shownWorktrees.map(worktreeRow)
                  : s.id === "submodules"
                    ? shownSubmodules.map(submoduleRow)
                    : s.id === "remote"
                      ? remotes.map((remote) => {
                          const key = `remote-root:${remote}`;
                          const ropen = !collapsed.has(key) || query !== "";
                          const info = configured.find((r) => r.name === remote);
                          const header = (
                            <button
                              title={info?.fetchUrl}
                              className="flex h-6 w-full items-center gap-1 rounded-[4px] px-2 text-left text-fg-1 hover:bg-bg-3"
                              onClick={() => toggle(key)}
                              aria-expanded={ropen}
                            >
                              {ropen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                              <Cloud size={13} className="text-fg-2" />
                              {remote}
                            </button>
                          );
                          return (
                            <div key={key}>
                              {info && wrapRemote ? wrapRemote(info, header) : header}
                              {ropen &&
                                renderTree(
                                  buildTree(
                                    s.refs.filter((r) => r.remote === remote),
                                    (r) => r.short.slice(remote.length + 1),
                                  ),
                                  1,
                                  s.id,
                                )}
                            </div>
                          );
                        })
                      : renderTree(
                          buildTree(s.refs, (r) =>
                            r.kind === "stash" ? r.short.replace("/", "∕") : r.short,
                          ),
                          0,
                          s.id,
                        ))}
              {open && (s.count ?? s.refs.length) === 0 && remotes.length === 0 && (
                <p className="px-6 py-1 text-fg-3">
                  {query ? t("panel.noMatch") : t("panel.empty")}
                </p>
              )}
            </section>
          );
          return s.id === "remote" && (pullRequests || teams) ? (
            <Fragment key={s.id}>
              {section}
              {pullRequests?.(parseRefFilter(query).text)}
              {teams?.(parseRefFilter(query).text)}
            </Fragment>
          ) : (
            section
          );
        })}
      </div>
      {selection.length > 0 && (
        <div className="flex items-center gap-1.5 border-t border-bg-3 bg-bg-2 px-2 py-1.5 text-[0.885rem]">
          <span className="flex-1 truncate text-fg-1">
            {t("panel.selected", { count: selection.length })}
          </span>
          {onDeleteSelection && (
            <button
              className="flex h-6 items-center gap-1 rounded-[4px] px-2 font-medium text-danger hover:bg-bg-3"
              onClick={() => onDeleteSelection(selection)}
            >
              <Trash2 size={12} />
              {t("panel.deleteSelected")}
            </button>
          )}
          <button
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            onClick={() => onSelectionChange?.([])}
            aria-label={t("panel.clearSelection")}
            title={t("panel.clearSelection")}
          >
            <X size={13} />
          </button>
        </div>
      )}
    </aside>
  );
}
