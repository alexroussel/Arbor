import type { TFunction } from "i18next";
import type { GraphRow } from "../../ipc";
import type { RefGroup } from "./RefPills";

/**
 * What a screen reader says for one row of the graph: the canvas is invisible to it, so
 * the row carries the commit in words — message, kind, author, date, short id and refs.
 */
export function describeRow(
  t: TFunction,
  row: GraphRow,
  groups: RefGroup[] | undefined,
  date: Intl.DateTimeFormat,
): string {
  const parts: string[] = [];
  const stash = groups?.find((g) => g.kind === "stash");
  if (row.kind === "stash") {
    parts.push(t("graph.a11y.stash", { message: stash?.refs[0]?.message ?? row.summary }));
  } else {
    parts.push(row.summary);
    if (row.kind === "merge") parts.push(t("graph.a11y.merge"));
  }
  parts.push(
    t("graph.a11y.meta", {
      author: row.authorName,
      date: date.format(new Date(row.authorTime * 1000)),
      sha: row.sha.slice(0, 7),
    }),
  );
  const branches = (groups ?? []).filter((g) => g.kind === "branch");
  if (branches.length) {
    const names = branches.map((g) => {
      const where = [...(g.local ? [t("graph.a11y.local")] : []), ...g.remotes].join(", ");
      const name = g.isHead ? t("graph.a11y.head", { name: g.label }) : g.label;
      return where ? `${name} (${where})` : name;
    });
    parts.push(t("graph.a11y.branches", { count: names.length, names: names.join("; ") }));
  }
  const tags = (groups ?? []).filter((g) => g.kind === "tag").map((g) => g.label);
  if (tags.length) parts.push(t("graph.a11y.tags", { count: tags.length, names: tags.join(", ") }));
  return parts.join(". ");
}
