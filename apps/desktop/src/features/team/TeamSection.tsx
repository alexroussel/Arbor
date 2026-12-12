import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronRight,
  GitBranch,
  RefreshCw,
  TriangleAlert,
  Users,
} from "lucide-react";
import { laneColor } from "@arbor/ui";
import type { TeamActivity, TeamBranch, TeamMember } from "../../ipc";
import { fuzzyMatch } from "../../lib/fuzzy";
import { relativeTime, useNow } from "../../lib/time";
import { useUi } from "../../app/store";
import { hashIndex } from "../../app/TabBar";
import { initials } from "../graph/drawGraph";
import { useErrorMessage } from "../welcome/useRepoActions";

/** Files listed in a branch tooltip before "and N more". */
const TOOLTIP_FILES = 8;

/** The "Teams" section of the left panel: who works on which remote branch. */
export function TeamSection({
  query,
  filter,
  onPickBranch,
}: {
  query: UseQueryResult<TeamActivity>;
  filter: string;
  /** Selects the branch tip in the graph (`origin/feature/x`). */
  onPickBranch: (name: string) => void;
}) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const theme = useUi((s) => s.theme) === "light" ? "light" : "dark";
  const now = useNow();
  const [open, setOpen] = useState(true);
  const text = filter.trim();
  const members = (query.data?.members ?? [])
    .map((m) => ({
      ...m,
      branches:
        text && fuzzyMatch(text, m.name) === null
          ? m.branches.filter((b) => fuzzyMatch(text, b.name) !== null)
          : m.branches,
    }))
    .filter((m) => m.branches.length > 0);
  const overlapping = new Set(
    (query.data?.members ?? []).flatMap((m) => m.branches.flatMap((b) => b.overlaps)),
  ).size;

  return (
    <section className="mb-1" aria-label={t("team.section")}>
      <div className="group/header flex items-center">
        <button
          className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-[4px] px-1.5 text-[0.846rem] font-semibold tracking-wide text-fg-2 uppercase hover:text-fg-0"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <Users size={12} />
          <span className="flex-1 text-left">{t("team.section")}</span>
          {overlapping > 0 && (
            <span
              className="flex items-center gap-0.5 rounded-full px-1 font-medium text-warning normal-case"
              title={t("team.overlapCount", { count: overlapping })}
            >
              <TriangleAlert size={11} />
              <span className="tabular-nums">{overlapping}</span>
            </span>
          )}
          <span className="rounded-full bg-bg-3 px-1.5 font-medium tabular-nums">
            {query.data?.members.length ?? 0}
          </span>
        </button>
        <button
          onClick={() => void query.refetch()}
          aria-label={t("team.reload")}
          title={t("team.reload")}
          disabled={query.isFetching}
          className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-fg-2 hover:bg-bg-3 hover:text-fg-0"
        >
          <RefreshCw size={12} className={query.isFetching ? "animate-spin" : ""} />
        </button>
      </div>
      {open &&
        (query.isPending ? (
          <div className="space-y-1 px-2 py-1">
            {[0, 1].map((i) => (
              <div key={i} className="h-5 animate-pulse rounded-[4px] bg-bg-3" />
            ))}
          </div>
        ) : query.isError ? (
          <p className="px-6 py-1 text-fg-3" title={errorMessage(query.error)}>
            {t("team.loadFailed")}
          </p>
        ) : members.length === 0 ? (
          <p className="px-6 py-1 text-fg-3" title={text ? undefined : t("team.noneHint")}>
            {text ? t("panel.noMatch") : t("team.none")}
          </p>
        ) : (
          members.map((m) => (
            <div key={m.email} role="group" aria-label={m.name}>
              <MemberRow
                member={m}
                color={laneColor(hashIndex(m.email), theme)}
                since={relativeTime(t, m.lastActive * 1000, now)}
              />
              {m.branches.map((b) => (
                <button
                  key={b.name}
                  className="flex h-6 w-full items-center gap-1.5 rounded-[4px] pr-1.5 pl-[42px] text-left text-fg-1 hover:bg-bg-3"
                  title={branchTooltip(t, b)}
                  onClick={() => onPickBranch(b.name)}
                >
                  <GitBranch size={12} className="shrink-0 text-fg-3" />
                  <span className="min-w-0 flex-1 truncate">{shortName(b.name)}</span>
                  {b.overlaps.length > 0 && (
                    <TriangleAlert
                      size={12}
                      className="shrink-0 text-warning"
                      aria-label={t("team.overlapCount", { count: b.overlaps.length })}
                    />
                  )}
                  <span className="shrink-0 text-[0.846rem] text-fg-3 tabular-nums">
                    {b.commits}
                  </span>
                </button>
              ))}
            </div>
          ))
        ))}
    </section>
  );
}

function MemberRow({ member, color, since }: { member: TeamMember; color: string; since: string }) {
  const { t } = useTranslation();
  return (
    <div
      className="flex h-6 items-center gap-1.5 pr-1.5 pl-[21px] text-fg-0"
      title={`${member.name} <${member.email}>`}
    >
      <span
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[0.615rem] font-semibold text-bg-0"
        style={{ background: color }}
        aria-hidden
      >
        {initials(member.name)}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {member.name}
        {member.isMe && <span className="text-fg-3"> {t("team.you")}</span>}
      </span>
      <span className="shrink-0 text-[0.846rem] text-fg-3">{since}</span>
    </div>
  );
}

/** `origin/feature/x` → `feature/x`. */
const shortName = (name: string) => name.slice(name.indexOf("/") + 1);

function branchTooltip(t: TFunction, b: TeamBranch) {
  const lines = [b.name, t("team.branchStats", { count: b.commits, files: b.fileCount })];
  if (b.coAuthors.length) lines.push(t("team.withCoAuthors", { names: b.coAuthors.join(", ") }));
  if (b.overlaps.length) {
    lines.push("", t("team.overlapsTitle"));
    lines.push(...b.overlaps.map((f) => `  ${f}`));
  }
  const rest = b.files.filter((f) => !b.overlaps.includes(f));
  if (rest.length) {
    lines.push("", t("team.filesTitle"));
    lines.push(...rest.slice(0, TOOLTIP_FILES).map((f) => `  ${f}`));
    const more = b.fileCount - b.overlaps.length - Math.min(rest.length, TOOLTIP_FILES);
    if (more > 0) lines.push(`  ${t("team.moreFiles", { count: more })}`);
  }
  return lines.join("\n");
}
