import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { Skeleton, laneColor } from "@arbor/ui";
import type { CommitStats, GraphMeta, GraphRef, GraphRow } from "../../ipc";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { Check, FolderGit2 } from "lucide-react";
import { DEFAULT_COLUMNS, useUi, type ColumnId } from "../../app/store";
import { drawGraph, drawWip, graphWidth, type GraphGeometry } from "./drawGraph";
import { RefPills, groupRefs } from "./RefPills";
import { useCommitStats } from "./useCommitStats";
import { GhostBranch } from "./GhostBranch";
import { describeRow } from "./describeRow";

/** The keyboard's row, outlined while the graph has keyboard focus. */
const ACTIVE =
  "in-focus-visible:outline-2 in-focus-visible:-outline-offset-2 in-focus-visible:outline-[var(--focus)]";
import {
  DragGhost,
  DropMenu,
  useGraphDrag,
  type DragSource,
  type DropAction,
  type DropTarget,
} from "./useGraphDrag";

export type { DragSource, DropAction, DropTarget };

export const ROW_HEIGHT = { comfortable: 28, compact: 22 } as const;

export type { ColumnId };
export const COLUMN_IDS: ColumnId[] = [
  "refs",
  "graph",
  "message",
  "author",
  "date",
  "sha",
  "changes",
];
/** Columns that cannot be hidden. */
const REQUIRED: ColumnId[] = ["graph", "message"];
const DEFAULT_WIDTHS: Record<ColumnId, number> = {
  refs: 190,
  graph: 0, // auto from lane count until resized
  message: 0, // flexible
  author: 150,
  date: 130,
  sha: 80,
  changes: 120,
};

export interface WipInfo {
  files: number;
}

/** Uncommitted work in another worktree, shown on the commit it has checked out. */
export interface WorktreeWip {
  name: string;
  path: string;
  changes: number;
}

interface Props {
  /** Repository path: column order, visibility and widths are saved under it. */
  layoutKey: string;
  meta: GraphMeta;
  getRow: (i: number) => GraphRow | undefined;
  ensure: (start: number, end: number) => void;
  version: number;
  selected: ReadonlySet<number>;
  /** `-1` is the WIP row. */
  onSelect: (row: number, mode: "single" | "range" | "toggle") => void;
  wip: WipInfo | null;
  wipSelected: boolean;
  scrollToRow: number | null;
  /** Wraps a row element, e.g. in a context menu trigger. */
  wrapRow?: (row: number, refs: GraphRef[], element: ReactElement) => ReactNode;
  /** Double-click on a row. */
  onActivate?: (row: number, refs: GraphRef[]) => void;
  /** Search matches: highlighted, other rows dimmed. */
  highlight?: ReadonlySet<number> | null;
  /** Filter mode: only these rows are listed (graph lines hidden). */
  rowMap?: number[] | null;
  /** Inline branch creation from the ghost label of a hovered row; resolves `true` on success. */
  onCreateBranch?: (sha: string, name: string) => Promise<boolean>;
  /** Dirty linked worktrees, by the sha they have checked out. */
  worktreeWip?: ReadonlyMap<string, WorktreeWip[]>;
  /** What dropping `source` on `target` offers; empty when nothing. Enables dragging. */
  getDropActions?: (source: DragSource, target: DropTarget) => DropAction[];
}

function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

export function GraphView(props: Props) {
  const {
    layoutKey,
    meta,
    getRow,
    ensure,
    version,
    selected,
    onSelect,
    wip,
    wipSelected,
    scrollToRow,
    wrapRow,
    onActivate,
    highlight,
    rowMap,
    onCreateBranch,
    worktreeWip,
    getDropActions,
  } = props;
  const { t, i18n } = useTranslation();
  const uiTheme = useUi((s) => s.theme);
  const theme = uiTheme === "light" ? "light" : "dark";
  const density = useUi((s) => s.graphDensity);
  const dimMerges = useUi((s) => s.dimMerges);
  // Global zoom is CSS `zoom` on <html> (ADR-006): the backing store must include it.
  const zoom = useUi((s) => s.zoom);
  const rowHeight = ROW_HEIGHT[density];
  const geometry: GraphGeometry = useMemo(
    () => ({ rowHeight, laneWidth: Math.round(rowHeight * 0.78), padding: 8 }),
    [rowHeight],
  );

  const saved = useUi((s) => s.graphColumns[layoutKey]) ?? DEFAULT_COLUMNS;
  const setColumns = (patch: Parameters<ReturnType<typeof useUi.getState>["setGraphColumns"]>[1]) =>
    useUi.getState().setGraphColumns(layoutKey, patch);
  // Widths follow the pointer locally while resizing, and are saved when it is released.
  const [resizing, setResizing] = useState<Partial<Record<ColumnId, number>> | null>(null);
  const widths = { ...DEFAULT_WIDTHS, ...saved.widths, ...resizing };
  // A column added after the layout was saved starts with its default visibility.
  const isHidden = useCallback(
    (c: ColumnId) =>
      saved.hidden.includes(c) || (!saved.order.includes(c) && DEFAULT_COLUMNS.hidden.includes(c)),
    [saved.order, saved.hidden],
  );
  const columns = useMemo(() => {
    const order = [...saved.order, ...COLUMN_IDS.filter((c) => !saved.order.includes(c))];
    return order.filter((c) => REQUIRED.includes(c) || !isHidden(c));
  }, [saved.order, isHidden]);
  const graphCol = widths.graph || Math.min(320, Math.max(72, graphWidth(meta.maxLanes, geometry)));
  const template = columns
    .map((c) =>
      c === "message" ? "minmax(160px, 1fr)" : `${c === "graph" ? graphCol : widths[c]}px`,
    )
    .join(" ");

  const [scrollRef, viewport] = useElementSize<HTMLDivElement>();
  const [scrollTop, setScrollTop] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverColor, setHoverColor] = useState<number | null>(null);
  const [hoverRow, setHoverRow] = useState<number | null>(null);
  const [creatingAt, setCreatingAt] = useState<number | null>(null);

  // Rows are positioned by their visible index; in filter mode it maps to a graph row.
  const filtered = rowMap != null;
  const offset = !filtered && wip ? 1 : 0;
  const count = rowMap ? rowMap.length : meta.total;
  const totalRows = count + offset;
  const actualOf = useCallback((v: number) => (rowMap ? (rowMap[v] ?? -1) : v), [rowMap]);
  const visibleOf = useCallback((row: number) => (rowMap ? rowMap.indexOf(row) : row), [rowMap]);
  const firstVisible = Math.max(0, Math.floor(scrollTop / rowHeight) - offset);
  const lastVisible = Math.min(
    count - 1,
    Math.ceil((scrollTop + viewport.height) / rowHeight) - offset,
  );

  // The canvas scrolls with the rows, so the browser moves both in the same frame (a
  // canvas pinned to the viewport and redrawn after each scroll event trails the rows).
  // It spans the viewport plus one band above and two below the band holding the top of
  // the view, and is moved and redrawn only when the view enters another band: at least one
  // band of drawn margin is always left on each side while the redraw catches up.
  const band = Math.max(rowHeight, Math.ceil(viewport.height));
  const canvasTop = Math.max(0, (Math.floor(scrollTop / band) - 1) * band);
  const canvasHeight = band * 4;
  const firstDrawn = Math.max(0, Math.floor(canvasTop / rowHeight) - offset);
  const lastDrawn = Math.min(count - 1, Math.ceil((canvasTop + canvasHeight) / rowHeight) - offset);

  useEffect(() => {
    if (!rowMap) {
      ensure(firstVisible - 200, lastVisible + 300);
      return;
    }
    for (let v = firstVisible; v <= lastVisible; v++) {
      const row = rowMap[v];
      if (row !== undefined) ensure(row, row);
    }
  }, [ensure, firstVisible, lastVisible, rowMap]);

  const refsByRow = useMemo(() => groupRefs(meta.refs.filter((r) => !r.hidden)), [meta.refs]);

  // Canvas drawing.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || viewport.height === 0 || filtered) return;
    const dpr = (window.devicePixelRatio || 1) * zoom;
    const w = graphCol;
    const h = canvasHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const background = getComputedStyle(canvas).getPropertyValue("--bg-1").trim() || "#10151f";
    drawGraph(ctx, {
      geometry,
      first: firstDrawn,
      last: lastDrawn,
      scrollTop: canvasTop - offset * rowHeight,
      width: w,
      height: h,
      color: (i) => laneColor(i, theme),
      getRow,
      selected,
      highlightColor: hoverColor,
      dimMerges,
      background,
      avatarText: "",
    });
    if (wip && meta.headRow !== null) {
      const head = getRow(meta.headRow);
      drawWip(ctx, {
        geometry,
        scrollTop: canvasTop,
        headRow: meta.headRow,
        headLane: head?.lane ?? 0,
        headKind: head?.kind ?? "commit",
        headSelected: selected.has(meta.headRow),
        color: laneColor(head?.color ?? 0, theme),
      });
    }
    // `version` is in the deps so newly loaded chunks are painted.
  }, [
    version,
    getRow,
    geometry,
    graphCol,
    viewport.height,
    canvasTop,
    canvasHeight,
    firstDrawn,
    lastDrawn,
    theme,
    uiTheme,
    selected,
    hoverColor,
    dimMerges,
    wip,
    offset,
    rowHeight,
    meta.headRow,
    zoom,
    filtered,
  ]);

  // External "scroll to row" requests (left panel click, Go to HEAD).
  useEffect(() => {
    if (scrollToRow === null) return;
    const el = scrollRef.current;
    const v = visibleOf(scrollToRow);
    if (!el || v < 0) return;
    const top = (v + offset) * rowHeight;
    if (top < el.scrollTop || top + rowHeight > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - el.clientHeight / 3);
    }
  }, [scrollToRow, offset, rowHeight, scrollRef, visibleOf]);

  const lastClicked = useRef<number | null>(null);
  // The row the keyboard is on, announced through `aria-activedescendant`.
  const [activeRow, setActiveRow] = useState<number | null>(null);
  const idBase = useId();

  const rowOf = (el: Element) => {
    const r = el.closest<HTMLElement>("[data-row]");
    return r ? Number(r.dataset.row) : null;
  };
  const groupOf = (el: Element, row: number) => {
    const key = el.closest<HTMLElement>("[data-ref-key]")?.dataset.refKey;
    return key ? refsByRow.get(row)?.find((g) => g.key === key) : undefined;
  };
  const resolveSource = useCallback(
    (el: Element): DragSource | null => {
      const row = rowOf(el);
      if (row === null) return null;
      const group = groupOf(el, row);
      if (group?.kind === "branch") return { kind: "branch", row, group };
      const stash = refsByRow
        .get(row)
        ?.find((g) => g.kind === "stash")
        ?.refs.at(0);
      if (stash && (group?.kind === "stash" || getRow(row)?.kind === "stash"))
        return { kind: "stash", row, ref: stash };
      if (group) return null;
      const rows = selected.has(row)
        ? [...selected].filter((r) => r >= 0).sort((a, b) => a - b)
        : [row];
      return { kind: "commits", rows };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refsByRow, selected, getRow],
  );
  const resolveTarget = useCallback(
    (el: Element): DropTarget | null => {
      if (el.closest("[data-wip]")) return { kind: "wip" };
      const row = rowOf(el);
      if (row === null) return null;
      const group = groupOf(el, row);
      if (group?.kind === "branch") return { kind: "branch", row, group };
      return { kind: "commit", row };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refsByRow],
  );
  const drag = useGraphDrag({ resolveSource, resolveTarget, getActions: getDropActions });
  const dragTarget = drag.active && drag.active.actions.length > 0 ? drag.active.target : null;
  const dragLabel = (source: DragSource) => {
    switch (source.kind) {
      case "branch":
        return source.group.label;
      case "stash":
        return source.ref.short;
      case "commits":
        return source.rows.length > 1
          ? t("drag.commits", { count: source.rows.length })
          : (getRow(source.rows[0] ?? -1)?.summary ?? "");
    }
  };
  const onKeyDown = useCallback(
    (e: KeyboardEvent) => {
      // Navigation happens in visible-index space (-1 is the WIP row).
      const min = offset ? -1 : 0;
      const last = lastClicked.current;
      const current = last === null ? min : last === -1 ? -1 : Math.max(min, visibleOf(last));
      let nextV: number | null = null;
      if (e.key === "ArrowDown") nextV = Math.min(count - 1, current + 1);
      if (e.key === "ArrowUp") nextV = Math.max(min, current - 1);
      if (e.key === "Home") nextV = min;
      if (e.key === "End") nextV = count - 1;
      if (e.key === "PageDown") nextV = Math.min(count - 1, current + 20);
      if (e.key === "PageUp") nextV = Math.max(min, current - 20);
      if (nextV === null && last !== null) {
        const el = scrollRef.current?.querySelector<HTMLElement>(
          last === -1 ? "[data-wip]" : `[data-row="${last}"]`,
        );
        if (e.key === "Enter" && last >= 0) {
          e.preventDefault();
          el?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
          // The commit menu opens on `contextmenu`; from the keyboard, at the active row.
          e.preventDefault();
          const r = el?.getBoundingClientRect();
          if (el && r)
            el.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                clientX: r.left + 24,
                clientY: r.top + r.height / 2,
              }),
            );
        }
        return;
      }
      if (nextV === null) return;
      e.preventDefault();
      const next = nextV === -1 ? -1 : actualOf(nextV);
      lastClicked.current = next;
      setActiveRow(next);
      onSelect(next, e.shiftKey ? "range" : "single");
      const el = scrollRef.current;
      if (el) {
        const top = (nextV + offset) * rowHeight;
        if (top < el.scrollTop) el.scrollTop = top;
        else if (top + rowHeight > el.scrollTop + el.clientHeight)
          el.scrollTop = top + rowHeight - el.clientHeight;
      }
    },
    [count, onSelect, offset, rowHeight, scrollRef, visibleOf, actualOf],
  );

  const dateFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
    [i18n.language],
  );

  const rows: number[] = [];
  for (let i = firstVisible; i <= lastVisible; i++) rows.push(i);

  const activeShown =
    activeRow === -1
      ? Boolean(wip && !filtered)
      : activeRow !== null && rows.includes(visibleOf(activeRow));
  const activeId = !activeShown
    ? undefined
    : activeRow === -1
      ? `${idBase}-wip`
      : `${idBase}-${activeRow}`;

  const showChanges = columns.includes("changes");
  const visibleShas = useMemo(
    () =>
      rows.flatMap((v) => {
        const sha = getRow(actualOf(v))?.sha;
        return sha ? [sha] : [];
      }),
    // `version`: rows loaded since the last render have their ids now.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [firstVisible, lastVisible, version, getRow, actualOf],
  );
  const statsOf = useCommitStats(layoutKey, visibleShas, showChanges);

  const startResize = (col: ColumnId, e: ReactPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = col === "graph" ? graphCol : widths[col];
    let last = startW;
    const move = (ev: PointerEvent) => {
      const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
      last = Math.max(48, Math.round(startW + (ev.clientX - startX) / zoom));
      setResizing({ [col]: last });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setResizing(null);
      setColumns({ widths: { ...saved.widths, [col]: last } });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // Reordering columns by dragging their header (pointer events, see ADR-014).
  const headerRef = useRef<HTMLDivElement>(null);
  const colDrag = useRef<{
    id: ColumnId;
    startX: number;
    moved: boolean;
    before: ColumnId | null;
  } | null>(null);
  const [colDrop, setColDrop] = useState<{ id: ColumnId; before: ColumnId | null } | null>(null);
  const dropTarget = (clientX: number): ColumnId | null => {
    const cells = [...(headerRef.current?.querySelectorAll<HTMLElement>("[data-col]") ?? [])];
    const hit = cells.find((el) => {
      const r = el.getBoundingClientRect();
      return clientX < r.left + r.width / 2;
    });
    return (hit?.dataset.col as ColumnId | undefined) ?? null;
  };
  const moveColumn = (id: ColumnId, before: ColumnId | null) => {
    if (id === before) return;
    const order = [...saved.order, ...COLUMN_IDS.filter((c) => !saved.order.includes(c))].filter(
      (c) => c !== id,
    );
    const at = before ? order.indexOf(before) : order.length;
    order.splice(at < 0 ? order.length : at, 0, id);
    setColumns({ order });
  };

  const label = (id: ColumnId) => t(`graph.columns.${id}`);

  return (
    <div className="flex h-full min-w-0 flex-col bg-bg-1" data-testid="graph-view">
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <div
            ref={headerRef}
            className="relative grid h-7 shrink-0 select-none overflow-hidden border-b border-border text-[0.846rem] font-medium uppercase tracking-wide text-fg-2"
            style={{ gridTemplateColumns: template }}
          >
            {columns.map((id) => (
              <div
                key={id}
                data-col={id}
                className={`relative flex cursor-default items-center truncate px-2.5 ${
                  colDrop?.id === id ? "opacity-50" : ""
                }`}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  colDrag.current = { id, startX: e.clientX, moved: false, before: null };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  const d = colDrag.current;
                  if (!d || (!d.moved && Math.abs(e.clientX - d.startX) < 5)) return;
                  d.moved = true;
                  d.before = dropTarget(e.clientX);
                  setColDrop({ id: d.id, before: d.before });
                }}
                onPointerUp={() => {
                  // The ref, not the state: the last move may not have re-rendered yet.
                  const d = colDrag.current;
                  colDrag.current = null;
                  if (d?.moved) moveColumn(d.id, d.before);
                  setColDrop(null);
                }}
                onPointerCancel={() => {
                  colDrag.current = null;
                  setColDrop(null);
                }}
              >
                {colDrop && colDrop.before === id && colDrop.id !== id && (
                  <span className="absolute top-1 bottom-1 left-0 w-[2px] rounded bg-accent" />
                )}
                {label(id)}
                {id !== "message" && (
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    className="absolute top-1 right-0 bottom-1 w-1 cursor-col-resize rounded hover:bg-accent"
                    onPointerDown={(e) => startResize(id, e)}
                    onDoubleClick={() =>
                      setColumns({
                        widths: Object.fromEntries(
                          Object.entries(saved.widths).filter(([k]) => k !== id),
                        ),
                      })
                    }
                  />
                )}
              </div>
            ))}
            {colDrop && colDrop.before === null && (
              <span className="pointer-events-none absolute top-1 right-0 bottom-1 w-[2px] rounded bg-accent" />
            )}
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="z-50 min-w-52 rounded-ui bg-bg-2 p-1 text-[0.923rem] shadow-ui ring-1 ring-[var(--border-strong)]">
            <ContextMenu.Label className="px-2 py-1 text-[0.846rem] text-fg-2">
              {t("graph.columnsMenu")}
            </ContextMenu.Label>
            {COLUMN_IDS.filter((c) => !REQUIRED.includes(c)).map((c) => {
              const shown = !isHidden(c);
              return (
                <ContextMenu.CheckboxItem
                  key={c}
                  checked={shown}
                  onCheckedChange={(v) =>
                    setColumns({
                      hidden: v ? saved.hidden.filter((x) => x !== c) : [...saved.hidden, c],
                      // Recording the order makes the choice stick for columns added later.
                      order: saved.order.includes(c) ? saved.order : [...saved.order, c],
                    })
                  }
                  onSelect={(e) => e.preventDefault()}
                  className="flex h-7 cursor-default items-center gap-2 rounded-[4px] px-2 outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-fg"
                >
                  <span className="flex w-4 justify-center">
                    <ContextMenu.ItemIndicator>
                      <Check size={13} />
                    </ContextMenu.ItemIndicator>
                  </span>
                  {label(c)}
                </ContextMenu.CheckboxItem>
              );
            })}
            <ContextMenu.Separator className="my-1 h-px bg-[var(--border)]" />
            <ContextMenu.Item
              onSelect={() => setColumns(null)}
              className="flex h-7 cursor-default items-center gap-2 rounded-[4px] px-2 outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-fg"
            >
              <span className="w-4" />
              {t("graph.resetColumns")}
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      <div
        ref={scrollRef}
        role="listbox"
        aria-multiselectable
        aria-label={t("graph.label")}
        aria-activedescendant={activeId}
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onKeyDown={onKeyDown}
      >
        {/* Clipped so the canvas, taller than the view, never adds scrollable height. */}
        <div style={{ height: totalRows * rowHeight }} className="relative [overflow:clip]">
          {/* Same grid as the rows, so the canvas sits in the graph column wherever it is. */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 z-10 grid"
            style={{
              gridTemplateColumns: template,
              top: canvasTop,
              height: canvasHeight,
              display: filtered ? "none" : undefined,
            }}
          >
            {columns.map((c) =>
              c === "graph" ? (
                <canvas key={c} ref={canvasRef} className="block" />
              ) : (
                <div key={c} />
              ),
            )}
          </div>
          {wip && !filtered && (
            <div
              role="option"
              id={`${idBase}-wip`}
              aria-label={`${t("graph.wip")}, ${t("graph.wipFiles", { count: wip.files })}`}
              aria-posinset={1}
              aria-setsize={totalRows}
              data-wip
              aria-selected={wipSelected}
              className={`absolute inset-x-0 grid cursor-default items-center ${
                wipSelected ? "bg-accent-soft" : "hover:bg-bg-3"
              } ${activeRow === -1 ? ACTIVE : ""}`}
              style={{
                top: 0,
                height: rowHeight,
                gridTemplateColumns: template,
                boxShadow: dragTarget?.kind === "wip" ? "inset 0 0 0 2px var(--accent)" : undefined,
              }}
              onClick={() => {
                lastClicked.current = -1;
                setActiveRow(-1);
                scrollRef.current?.focus({ preventScroll: true });
                onSelect(-1, "single");
              }}
            >
              {columns.map((c) =>
                c === "message" ? (
                  <div key={c} className="flex items-center gap-2 truncate px-2.5 text-fg-1 italic">
                    {t("graph.wip")}
                    <span className="rounded-full bg-bg-3 px-1.5 text-[0.846rem] not-italic text-warning">
                      {t("graph.wipFiles", { count: wip.files })}
                    </span>
                  </div>
                ) : (
                  <div key={c} />
                ),
              )}
            </div>
          )}
          {rows.map((v) => {
            const i = actualOf(v);
            const row = getRow(i);
            const dimmed = highlight != null && !highlight.has(i);
            // Hovering a branch or tag label fades the commits off its lane.
            const faded = hoverColor !== null && row != null && row.color !== hoverColor;
            const matched = highlight != null && highlight.has(i);
            const isSelected = selected.has(i);
            const color = row ? laneColor(row.color, theme) : undefined;
            const refs = refsByRow.get(i);
            const flatRefs = refs?.flatMap((g) => g.refs) ?? [];
            const element = (
              <div
                key={i}
                role="option"
                id={`${idBase}-${i}`}
                aria-label={row ? describeRow(t, row, refs, dateFormat) : t("graph.a11y.loading")}
                aria-posinset={v + offset + 1}
                aria-setsize={totalRows}
                aria-selected={isSelected}
                data-row={i}
                className={`absolute inset-x-0 grid cursor-default items-center ${
                  isSelected ? "" : "hover:bg-bg-3"
                } ${activeRow === i ? ACTIVE : ""}`}
                style={{
                  top: (v + offset) * rowHeight,
                  height: rowHeight,
                  gridTemplateColumns: template,
                  background: isSelected && color ? `${color}2e` : undefined,
                  opacity: faded ? 0.35 : dimmed && !isSelected ? 0.42 : undefined,
                  boxShadow:
                    dragTarget?.kind === "commit" && dragTarget.row === i
                      ? "inset 0 0 0 2px var(--accent)"
                      : matched
                        ? "inset 3px 0 0 var(--accent)"
                        : undefined,
                }}
                onPointerDown={drag.onPointerDown}
                onClick={(e) => {
                  if (drag.shouldIgnoreClick()) return;
                  const mode = e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "single";
                  lastClicked.current = i;
                  setActiveRow(i);
                  onSelect(i, mode);
                  // Dragging prevents the default focus on press: give it, so the arrows
                  // carry on from the clicked commit.
                  scrollRef.current?.focus({ preventScroll: true });
                }}
                onDoubleClick={() => onActivate?.(i, flatRefs)}
                onMouseEnter={() => setHoverRow(i)}
                onMouseLeave={() => setHoverRow(null)}
              >
                {columns.map((c) => {
                  if (c === "graph") return <div key={c} />;
                  if (c === "refs") {
                    return (
                      <div
                        key={c}
                        className="flex min-w-0 items-center gap-1 overflow-hidden px-1.5"
                      >
                        {refs && row && (
                          // Branch names keep their room; worktree chips shrink first.
                          <span
                            className="flex max-w-full min-w-0 shrink-0"
                            onMouseEnter={() => setHoverColor(row.color)}
                            onMouseLeave={() => setHoverColor(null)}
                          >
                            <RefPills
                              refs={refs}
                              color={laneColor(row.color, theme)}
                              rowHeight={rowHeight}
                              dropKey={
                                dragTarget?.kind === "branch" && dragTarget.row === i
                                  ? dragTarget.group.key
                                  : null
                              }
                            />
                          </span>
                        )}
                        {row &&
                          worktreeWip?.get(row.sha)?.map((w) => (
                            <span
                              key={w.path}
                              className="flex min-w-0 items-center gap-1 rounded-[4px] border border-dashed border-fg-3 px-1.5 text-[0.846rem] text-fg-1"
                              style={{ height: Math.min(20, rowHeight - 6) }}
                              title={`${w.path}
${t("worktrees.changes", { count: w.changes })}`}
                            >
                              <FolderGit2 size={12} className="shrink-0 text-fg-2" />
                              <span className="max-w-32 min-w-0 truncate">
                                {t("worktrees.wip", { name: w.name })}
                              </span>
                              <span className="tabular-nums text-warning">{w.changes}</span>
                            </span>
                          ))}
                        {onCreateBranch &&
                          row &&
                          row.kind !== "stash" &&
                          !flatRefs.some((r) => r.kind === "local") &&
                          (creatingAt === i || hoverRow === i) && (
                            <GhostBranch
                              editing={creatingAt === i}
                              onEdit={() => setCreatingAt(i)}
                              onCancel={() => setCreatingAt(null)}
                              onCreate={(name) => onCreateBranch(row.sha, name)}
                              rowHeight={rowHeight}
                            />
                          )}
                      </div>
                    );
                  }
                  if (!row) {
                    return (
                      <div key={c} className="px-2.5">
                        {c === "message" && <Skeleton className="h-2.5 w-2/3" />}
                      </div>
                    );
                  }
                  switch (c) {
                    case "message":
                      return (
                        <div
                          key={c}
                          className={`truncate px-2.5 ${
                            dimMerges && row.kind === "merge" ? "text-fg-2" : "text-fg-0"
                          }`}
                          title={row.summary}
                        >
                          {row.kind === "stash" ? (
                            <span className="text-fg-1 italic">
                              {refs?.[0]?.refs[0]?.message ?? row.summary}
                            </span>
                          ) : (
                            row.summary
                          )}
                        </div>
                      );
                    case "author":
                      return (
                        <div key={c} className="truncate px-2.5 text-fg-1" title={row.authorEmail}>
                          {row.authorName}
                        </div>
                      );
                    case "date":
                      return (
                        <div key={c} className="truncate px-2.5 text-fg-2 tabular-nums">
                          {dateFormat.format(new Date(row.authorTime * 1000))}
                        </div>
                      );
                    case "changes":
                      return <ChangesCell key={c} stats={statsOf(row.sha)} />;
                    default:
                      return (
                        <div
                          key={c}
                          className="truncate px-2.5 font-mono text-[0.923rem] text-fg-2"
                        >
                          {row.sha.slice(0, 7)}
                        </div>
                      );
                  }
                })}
              </div>
            );
            return wrapRow ? <Fragment key={i}>{wrapRow(i, flatRefs, element)}</Fragment> : element;
          })}
        </div>
      </div>
      {drag.active && (
        <DragGhost
          x={drag.active.x}
          y={drag.active.y}
          zoom={zoom}
          valid={drag.active.actions.length > 0}
          label={<span className="truncate">{dragLabel(drag.active.source)}</span>}
        />
      )}
      {drag.menu && (
        <DropMenu
          x={drag.menu.x}
          y={drag.menu.y}
          zoom={zoom}
          actions={drag.menu.actions}
          onClose={drag.closeMenu}
        />
      )}
    </div>
  );
}

/** "+12 −3" with a small bar whose length grows with the size of the change. */
function ChangesCell({ stats }: { stats: CommitStats | undefined }) {
  const { t } = useTranslation();
  if (!stats) return <div className="px-2.5" />;
  const total = stats.additions + stats.deletions;
  // Logarithmic: one line still shows, a thousand lines fill the bar.
  const fill = total ? Math.min(1, Math.log10(total + 1) / 3) : 0;
  return (
    <div
      className="flex min-w-0 items-center gap-1.5 px-2.5 font-mono text-[0.846rem] tabular-nums"
      title={t("graph.changesTitle", {
        count: stats.files,
        additions: stats.additions,
        deletions: stats.deletions,
      })}
    >
      <span className="text-[var(--file-added)]">+{stats.additions}</span>
      <span className="text-[var(--file-deleted)]">−{stats.deletions}</span>
      <span className="ml-auto flex h-1.5 w-10 shrink-0 overflow-hidden rounded-full bg-bg-3">
        {total > 0 && (
          <>
            <span
              className="bg-[var(--file-added)]"
              style={{ width: `${(fill * 100 * stats.additions) / total}%` }}
            />
            <span
              className="bg-[var(--file-deleted)]"
              style={{ width: `${(fill * 100 * stats.deletions) / total}%` }}
            />
          </>
        )}
      </span>
    </div>
  );
}

export type { GraphRef };
