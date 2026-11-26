import {
  Fragment,
  useCallback,
  useEffect,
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
import type { GraphMeta, GraphRef, GraphRow } from "../../ipc";
import { useUi } from "../../app/store";
import { drawGraph, drawWip, graphWidth, type GraphGeometry } from "./drawGraph";
import { RefPills, groupRefs } from "./RefPills";

export const ROW_HEIGHT = { comfortable: 28, compact: 22 } as const;

export type ColumnId = "refs" | "graph" | "message" | "author" | "date" | "sha";
export const COLUMN_IDS: ColumnId[] = ["refs", "graph", "message", "author", "date", "sha"];
const DEFAULT_WIDTHS: Record<ColumnId, number> = {
  refs: 190,
  graph: 0, // auto from lane count until resized
  message: 0, // flexible
  author: 150,
  date: 130,
  sha: 80,
};

export interface WipInfo {
  files: number;
}

interface Props {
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

  const [widths, setWidths] = useState(DEFAULT_WIDTHS);
  const graphCol = widths.graph || Math.min(320, Math.max(72, graphWidth(meta.maxLanes, geometry)));
  const template = `${widths.refs}px ${graphCol}px minmax(160px, 1fr) ${widths.author}px ${widths.date}px ${widths.sha}px`;

  const [scrollRef, viewport] = useElementSize<HTMLDivElement>();
  const [scrollTop, setScrollTop] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverColor, setHoverColor] = useState<number | null>(null);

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

  const refsByRow = useMemo(() => groupRefs(meta.refs), [meta.refs]);

  // Canvas drawing.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || viewport.height === 0 || filtered) return;
    const dpr = (window.devicePixelRatio || 1) * zoom;
    const w = graphCol;
    const h = viewport.height;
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
      first: firstVisible,
      last: lastVisible,
      scrollTop: scrollTop - offset * rowHeight,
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
        scrollTop,
        headRow: meta.headRow,
        headLane: head?.lane ?? 0,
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
    scrollTop,
    firstVisible,
    lastVisible,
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
      if (nextV === null) return;
      e.preventDefault();
      const next = nextV === -1 ? -1 : actualOf(nextV);
      lastClicked.current = next;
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

  const startResize = (col: ColumnId, e: ReactPointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = col === "graph" ? graphCol : widths[col];
    const move = (ev: PointerEvent) => {
      const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
      const w = Math.max(48, Math.round(startW + (ev.clientX - startX) / zoom));
      setWidths((prev) => ({ ...prev, [col]: w }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const headers: { id: ColumnId; label: string }[] = [
    { id: "refs", label: t("graph.columns.refs") },
    { id: "graph", label: t("graph.columns.graph") },
    { id: "message", label: t("graph.columns.message") },
    { id: "author", label: t("graph.columns.author") },
    { id: "date", label: t("graph.columns.date") },
    { id: "sha", label: t("graph.columns.sha") },
  ];

  return (
    <div className="flex h-full min-w-0 flex-col bg-bg-1" data-testid="graph-view">
      <div
        className="grid h-7 shrink-0 select-none border-b border-border text-[0.846rem] font-medium uppercase tracking-wide text-fg-2"
        style={{ gridTemplateColumns: template }}
      >
        {headers.map((h) => (
          <div key={h.id} className="relative flex items-center truncate px-2.5">
            {h.label}
            {h.id !== "message" && (
              <span
                role="separator"
                aria-orientation="vertical"
                className="absolute right-0 top-1 bottom-1 w-1 cursor-col-resize rounded hover:bg-accent"
                onPointerDown={(e) => startResize(h.id, e)}
                onDoubleClick={() =>
                  setWidths((prev) => ({ ...prev, [h.id]: DEFAULT_WIDTHS[h.id] }))
                }
              />
            )}
          </div>
        ))}
      </div>
      <div
        ref={scrollRef}
        role="grid"
        aria-rowcount={totalRows}
        aria-label={t("graph.label")}
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden outline-none"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onKeyDown={onKeyDown}
      >
        <div style={{ height: totalRows * rowHeight }} className="relative">
          <canvas
            ref={canvasRef}
            aria-hidden
            className="pointer-events-none sticky top-0 z-10 block"
            style={{
              marginLeft: widths.refs,
              marginBottom: -viewport.height,
              display: filtered ? "none" : undefined,
            }}
          />
          {wip && !filtered && (
            <div
              role="row"
              aria-selected={wipSelected}
              className={`absolute inset-x-0 grid cursor-default items-center ${
                wipSelected ? "bg-accent-soft" : "hover:bg-bg-3"
              }`}
              style={{ top: 0, height: rowHeight, gridTemplateColumns: template }}
              onClick={() => {
                lastClicked.current = -1;
                onSelect(-1, "single");
              }}
            >
              <div />
              <div />
              <div className="flex items-center gap-2 truncate px-2.5 text-fg-1 italic">
                {t("graph.wip")}
                <span className="rounded-full bg-bg-3 px-1.5 text-[0.846rem] not-italic text-warning">
                  {t("graph.wipFiles", { count: wip.files })}
                </span>
              </div>
            </div>
          )}
          {rows.map((v) => {
            const i = actualOf(v);
            const row = getRow(i);
            const dimmed = highlight != null && !highlight.has(i);
            const matched = highlight != null && highlight.has(i);
            const isSelected = selected.has(i);
            const color = row ? laneColor(row.color, theme) : undefined;
            const refs = refsByRow.get(i);
            const flatRefs = refs?.flatMap((g) => g.refs) ?? [];
            const element = (
              <div
                key={i}
                role="row"
                aria-rowindex={v + offset + 1}
                aria-selected={isSelected}
                data-row={i}
                className={`absolute inset-x-0 grid cursor-default items-center ${
                  isSelected ? "" : "hover:bg-bg-3"
                }`}
                style={{
                  top: (v + offset) * rowHeight,
                  height: rowHeight,
                  gridTemplateColumns: template,
                  background: isSelected && color ? `${color}2e` : undefined,
                  opacity: dimmed && !isSelected ? 0.42 : undefined,
                  boxShadow: matched ? "inset 3px 0 0 var(--accent)" : undefined,
                }}
                onClick={(e) => {
                  const mode = e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "single";
                  lastClicked.current = i;
                  onSelect(i, mode);
                }}
                onDoubleClick={() => onActivate?.(i, flatRefs)}
                onMouseEnter={() => row && setHoverColor(refs ? row.color : null)}
                onMouseLeave={() => setHoverColor(null)}
              >
                <div className="flex min-w-0 items-center px-1.5">
                  {refs && row && (
                    <RefPills
                      refs={refs}
                      color={laneColor(row.color, theme)}
                      rowHeight={rowHeight}
                    />
                  )}
                </div>
                <div />
                {row ? (
                  <>
                    <div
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
                    <div className="truncate px-2.5 text-fg-1" title={row.authorEmail}>
                      {row.authorName}
                    </div>
                    <div className="truncate px-2.5 text-fg-2 tabular-nums">
                      {dateFormat.format(new Date(row.authorTime * 1000))}
                    </div>
                    <div className="truncate px-2.5 font-mono text-[0.923rem] text-fg-2">
                      {row.sha.slice(0, 7)}
                    </div>
                  </>
                ) : (
                  <div className="col-span-4 px-2.5">
                    <Skeleton className="h-2.5 w-2/3" />
                  </div>
                )}
              </div>
            );
            return wrapRow ? <Fragment key={i}>{wrapRow(i, flatRefs, element)}</Fragment> : element;
          })}
        </div>
      </div>
    </div>
  );
}

export type { GraphRef };
