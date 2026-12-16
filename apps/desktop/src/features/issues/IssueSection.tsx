import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  CircleDot,
  MessageSquare,
  Plus,
  RefreshCw,
  Settings2,
} from "lucide-react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import type { Issue, IssueTracker } from "../../ipc";
import { fuzzyMatch } from "../../lib/fuzzy";
import { IssueMenu } from "../repo/menus";
import { useErrorMessage } from "../welcome/useRepoActions";
import { issueRef } from "./useIssues";

/**
 * The "Issues" section of the left panel: open issues, a branch from one in a click. Without
 * a tracker, it offers to pick a Jira project.
 */
export function IssueSection({
  tracker,
  issues,
  query,
  filter,
  me,
  linked,
  onCreate,
  onBranch,
  onAgent,
  onCopy,
  onChooseTracker,
}: {
  tracker: IssueTracker | null;
  issues: Issue[];
  query: UseQueryResult<Issue[]>;
  filter: string;
  /** Login of the connected account: its issues are marked. */
  me: string | null;
  /** Keys of the issues some local branch was started for. */
  linked: Set<string>;
  onCreate: () => void;
  onBranch: (issue: Issue) => void;
  /** Starts an agent session for the issue. */
  onAgent: (issue: Issue) => void;
  onCopy: (text: string) => void;
  /** Opens the Jira project picker, when a Jira account is connected. */
  onChooseTracker?: () => void;
}) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const [open, setOpen] = useState(true);
  const text = filter.trim();
  const shown = text
    ? issues.filter(
        (i) =>
          fuzzyMatch(text, i.title) !== null ||
          i.key.toLowerCase().startsWith(text.replace(/^#/, "").toLowerCase()),
      )
    : issues;

  return (
    <section className="mb-1" aria-label={t("issues.section")}>
      <div className="group/header flex items-center">
        <button
          className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-[4px] px-1.5 text-[0.846rem] font-semibold tracking-wide text-fg-2 uppercase hover:text-fg-0"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <CircleDot size={12} />
          <span className="flex-1 text-left">{t("issues.section")}</span>
          {tracker && (
            <span className="rounded-full bg-bg-3 px-1.5 font-medium tabular-nums">
              {issues.length}
            </span>
          )}
        </button>
        {onChooseTracker && tracker && (
          <button
            onClick={onChooseTracker}
            aria-label={t("issues.chooseTracker")}
            title={t("issues.trackerTip", { name: tracker.name })}
            className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-fg-2 hover:bg-bg-3 hover:text-fg-0"
          >
            <Settings2 size={12} />
          </button>
        )}
        {tracker && (
          <>
            <button
              onClick={() => void query.refetch()}
              aria-label={t("issues.reload")}
              title={t("issues.reload")}
              disabled={query.isFetching}
              className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            >
              <RefreshCw size={12} className={query.isFetching ? "animate-spin" : ""} />
            </button>
            <button
              onClick={onCreate}
              aria-label={t("issues.create")}
              title={t("issues.create")}
              className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            >
              <Plus size={13} />
            </button>
          </>
        )}
      </div>
      {open &&
        (!tracker ? (
          <button
            onClick={onChooseTracker}
            className="ml-[21px] flex h-6 items-center gap-1.5 rounded-[4px] px-1.5 text-accent hover:bg-bg-3"
          >
            <Settings2 size={12} /> {t("issues.chooseJira")}
          </button>
        ) : query.isPending ? (
          <div className="space-y-1 px-2 py-1">
            {[0, 1].map((i) => (
              <div key={i} className="h-5 animate-pulse rounded-[4px] bg-bg-3" />
            ))}
          </div>
        ) : query.isError ? (
          <p className="px-6 py-1 text-fg-3" title={errorMessage(query.error)}>
            {t("issues.loadFailed")}
          </p>
        ) : shown.length === 0 ? (
          <p className="px-6 py-1 text-fg-3">{text ? t("panel.noMatch") : t("issues.none")}</p>
        ) : (
          shown.map((i) => (
            <IssueMenu
              key={i.key}
              issue={i}
              onBranch={() => onBranch(i)}
              onAgent={() => onAgent(i)}
              onCopy={onCopy}
            >
              <button
                className="flex h-6 w-full items-center gap-1.5 rounded-[4px] pr-1.5 pl-[21px] text-left text-fg-1 hover:bg-bg-3"
                title={tooltip(t, i, tracker, linked.has(i.key))}
                onClick={() => onBranch(i)}
              >
                <CircleDot size={13} className="shrink-0 text-success" />
                <span className="min-w-0 flex-1 truncate">
                  <span className="text-fg-3">{issueRef(i.key)}</span> {i.title}
                </span>
                {linked.has(i.key) && (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                    aria-label={t("issues.hasBranch")}
                  />
                )}
                {me && i.assignees.includes(me) && (
                  <span
                    className="shrink-0 rounded-full bg-bg-3 px-1 text-[0.769rem] text-fg-2"
                    aria-label={t("issues.assignedToMe")}
                  >
                    {t("issues.me")}
                  </span>
                )}
                {i.comments > 0 && (
                  <span className="flex shrink-0 items-center gap-0.5 text-[0.769rem] text-fg-3">
                    <MessageSquare size={10} />
                    {i.comments}
                  </span>
                )}
              </button>
            </IssueMenu>
          ))
        ))}
    </section>
  );
}

function tooltip(t: TFunction, i: Issue, tracker: IssueTracker, hasBranch: boolean) {
  const lines = [`${issueRef(i.key)} ${i.title}`];
  if (i.author) lines.push(t("issues.openedBy", { author: i.author }));
  if (i.assignees.length) lines.push(t("issues.assignees", { names: i.assignees.join(", ") }));
  if (i.labels.length) lines.push(i.labels.map((l) => l.name).join(", "));
  lines.push(hasBranch ? t("issues.hasBranch") : t("issues.clickToBranch"));
  lines.push(tracker.name);
  return lines.join("\n");
}
