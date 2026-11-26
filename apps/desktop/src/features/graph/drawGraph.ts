import type { GraphRow } from "../../ipc";

export interface GraphGeometry {
  rowHeight: number;
  laneWidth: number;
  /** Left padding before lane 0. */
  padding: number;
}

export function laneX(lane: number, g: GraphGeometry): number {
  return g.padding + lane * g.laneWidth + g.laneWidth / 2;
}

export function graphWidth(lanes: number, g: GraphGeometry): number {
  return g.padding * 2 + Math.max(1, lanes) * g.laneWidth;
}

export function initials(name: string): string {
  const parts = name
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .split(/[\s-]+/)
    .filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const second = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : (parts[0]?.[1] ?? "");
  return (first + second).toUpperCase();
}

export interface DrawOptions {
  geometry: GraphGeometry;
  /** First row index drawn at y = -scrollTop + first * rowHeight. */
  first: number;
  last: number;
  scrollTop: number;
  /** CSS pixel size of the canvas. */
  width: number;
  height: number;
  color: (index: number) => string;
  getRow: (i: number) => GraphRow | undefined;
  selected: ReadonlySet<number>;
  /** Lane color index to emphasize (branch hover); others are dimmed. */
  highlightColor: number | null;
  dimMerges: boolean;
  background: string;
  avatarText: string;
}

/** Draws edges then nodes for rows `first..=last`. Pure apart from the canvas context. */
export function drawGraph(ctx: CanvasRenderingContext2D, o: DrawOptions) {
  const g = o.geometry;
  const h = g.rowHeight;
  ctx.clearRect(0, 0, o.width, o.height);
  const y = (row: number) => row * h + h / 2 - o.scrollTop;
  const alphaFor = (color: number) =>
    o.highlightColor === null || o.highlightColor === color ? 1 : 0.35;

  // Edges: band below each row, plus the band above the first row.
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  for (let row = Math.max(0, o.first - 1); row <= o.last; row++) {
    const r = o.getRow(row);
    if (!r) continue;
    const y0 = y(row);
    const y1 = y0 + h;
    for (const [from, to, color] of r.edges) {
      ctx.globalAlpha = alphaFor(color);
      ctx.strokeStyle = o.color(color);
      ctx.beginPath();
      const x0 = laneX(from, g);
      const x1 = laneX(to, g);
      ctx.moveTo(x0, y0);
      if (from === to) {
        ctx.lineTo(x1, y1);
      } else {
        const mid = (y0 + y1) / 2;
        ctx.bezierCurveTo(x0, mid, x1, mid, x1, y1);
      }
      ctx.stroke();
    }
  }

  // Nodes.
  const radius = Math.round(h * 0.36);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `600 ${Math.round(radius * 0.85)}px "Inter Variable", system-ui, sans-serif`;
  for (let row = o.first; row <= o.last; row++) {
    const r = o.getRow(row);
    if (!r) continue;
    const cx = laneX(r.lane, g);
    const cy = y(row);
    const c = o.color(r.color);
    ctx.globalAlpha = alphaFor(r.color) * (o.dimMerges && r.kind === "merge" ? 0.5 : 1);
    if (r.kind === "merge") {
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(3, radius * 0.42), 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    if (r.kind === "stash") {
      const s = radius * 1.5;
      ctx.fillStyle = o.background;
      ctx.strokeStyle = c;
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.roundRect(cx - s / 2, cy - s / 2, s, s, 4);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      continue;
    }
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(cx, cy, radius + (o.selected.has(row) ? 2 : 0), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = o.background;
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = c;
    ctx.fillText(initials(r.authorName), cx, cy + 0.5);
  }
  ctx.globalAlpha = 1;
}

/** Draws the dashed "work in progress" node above the first row and its link to HEAD. */
export function drawWip(
  ctx: CanvasRenderingContext2D,
  o: {
    geometry: GraphGeometry;
    scrollTop: number;
    headRow: number;
    headLane: number;
    color: string;
  },
) {
  const g = o.geometry;
  const h = g.rowHeight;
  const x = laneX(o.headLane, g);
  const yWip = h / 2 - o.scrollTop;
  const yHead = (o.headRow + 1) * h + h / 2 - o.scrollTop;
  ctx.strokeStyle = o.color;
  ctx.lineWidth = 2;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(x, yWip);
  ctx.lineTo(x, yHead);
  ctx.stroke();
  const radius = Math.round(h * 0.36);
  ctx.beginPath();
  ctx.arc(x, yWip, radius - 1, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
}
