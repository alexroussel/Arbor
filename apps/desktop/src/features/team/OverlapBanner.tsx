import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, TriangleAlert } from "lucide-react";
import type { WorkingStatus } from "../../ipc";
import { overlapsOf, useTeam } from "./useTeam";

/**
 * Above the file lists of the commit panel: the files the user changes that teammates are
 * changing on their branches too, before the two pieces of work collide in a merge.
 */
export function OverlapBanner({ path, status }: { path: string; status: WorkingStatus }) {
  const { t, i18n } = useTranslation();
  const team = useTeam(path, status);
  const [open, setOpen] = useState(false);
  const overlaps = overlapsOf(team.data);
  if (overlaps.length === 0) return null;
  const people = [...new Set(overlaps.flatMap((o) => o.by.map((b) => b.member)))];
  const names = new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(people);

  return (
    <div
      role="status"
      className="shrink-0 border-b border-border bg-[color-mix(in_srgb,var(--warning)_12%,transparent)] px-3 py-1.5 text-[0.923rem]"
      data-testid="overlap-banner"
    >
      <button
        className="flex w-full items-start gap-1.5 text-left text-fg-0"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        <TriangleAlert size={13} className="mt-[3px] shrink-0 text-warning" />
        <span className="min-w-0 flex-1">
          {t("team.overlapBanner", { count: overlaps.length, names })}
        </span>
        {open ? (
          <ChevronDown size={13} className="mt-[3px] shrink-0 text-fg-2" />
        ) : (
          <ChevronRight size={13} className="mt-[3px] shrink-0 text-fg-2" />
        )}
      </button>
      {open && (
        <ul className="mt-1 space-y-0.5 pl-[19px]">
          {overlaps.map((o) => (
            <li key={o.path} className="flex min-w-0 gap-1.5">
              <span className="min-w-0 shrink truncate font-mono text-[0.846rem]" title={o.path}>
                {o.path}
              </span>
              <span className="min-w-0 flex-1 truncate text-fg-2">
                {o.by
                  .map((b) => `${b.member} (${b.branch.slice(b.branch.indexOf("/") + 1)})`)
                  .join(", ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
