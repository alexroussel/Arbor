import { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { laneColor } from "@arbor/ui";
import { useUi } from "../../app/store";
import type { Diagram, DiagramLabel, DiagramNode, Scene } from "./diagrams";

const COL = 46;
const LANE = 28;
const LEFT = 22;
const LABEL_H = 15;
const R = 6;

/** Where each lane starts: room above lane 0 for its labels. */
function layout(diagram: Diagram) {
  const scenes = [diagram.before, diagram.after];
  // Uncommitted work sits half a column right of its commit, one lane below.
  const wipLanes = scenes.flatMap((s) => {
    const at = s.nodes.find((n) => n.id === s.wip);
    return at ? [at.lane + 1] : [];
  });
  const lanes = Math.max(...scenes.flatMap((s) => s.nodes.map((n) => n.lane)), ...wipLanes) + 1;
  const stackAbove = Math.max(1, ...scenes.map((s) => stackDepth(s, (l) => l === 0)));
  const stackBelow = Math.max(0, ...scenes.map((s) => stackDepth(s, (l) => l > 0)));
  const top = 8 + stackAbove * LABEL_H + 4;
  const cols = Math.max(...scenes.flatMap((s) => s.nodes.map((n) => n.col))) + 1;
  return {
    top,
    width: LEFT + cols * COL + 40,
    height: top + (lanes - 1) * LANE + R + 6 + stackBelow * LABEL_H + 4,
  };
}

/** The most labels stacked on one commit of `scene` in lanes matching `lanes`. */
function stackDepth(scene: Scene, lanes: (lane: number) => boolean) {
  const counts = new Map<string, number>();
  for (const l of scene.labels) {
    const node = scene.nodes.find((n) => n.id === l.at);
    if (node && lanes(node.lane)) counts.set(l.at, (counts.get(l.at) ?? 0) + 1);
  }
  return Math.max(0, ...counts.values());
}

const labelWidth = (text: string) => text.length * 5.4 + 10;

/**
 * A small commit graph that plays `diagram` from its "before" to its "after" state:
 * commits appear or fade, branch labels slide. Reduced motion shows the "after" state.
 */
export function ConceptDiagram({ diagram }: { diagram: Diagram }) {
  const reduced = useReducedMotion() ?? false;
  const theme = useUi((s) => (s.theme === "light" ? "light" : "dark"));
  // Remounted (by key) to play again, so it only ever moves forward.
  const [after, setAfter] = useState(false);
  useEffect(() => {
    if (reduced) return;
    const play = window.setTimeout(() => setAfter(true), 900);
    return () => window.clearTimeout(play);
  }, [reduced]);

  const scene = after || reduced ? diagram.after : diagram.before;
  const { top, width, height } = layout(diagram);
  const x = (n: DiagramNode) => LEFT + n.col * COL;
  const y = (n: DiagramNode) => top + n.lane * LANE;
  const byId = new Map(scene.nodes.map((n) => [n.id, n]));
  const transition = reduced ? { duration: 0 } : { duration: 0.5, ease: "easeInOut" as const };
  const color = (n: DiagramNode) => laneColor(n.lane, theme);

  const edges = scene.nodes.flatMap((n) =>
    n.parents.flatMap((p) => {
      const parent = byId.get(p);
      if (!parent) return [];
      const [x1, y1, x2, y2] = [x(parent), y(parent), x(n), y(n)];
      const mid = (x1 + x2) / 2;
      return [
        {
          key: `${p}-${n.id}`,
          d: `M ${x1} ${y1} C ${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`,
          color: color(n.lane >= parent.lane ? n : parent),
          ghost: n.ghost === true,
        },
      ];
    }),
  );

  // Labels stack away from the graph: above lane 0, below the other lanes.
  const stacks = new Map<string, number>();
  const labels = scene.labels.flatMap((l) => {
    const node = byId.get(l.at);
    if (!node) return [];
    const index = stacks.get(l.at) ?? 0;
    stacks.set(l.at, index + 1);
    const above = node.lane === 0;
    const ly = above ? y(node) - R - 4 - (index + 1) * LABEL_H : y(node) + R + 4 + index * LABEL_H;
    return [{ label: l, lx: x(node) - labelWidth(l.text) / 2, ly }];
  });
  const wip = scene.wip ? byId.get(scene.wip) : undefined;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      className="max-w-full"
      aria-hidden
      data-testid="concept-diagram"
      data-state={after || reduced ? "after" : "before"}
    >
      <AnimatePresence initial={false}>
        {edges.map((e) => (
          <motion.path
            key={e.key}
            fill="none"
            stroke={e.color}
            strokeWidth={2}
            strokeDasharray={e.ghost ? "3 3" : undefined}
            initial={{ opacity: 0, d: e.d }}
            animate={{ opacity: e.ghost ? 0.35 : 0.9, d: e.d }}
            exit={{ opacity: 0 }}
            transition={transition}
          />
        ))}
        {scene.nodes.map((n) => (
          <motion.circle
            key={n.id}
            r={R}
            fill={n.ghost ? "var(--bg-1)" : color(n)}
            stroke={color(n)}
            strokeWidth={2}
            strokeDasharray={n.ghost ? "2 2" : undefined}
            initial={{ opacity: 0, scale: 0.2, cx: x(n), cy: y(n) }}
            animate={{ opacity: n.ghost ? 0.45 : 1, scale: 1, cx: x(n), cy: y(n) }}
            exit={{ opacity: 0, scale: 0.2 }}
            transition={transition}
          />
        ))}
        {wip && (
          <motion.g
            key="wip"
            initial={{ opacity: 0, x: x(wip) + COL / 2, y: y(wip) + LANE }}
            animate={{ opacity: 1, x: x(wip) + COL / 2, y: y(wip) + LANE }}
            exit={{ opacity: 0 }}
            transition={transition}
          >
            <circle
              r={R}
              fill="none"
              stroke="var(--fg-2)"
              strokeWidth={1.5}
              strokeDasharray="2 2"
            />
            <text x={R + 4} y={3} fontSize={9} fill="var(--fg-2)">
              WIP
            </text>
          </motion.g>
        )}
        {labels.map(({ label, lx, ly }) => (
          <motion.g
            key={`${label.kind}:${label.text}`}
            initial={{ opacity: 0, x: lx, y: ly }}
            animate={{ opacity: 1, x: lx, y: ly }}
            exit={{ opacity: 0 }}
            transition={transition}
          >
            <Pill label={label} />
          </motion.g>
        ))}
      </AnimatePresence>
    </svg>
  );
}

function Pill({ label }: { label: DiagramLabel }) {
  const w = labelWidth(label.text);
  const fill =
    label.kind === "remote"
      ? "var(--bg-3)"
      : label.kind === "tag"
        ? "color-mix(in srgb, var(--warning) 22%, var(--bg-2))"
        : label.kind === "stash"
          ? "var(--bg-3)"
          : label.head
            ? "var(--accent)"
            : "var(--accent-soft)";
  return (
    <>
      <rect width={w} height={LABEL_H - 3} rx={3} fill={fill} />
      <text
        x={w / 2}
        y={9}
        textAnchor="middle"
        fontSize={9}
        fontFamily="var(--font-mono)"
        fontWeight={label.head ? 600 : 400}
        fill={label.head && label.kind === "branch" ? "var(--accent-fg)" : "var(--fg-0)"}
      >
        {label.text}
      </text>
    </>
  );
}
