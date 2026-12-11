import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDot,
  CircleX,
  GitPullRequest,
  GitPullRequestDraft,
  Plus,
  RefreshCw,
} from "lucide-react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import type { HostedRepo, PullRequest, ReviewState } from "../../ipc";
import { fuzzyMatch } from "../../lib/fuzzy";
import { PullMenu } from "../repo/menus";
import { useErrorMessage } from "../welcome/useRepoActions";
import { orderStacks, stackParent } from "./stack";

const REVIEW_ORDER: ReviewState[] = ["changesRequested", "approved", "commented", "requested"];

/** The "Pull requests" section of the left panel. */
export function PullRequestSection({
  hosted,
  pulls,
  query,
  filter,
  currentBranch,
  onCreate,
  onCheckout,
  onOpen,
  onCopy,
  shownNumber,
}: {
  hosted: HostedRepo;
  pulls: PullRequest[];
  query: UseQueryResult<PullRequest[]>;
  filter: string;
  currentBranch: string | null;
  onCreate: () => void;
  onCheckout: (p: PullRequest) => void;
  onOpen: (p: PullRequest) => void;
  onCopy: (text: string) => void;
  /** The pull request shown in place of the graph. */
  shownNumber: number | null;
}) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const [open, setOpen] = useState(true);
  const text = filter.trim();
  const open_ = pulls.filter((p) => p.state === "open");
  // Filtered: a flat list of matches. Otherwise stacks stay together, indented.
  const shown = text
    ? open_
        .filter(
          (p) =>
            fuzzyMatch(text, p.title) !== null ||
            fuzzyMatch(text, p.headBranch) !== null ||
            String(p.number).startsWith(text.replace(/^#/, "")),
        )
        .map((pull) => ({ pull, depth: 0 }))
    : orderStacks(open_);

  return (
    <section className="mb-1" aria-label={t("pulls.section")}>
      <div className="group/header flex items-center">
        <button
          className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-[4px] px-1.5 text-[0.846rem] font-semibold tracking-wide text-fg-2 uppercase hover:text-fg-0"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <GitPullRequest size={12} />
          <span className="flex-1 text-left">{t("pulls.section")}</span>
          <span className="rounded-full bg-bg-3 px-1.5 font-medium tabular-nums">
            {open_.length}
          </span>
        </button>
        <button
          onClick={() => void query.refetch()}
          aria-label={t("pulls.reload")}
          title={t("pulls.reload")}
          disabled={query.isFetching}
          className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-fg-2 hover:bg-bg-3 hover:text-fg-0"
        >
          <RefreshCw size={12} className={query.isFetching ? "animate-spin" : ""} />
        </button>
        <button
          onClick={onCreate}
          aria-label={t("pulls.create")}
          title={t("pulls.create")}
          className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-fg-2 hover:bg-bg-3 hover:text-fg-0"
        >
          <Plus size={13} />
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
            {t("pulls.loadFailed")}
          </p>
        ) : shown.length === 0 ? (
          <p className="px-6 py-1 text-fg-3">{text ? t("panel.noMatch") : t("pulls.none")}</p>
        ) : (
          shown.map(({ pull: p, depth }) => (
            <PullMenu
              key={p.number}
              pull={p}
              onCheckout={() => onCheckout(p)}
              onOpen={() => onOpen(p)}
              onCopy={onCopy}
            >
              <button
                style={{ paddingLeft: 21 + depth * 12 }}
                className={`flex h-6 w-full items-center gap-1.5 rounded-[4px] pr-1.5 text-left hover:bg-bg-3 ${
                  !p.headFork && p.headBranch === currentBranch
                    ? "font-medium text-fg-0"
                    : "text-fg-1"
                } ${shownNumber === p.number ? "bg-bg-3" : ""}`}
                aria-current={shownNumber === p.number || undefined}
                title={tooltip(t, p, hosted, stackParent(open_, p))}
                onClick={() => onOpen(p)}
                onDoubleClick={() => onCheckout(p)}
              >
                {p.draft ? (
                  <GitPullRequestDraft size={13} className="shrink-0 text-fg-3" />
                ) : (
                  <GitPullRequest size={13} className="shrink-0 text-success" />
                )}
                <span className="min-w-0 flex-1 truncate">
                  <span className="text-fg-3">#{p.number}</span> {p.title}
                </span>
                <ReviewDot pull={p} />
                <ChecksIcon pull={p} />
              </button>
            </PullMenu>
          ))
        ))}
    </section>
  );
}

function tooltip(t: TFunction, p: PullRequest, hosted: HostedRepo, below: PullRequest | null) {
  const head = p.headFork ? `${p.headFork}:${p.headBranch}` : p.headBranch;
  const lines = [
    `#${p.number} ${p.title}`,
    `${head} → ${p.baseBranch}${p.author ? ` · ${p.author}` : ""}`,
  ];
  if (below) lines.push(t("pulls.stackedOn", { number: below.number }));
  if (p.draft) lines.push(t("pulls.isDraft"));
  if (p.checks) lines.push(t(`pulls.checks.${p.checks}`));
  for (const r of p.reviewers) lines.push(`${r.name}: ${t(`pulls.review.${r.state}`)}`);
  if (p.labels.length) lines.push(p.labels.map((l) => l.name).join(", "));
  lines.push(`${hosted.owner}/${hosted.name}`);
  return lines.join("\n");
}

function ChecksIcon({ pull }: { pull: PullRequest }) {
  const { t } = useTranslation();
  if (!pull.checks) return null;
  const label = t(`pulls.checks.${pull.checks}`);
  if (pull.checks === "success")
    return <CircleCheck size={12} className="shrink-0 text-success" aria-label={label} />;
  if (pull.checks === "failure")
    return <CircleX size={12} className="shrink-0 text-danger" aria-label={label} />;
  return <CircleDot size={12} className="shrink-0 text-warning" aria-label={label} />;
}

/** The most telling review state, as a small colored dot. */
function ReviewDot({ pull }: { pull: PullRequest }) {
  const { t } = useTranslation();
  const state = REVIEW_ORDER.find((s) => pull.reviewers.some((r) => r.state === s));
  if (!state || state === "commented") return null;
  const color =
    state === "approved" ? "bg-success" : state === "changesRequested" ? "bg-danger" : "bg-fg-3";
  return (
    <span
      className={`h-1.5 w-1.5 shrink-0 rounded-full ${color}`}
      aria-label={t(`pulls.review.${state}`)}
    />
  );
}
