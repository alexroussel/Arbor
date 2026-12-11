import { useTranslation } from "react-i18next";
import { Inbox } from "lucide-react";
import { useUi } from "../../app/store";
import { Tip } from "../../components/Tip";
import { useNow } from "../../lib/time";
import { inboxSummary, useInbox, useInboxMarks, useLoadInboxMarks } from "./useInbox";

/** Status-bar summary of the inbox; shown once a GitHub, GitLab or Jira account is connected. */
export function InboxSummary() {
  const { t } = useTranslation();
  useLoadInboxMarks();
  const inbox = useInbox();
  const pins = useInboxMarks((s) => s.pins);
  const snoozes = useInboxMarks((s) => s.snoozes);
  const now = useNow(60_000);
  if (!inbox.enabled) return null;
  const items = inbox.data?.items ?? [];
  const n = inboxSummary(items, { pins, snoozes }, now);
  const label = inbox.data
    ? n.review > 0
      ? t("inbox.summary.review", { count: n.review })
      : t("inbox.summary.items", { count: n.total })
    : t("inbox.title");
  const tip = inbox.data
    ? [
        t("inbox.summary.review", { count: n.review }),
        t("inbox.summary.blocked", { count: n.blocked }),
        t("inbox.summary.items", { count: n.total }),
      ].join(" · ")
    : t("inbox.title");
  return (
    <Tip side="top" label={tip}>
      <button
        onClick={() => useUi.getState().openInbox()}
        className="flex items-center gap-1.5 rounded-[4px] px-1.5 py-0.5 hover:bg-bg-3 hover:text-fg-0"
      >
        <Inbox size={12} />
        {label}
        {n.blocked > 0 && <span className="h-1.5 w-1.5 rounded-full bg-danger" aria-hidden />}
      </button>
    </Tip>
  );
}
