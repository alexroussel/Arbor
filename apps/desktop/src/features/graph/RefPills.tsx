import { Archive, Check, Cloud, Laptop, Tag } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { GraphRef } from "../../ipc";
import { Tip } from "../../components/Tip";
import { TrackingBadge } from "./TrackingBadge";

/** One pill: a local branch and its same-named remote branches are merged into one label. */
export interface RefGroup {
  key: string;
  label: string;
  kind: "branch" | "tag" | "stash";
  local: boolean;
  remotes: string[];
  isHead: boolean;
  refs: GraphRef[];
}

/** Groups labels by row, merging `main` with `origin/main` when they point at the same commit. */
export function groupRefs(refs: GraphRef[]): Map<number, RefGroup[]> {
  const byRow = new Map<number, RefGroup[]>();
  for (const r of refs) {
    let groups = byRow.get(r.row);
    if (!groups) {
      groups = [];
      byRow.set(r.row, groups);
    }
    if (r.kind === "local" || r.kind === "remote") {
      const label = r.kind === "remote" && r.remote ? r.short.slice(r.remote.length + 1) : r.short;
      let g = groups.find((x) => x.kind === "branch" && x.label === label);
      if (!g) {
        g = {
          key: `b:${label}`,
          label,
          kind: "branch",
          local: false,
          remotes: [],
          isHead: false,
          refs: [],
        };
        groups.push(g);
      }
      if (r.kind === "local") g.local = true;
      else if (r.remote) g.remotes.push(r.remote);
      g.isHead ||= r.isHead;
      g.refs.push(r);
    } else {
      groups.push({
        key: `${r.kind}:${r.short}`,
        label: r.short,
        kind: r.kind,
        local: false,
        remotes: [],
        isHead: false,
        refs: [r],
      });
    }
  }
  for (const groups of byRow.values()) {
    groups.sort((a, b) => rank(a) - rank(b));
  }
  return byRow;
}

function rank(g: RefGroup) {
  if (g.isHead) return 0;
  if (g.kind === "branch") return g.local ? 1 : 2;
  return g.kind === "tag" ? 3 : 4;
}

export function RefPills({
  refs,
  color,
  rowHeight,
  dropKey,
}: {
  refs: RefGroup[];
  color: string;
  rowHeight: number;
  /** The pill a drag is over, outlined. */
  dropKey?: string | null;
}) {
  const { t } = useTranslation();
  const [first, ...rest] = refs;
  if (!first) return null;
  const height = Math.round(rowHeight * 0.72);
  const pill = (g: RefGroup) => (
    <span
      key={g.key}
      data-ref-key={g.key}
      className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-[5px] px-1.5 text-[0.885rem] font-medium"
      style={{
        height,
        background: g.isHead ? color : `${color}33`,
        color: g.isHead ? "var(--bg-0)" : "var(--fg-0)",
        boxShadow:
          dropKey === g.key
            ? "0 0 0 2px var(--accent)"
            : `inset 0 0 0 1px ${color}${g.isHead ? "" : "88"}`,
      }}
    >
      {g.isHead && <Check size={12} strokeWidth={3} aria-label={t("graph.checkedOut")} />}
      {g.kind === "tag" && <Tag size={11} />}
      {g.kind === "stash" && <Archive size={11} />}
      <span className="truncate">{g.label}</span>
      {g.local && g.kind === "branch" && <Laptop size={11} aria-label={t("graph.local")} />}
      {g.local && g.kind === "branch" && <TrackingBadge branch={g.label} />}
      {g.remotes.length > 0 && <Cloud size={11} aria-label={g.remotes.join(", ")} />}
    </span>
  );
  return (
    <span className="flex min-w-0 items-center gap-1">
      {pill(first)}
      {rest.length > 0 && (
        <Tip
          label={
            <span className="flex flex-col gap-1 py-0.5">
              {refs.map((g) => (
                <span key={g.key} className="flex">
                  {pill(g)}
                </span>
              ))}
            </span>
          }
        >
          <span
            className="shrink-0 rounded-[5px] px-1 text-[0.846rem] font-semibold text-fg-1"
            style={{ background: `${color}26` }}
          >
            +{rest.length}
          </span>
        </Tip>
      )}
    </span>
  );
}
