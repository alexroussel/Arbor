import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  AlarmClock,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDot,
  CircleX,
  Copy,
  ExternalLink,
  FolderGit2,
  GitPullRequest,
  GitPullRequestDraft,
  Inbox,
  MessageSquare,
  MoreHorizontal,
  Pin,
  PinOff,
  RefreshCw,
  Search,
} from "lucide-react";
import type { InboxItem } from "../../ipc";
import { getBackend, unwrap } from "../../ipc";
import { useUi } from "../../app/store";
import { Tip } from "../../components/Tip";
import { toast } from "../../components/Toaster";
import { copyText } from "../../lib/clipboard";
import { openExternal } from "../../lib/openUrl";
import { relativeTime, useNow } from "../../lib/time";
import { ProviderBadge } from "../integrations/ProviderBadge";
import { usePullView } from "../pulls/usePulls";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { useAccounts } from "../integrations/useAccounts";
import {
  DAY_MS,
  repoKey,
  sectionsOf,
  useInbox,
  useInboxMarks,
  useLoadInboxMarks,
  type InboxFilter,
  type SectionId,
} from "./useInbox";

const menuItem =
  "flex h-7 cursor-default items-center gap-2 rounded-[4px] px-2 outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-fg";

/** Pull requests and issues that concern the user, across every connected account. */
export function InboxView() {
  const { t } = useTranslation();
  useLoadInboxMarks();
  const inbox = useInbox();
  const { accounts } = useAccounts();
  const pins = useInboxMarks((s) => s.pins);
  const snoozes = useInboxMarks((s) => s.snoozes);
  const now = useNow(60_000);
  const [filter, setFilter] = useState<InboxFilter>({
    text: "",
    kind: "all",
    repo: null,
    showSnoozed: false,
  });
  const [collapsed, setCollapsed] = useState<Set<SectionId>>(new Set());
  const items = useMemo(() => inbox.data?.items ?? [], [inbox.data]);
  const { sections, snoozed } = useMemo(
    () => sectionsOf(items, { pins, snoozes }, filter, now),
    [items, pins, snoozes, filter, now],
  );
  const repos = useMemo(() => {
    const seen = new Map<string, InboxItem>();
    for (const i of items) if (!seen.has(repoKey(i))) seen.set(repoKey(i), i);
    return [...seen.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [items]);
  const failures = (inbox.data?.failures ?? []).map((f) => {
    const a = accounts.find((x) => x.id === f.accountId);
    return { ...f, account: a ? `${a.login} (${a.host.replace(/^https?:\/\//, "")})` : "?" };
  });

  const segment = (kind: InboxFilter["kind"], label: string) => (
    <button
      onClick={() => setFilter((f) => ({ ...f, kind }))}
      aria-pressed={filter.kind === kind}
      className={`rounded-[4px] px-2 py-0.5 ${filter.kind === kind ? "bg-bg-4 text-fg-0" : "text-fg-2 hover:text-fg-0"}`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-5 py-3">
        <Inbox size={16} className="text-fg-2" />
        <h1 className="mr-2 text-[1.077rem] font-semibold">{t("inbox.title")}</h1>
        <label className="flex h-7 w-64 items-center gap-1.5 rounded-ui bg-bg-2 px-2 text-fg-2 focus-within:ring-1 focus-within:ring-accent">
          <Search size={13} />
          <input
            value={filter.text}
            onChange={(e) => setFilter((f) => ({ ...f, text: e.target.value }))}
            placeholder={t("inbox.filter")}
            aria-label={t("inbox.filter")}
            className="min-w-0 flex-1 bg-transparent text-fg-0 outline-none placeholder:text-fg-3"
          />
        </label>
        <div className="flex items-center gap-0.5 rounded-ui bg-bg-2 p-0.5 text-[0.923rem]">
          {segment("all", t("inbox.kind.all"))}
          {segment("pull", t("inbox.kind.pull"))}
          {segment("issue", t("inbox.kind.issue"))}
        </div>
        <select
          value={filter.repo ?? ""}
          onChange={(e) => setFilter((f) => ({ ...f, repo: e.target.value || null }))}
          aria-label={t("inbox.repository")}
          className="h-7 max-w-56 rounded-ui bg-bg-2 px-2 text-fg-1 outline-none"
        >
          <option value="">{t("inbox.allRepositories")}</option>
          {repos.map(([key, i]) => (
            <option key={key} value={key}>
              {i.repo}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-fg-2">
          <input
            type="checkbox"
            checked={filter.showSnoozed}
            onChange={(e) => setFilter((f) => ({ ...f, showSnoozed: e.target.checked }))}
          />
          {t("inbox.showSnoozed", { count: snoozed })}
        </label>
        <div className="ml-auto flex items-center gap-2 text-fg-3">
          {inbox.dataUpdatedAt > 0 && (
            <span>{t("inbox.updated", { when: relativeTime(t, inbox.dataUpdatedAt, now) })}</span>
          )}
          <Tip label={t("inbox.refresh")}>
            <button
              onClick={() => void inbox.refetch()}
              disabled={!inbox.enabled || inbox.isFetching}
              aria-label={t("inbox.refresh")}
              className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0 disabled:opacity-40"
            >
              <RefreshCw
                size={14}
                className={inbox.isFetching ? "animate-spin motion-reduce:animate-none" : ""}
              />
            </button>
          </Tip>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
        {failures.map((f) => (
          <div
            key={f.accountId}
            className="mb-3 rounded-ui bg-[color-mix(in_oklab,var(--color-danger)_14%,transparent)] px-3 py-2 text-fg-1"
          >
            {t("inbox.failed", { account: f.account, message: f.message })}
          </div>
        ))}
        {!inbox.enabled ? (
          <Empty
            title={t("inbox.noAccount")}
            hint={t("inbox.noAccountHint")}
            action={
              <button
                onClick={() => useUi.getState().openPrefs("integrations")}
                className="rounded-ui bg-accent px-3 py-1.5 text-accent-fg hover:opacity-90"
              >
                {t("inbox.connect")}
              </button>
            }
          />
        ) : inbox.isPending ? (
          <div className="space-y-2" aria-busy>
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="h-10 animate-pulse rounded-ui bg-bg-2" />
            ))}
          </div>
        ) : inbox.isError ? (
          <ErrorNote error={inbox.error} />
        ) : sections.length === 0 ? (
          <Empty
            title={items.length === 0 ? t("inbox.empty") : t("inbox.noMatch")}
            hint={items.length === 0 ? t("inbox.emptyHint") : undefined}
          />
        ) : (
          sections.map((s) => {
            const closed = collapsed.has(s.id);
            return (
              <section key={s.id} className="mb-3">
                <button
                  onClick={() =>
                    setCollapsed((c) => {
                      const next = new Set(c);
                      if (next.has(s.id)) next.delete(s.id);
                      else next.add(s.id);
                      return next;
                    })
                  }
                  aria-expanded={!closed}
                  className="flex w-full items-center gap-1.5 py-1 text-[0.846rem] font-semibold tracking-wide text-fg-2 uppercase hover:text-fg-0"
                >
                  {closed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  {t(`inbox.group.${s.id}`)}
                  <span className="rounded-full bg-bg-3 px-1.5 text-fg-1">{s.items.length}</span>
                </button>
                {!closed && (
                  <ul className="overflow-hidden rounded-ui bg-bg-2">
                    {s.items.map((i) => (
                      <Row
                        key={i.id}
                        item={i}
                        now={now}
                        pinned={pins.includes(i.id)}
                        snoozedUntil={snoozes[i.id] ?? null}
                      />
                    ))}
                  </ul>
                )}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}

function Empty({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mx-auto mt-16 flex max-w-md flex-col items-center gap-2 text-center">
      <Inbox size={28} className="text-fg-3" />
      <p className="font-medium text-fg-1">{title}</p>
      {hint && <p className="text-fg-3">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

function ErrorNote({ error }: { error: unknown }) {
  const errorMessage = useErrorMessage();
  return <p className="text-danger">{errorMessage(error)}</p>;
}

function KindIcon({ item }: { item: InboxItem }) {
  if (item.kind === "issue") return <CircleDot size={14} className="shrink-0 text-success" />;
  if (item.draft) return <GitPullRequestDraft size={14} className="shrink-0 text-fg-3" />;
  return <GitPullRequest size={14} className="shrink-0 text-success" />;
}

function Checks({ item }: { item: InboxItem }) {
  const { t } = useTranslation();
  if (!item.checks) return null;
  const label = t(`pulls.checks.${item.checks}`);
  const icon =
    item.checks === "success" ? (
      <CircleCheck size={13} className="text-success" />
    ) : item.checks === "failure" ? (
      <CircleX size={13} className="text-danger" />
    ) : (
      <CircleDot size={13} className="text-warning" />
    );
  return (
    <Tip label={label}>
      <span aria-label={label} className="flex">
        {icon}
      </span>
    </Tip>
  );
}

/** Opens the item's local clone in a tab, and a GitHub pull request in its view there. */
function useOpenLocal() {
  const errorMessage = useErrorMessage();
  return async (item: InboxItem) => {
    if (!item.localPath) return;
    try {
      const repo = unwrap(await (await getBackend()).commands.openRepository(item.localPath));
      useUi.getState().openRepoInTab(repo);
      if (item.kind === "pull" && item.provider === "github")
        usePullView.getState().show(repo.path, Number(item.key));
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    }
  };
}

function Row({
  item,
  now,
  pinned,
  snoozedUntil,
}: {
  item: InboxItem;
  now: number;
  pinned: boolean;
  snoozedUntil: number | null;
}) {
  const { t, i18n } = useTranslation();
  const openLocal = useOpenLocal();
  const { togglePin, snooze } = useInboxMarks.getState();
  const ref =
    item.provider === "jira"
      ? item.key
      : `${item.kind === "pull" && item.provider === "gitlab" ? "!" : "#"}${item.key}`;
  const updated = Date.parse(item.updatedAt);
  const open = () => (item.localPath ? void openLocal(item) : void openExternal(item.url));
  const snoozed = snoozedUntil !== null && snoozedUntil > now;

  return (
    <li className="group flex h-11 items-center gap-2.5 border-b border-line px-3 last:border-b-0 hover:bg-bg-3">
      <ProviderBadge kind={item.provider} size={16} />
      <KindIcon item={item} />
      <button
        onClick={open}
        className="flex min-w-0 flex-1 items-baseline gap-2 text-left"
        title={item.localPath ? t("inbox.openLocal") : t("inbox.openWeb")}
      >
        <span className="shrink-0 font-mono text-[0.846rem] text-fg-3">{item.repo}</span>
        <span className="shrink-0 font-mono text-[0.846rem] text-fg-2">{ref}</span>
        <span className="truncate text-fg-0">{item.title}</span>
      </button>
      {pinned && <Pin size={12} className="shrink-0 text-accent" aria-label={t("inbox.pinned")} />}
      {snoozed && (
        <Tip
          label={t("inbox.snoozedUntil", {
            when: new Date(snoozedUntil).toLocaleString(i18n.language, {
              weekday: "short",
              hour: "2-digit",
              minute: "2-digit",
            }),
          })}
        >
          <AlarmClock size={12} className="shrink-0 text-warning" />
        </Tip>
      )}
      <Checks item={item} />
      {item.comments > 0 && (
        <span className="flex shrink-0 items-center gap-1 text-fg-3">
          <MessageSquare size={12} /> {item.comments}
        </span>
      )}
      {item.author && (
        <span className="w-28 shrink-0 truncate text-right text-fg-2">{item.author}</span>
      )}
      <span className="w-28 shrink-0 text-right text-fg-3">
        {Number.isNaN(updated) ? "" : relativeTime(t, updated, now, i18n.language)}
      </span>
      <div className="flex shrink-0 items-center gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
        {item.localPath && (
          <Tip label={t("inbox.openLocal")}>
            <button
              onClick={() => void openLocal(item)}
              aria-label={t("inbox.openLocal")}
              className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-4 hover:text-fg-0"
            >
              <FolderGit2 size={14} />
            </button>
          </Tip>
        )}
        <Tip label={pinned ? t("inbox.unpin") : t("inbox.pin")}>
          <button
            onClick={() => togglePin(item.id)}
            aria-label={pinned ? t("inbox.unpin") : t("inbox.pin")}
            className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-4 hover:text-fg-0"
          >
            {pinned ? <PinOff size={14} /> : <Pin size={14} />}
          </button>
        </Tip>
        <Menu.Root>
          <Menu.Trigger
            aria-label={t("inbox.more")}
            className="rounded-[4px] p-1 text-fg-2 outline-none hover:bg-bg-4 hover:text-fg-0"
          >
            <MoreHorizontal size={14} />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content
              align="end"
              className="z-50 min-w-52 rounded-ui bg-bg-2 p-1 text-[0.923rem] shadow-ui ring-1 ring-[var(--border-strong)]"
            >
              {item.localPath && (
                <Menu.Item className={menuItem} onSelect={() => void openLocal(item)}>
                  <FolderGit2 size={14} /> {t("inbox.openLocal")}
                </Menu.Item>
              )}
              <Menu.Item className={menuItem} onSelect={() => void openExternal(item.url)}>
                <ExternalLink size={14} /> {t("inbox.openWeb")}
              </Menu.Item>
              <Menu.Item
                className={menuItem}
                onSelect={() =>
                  void copyText(item.url).then((ok) => ok && toast.success(t("inbox.copied")))
                }
              >
                <Copy size={14} /> {t("inbox.copyLink")}
              </Menu.Item>
              <Menu.Separator className="my-1 h-px bg-line" />
              <Menu.Item className={menuItem} onSelect={() => togglePin(item.id)}>
                {pinned ? <PinOff size={14} /> : <Pin size={14} />}
                {pinned ? t("inbox.unpin") : t("inbox.pin")}
              </Menu.Item>
              {snoozed ? (
                <Menu.Item className={menuItem} onSelect={() => snooze(item.id, null)}>
                  <AlarmClock size={14} /> {t("inbox.unsnooze")}
                </Menu.Item>
              ) : (
                <>
                  <Menu.Item className={menuItem} onSelect={() => snooze(item.id, now + DAY_MS)}>
                    <AlarmClock size={14} /> {t("inbox.snoozeDay")}
                  </Menu.Item>
                  <Menu.Item
                    className={menuItem}
                    onSelect={() => snooze(item.id, now + 7 * DAY_MS)}
                  >
                    <AlarmClock size={14} /> {t("inbox.snoozeWeek")}
                  </Menu.Item>
                </>
              )}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </div>
    </li>
  );
}
