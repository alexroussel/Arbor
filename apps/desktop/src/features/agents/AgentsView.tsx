import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  ArrowDown,
  ArrowUp,
  Bot,
  Copy,
  FileDiff,
  FolderOpen,
  GitBranch,
  MessageSquarePlus,
  MoreHorizontal,
  Play,
  Plus,
  Search,
  SquareTerminal,
  Trash2,
  Unlink,
} from "lucide-react";
import { Button } from "@arbor/ui";
import { Skeleton } from "@arbor/ui";
import { toast } from "../../components/Toaster";
import { confirmDialog } from "../../components/Prompt";
import { getBackend, unwrap, type AgentCard } from "../../ipc";
import { relativeTime } from "../../lib/time";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { issueRef } from "../issues/useIssues";
import { worktreesKey } from "../repo/useRepoData";
import { getVersion, sessionByKey, subscribe } from "../terminal/sessions";
import { AgentLaunchError, showAgentTerminal, startAgent } from "./start";
import {
  AGENT_FILTERS,
  AGENT_SORTS,
  arrange,
  liveState,
  type AgentFilter,
  type AgentSort,
  type LiveState,
} from "./status";
import { useAgentsUi } from "./store";
import { agentSessionsKey, useAgentClis, useAgentSessions } from "./useAgents";
import { plainInput } from "../../lib/plainInput";

const stateClass: Record<LiveState, string> = {
  working: "bg-accent text-accent-fg",
  waiting: "bg-warning text-black",
  ready: "bg-bg-4 text-fg-0",
  done: "bg-success text-black",
  idle: "bg-bg-4 text-fg-1",
  stopped: "bg-bg-3 text-fg-2",
  missing: "bg-danger/20 text-danger",
};

const itemClass =
  "flex h-7 cursor-default items-center gap-2 rounded-[4px] px-2 text-fg-0 outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-fg data-[disabled]:opacity-40";

/** The Agents view: one card per agent session, each in a worktree of its own. */
export default function AgentsView({
  path,
  onOpenRepo,
}: {
  path: string;
  onOpenRepo: (path: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const sessions = useAgentSessions(path, true);
  const clis = useAgentClis();
  const terminals = useAgentsUi((s) => s.terminals);
  useSyncExternalStore(subscribe, getVersion);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AgentFilter>("all");
  const [sort, setSort] = useState<AgentSort>("status");
  // Re-render every second or so: "working" without hooks means recent output.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1500);
    return () => clearInterval(id);
  }, []);

  const termOf = (card: AgentCard) => {
    const key = terminals[card.session.id];
    const s = key ? sessionByKey(key) : undefined;
    return s ? { key: s.key, alive: !s.exited, lastOutput: s.lastOutput } : null;
  };
  const shown = (sessions.data ?? []).map((card) => ({
    card,
    state: liveState(card, termOf(card), now),
  }));
  const list = arrange(shown, query, filter, sort);
  const counts = {
    active: shown.filter((s) => !["stopped", "missing"].includes(s.state)).length,
    waiting: shown.filter((s) => s.state === "waiting").length,
  };
  const nameOf = (id: string) => clis.data?.find((c) => c.id === id)?.name ?? id;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: agentSessionsKey(path) });
    void qc.invalidateQueries({ queryKey: worktreesKey(path) });
  };

  const start = async (card: AgentCard, resume: boolean) => {
    try {
      await startAgent(path, card.session, { resume });
    } catch (e) {
      toast.error(
        e instanceof AgentLaunchError
          ? t("agents.cannotType", { program: e.message })
          : errorMessage(e),
      );
    }
  };
  const remove = async (card: AgentCard, withWorktree: boolean) => {
    const s = card.session;
    const ok = await confirmDialog({
      title: withWorktree
        ? t("agents.removeWithWorktreeTitle", { title: s.title })
        : t("agents.forgetTitle", { title: s.title }),
      body: withWorktree
        ? t("agents.removeWithWorktreeBody", { branch: s.branch })
        : t("agents.forgetBody", { path: s.worktree }),
      confirm: withWorktree ? t("agents.removeWithWorktree") : t("agents.forget"),
      danger: withWorktree,
    });
    if (!ok) return;
    try {
      unwrap(await (await getBackend()).commands.removeAgentSession(path, s.id, withWorktree));
      toast.success(t("agents.removed", { title: s.title }));
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    }
    refresh();
  };
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text).then(() => toast.success(t("agents.copied")));
  };

  return (
    <div className="flex h-full flex-col bg-bg-0" data-testid="agents-view">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-bg-1 px-3">
        <Bot size={15} className="text-fg-2" />
        <span className="min-w-0 truncate whitespace-nowrap text-fg-2">
          {t("agents.summary", { count: shown.length, active: counts.active })}
        </span>
        <label className="ml-auto flex h-7 w-44 shrink-0 items-center gap-1.5 rounded-ui bg-bg-2 px-2 ring-accent focus-within:ring-1">
          <Search size={13} className="text-fg-3" />
          <input
            {...plainInput}
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-3"
            placeholder={t("agents.search")}
            aria-label={t("agents.search")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div
          role="tablist"
          aria-label={t("agents.filter")}
          className="flex shrink-0 rounded-ui bg-bg-2 p-0.5"
        >
          {AGENT_FILTERS.map((f) => (
            <button
              key={f}
              role="tab"
              aria-selected={filter === f}
              className={`rounded-[4px] px-2 py-0.5 ${
                filter === f ? "bg-bg-4 text-fg-0" : "text-fg-2 hover:text-fg-0"
              }`}
              onClick={() => setFilter(f)}
            >
              {t(`agents.filters.${f}`)}
              {f === "waiting" && counts.waiting > 0 && (
                <span className="ml-1 rounded-full bg-warning px-1 text-[0.769rem] text-black">
                  {counts.waiting}
                </span>
              )}
            </button>
          ))}
        </div>
        <select
          className="h-7 shrink-0 rounded-ui bg-bg-2 px-1.5 text-fg-1 outline-none"
          aria-label={t("agents.sort")}
          value={sort}
          onChange={(e) => setSort(e.target.value as AgentSort)}
        >
          {AGENT_SORTS.map((s) => (
            <option key={s} value={s}>
              {t(`agents.sorts.${s}`)}
            </option>
          ))}
        </select>
        <Button
          variant="primary"
          size="sm"
          onClick={() => useAgentsUi.getState().openDialog(path)}
          data-testid="new-agent"
          className="shrink-0 whitespace-nowrap"
        >
          <Plus size={14} /> {t("agents.new")}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {sessions.isPending ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(19rem,1fr))] gap-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-40" />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <div className="mx-auto mt-16 max-w-md text-center text-fg-2">
            <Bot size={28} className="mx-auto mb-3 text-fg-3" />
            <p className="mb-1 font-medium text-fg-0">{t("agents.emptyTitle")}</p>
            <p className="mb-4">{t("agents.emptyBody")}</p>
            <Button variant="primary" onClick={() => useAgentsUi.getState().openDialog(path)}>
              <Plus size={14} /> {t("agents.new")}
            </Button>
          </div>
        ) : list.length === 0 ? (
          <p className="mt-10 text-center text-fg-2">{t("panel.noMatch")}</p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(19rem,1fr))] gap-3">
            {list.map(({ card, state }) => {
              const s = card.session;
              const term = termOf(card);
              return (
                <article
                  key={s.id}
                  data-agent={s.id}
                  data-state={state}
                  className={`flex flex-col gap-2 rounded-ui border bg-bg-1 p-3 ${
                    state === "waiting" ? "border-warning" : "border-border"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[0.846rem] font-medium whitespace-nowrap ${stateClass[state]}`}
                    >
                      {state === "working" && (
                        <span className="size-1.5 animate-pulse rounded-full bg-current motion-reduce:animate-none" />
                      )}
                      {t(`agents.states.${state}`)}
                    </span>
                    <span className="truncate text-fg-2">{nameOf(s.agent)}</span>
                    <span
                      className="ml-auto shrink-0 text-[0.846rem] text-fg-3"
                      title={new Date(s.created).toLocaleString(i18n.language)}
                    >
                      {relativeTime(t, s.created, now, i18n.language)}
                    </span>
                    <CardMenu
                      trigger={
                        <button
                          aria-label={t("agents.menu")}
                          className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
                        >
                          <MoreHorizontal size={15} />
                        </button>
                      }
                    >
                      <MenuItem
                        icon={<MessageSquarePlus size={13} />}
                        disabled={!card.exists || !!term?.alive}
                        onSelect={() => void start(card, false)}
                      >
                        {t("agents.startNew")}
                      </MenuItem>
                      <MenuItem
                        icon={<FolderOpen size={13} />}
                        disabled={!card.exists}
                        onSelect={() => onOpenRepo(s.worktree)}
                      >
                        {t("agents.openWorktree")}
                      </MenuItem>
                      <MenuItem icon={<Copy size={13} />} onSelect={() => copy(s.worktree)}>
                        {t("agents.copyPath")}
                      </MenuItem>
                      <MenuItem icon={<GitBranch size={13} />} onSelect={() => copy(s.branch)}>
                        {t("agents.copyBranch")}
                      </MenuItem>
                      <Menu.Separator className="my-1 h-px bg-[var(--border)]" />
                      <MenuItem
                        icon={<Unlink size={13} />}
                        onSelect={() => void remove(card, false)}
                      >
                        {t("agents.forget")}
                      </MenuItem>
                      <MenuItem
                        icon={<Trash2 size={13} />}
                        danger
                        disabled={!!term?.alive}
                        onSelect={() => void remove(card, true)}
                      >
                        {t("agents.removeWithWorktree")}
                      </MenuItem>
                    </CardMenu>
                  </div>
                  <h3 className="truncate text-[1rem] font-semibold" title={s.title}>
                    {s.title}
                  </h3>
                  <div className="flex min-w-0 items-center gap-2 text-fg-1">
                    <GitBranch size={13} className="shrink-0 text-fg-3" />
                    <span className="truncate font-mono text-[0.923rem]" title={s.branch}>
                      {s.branch}
                    </span>
                    {s.issue && (
                      <span className="shrink-0 rounded-[4px] bg-bg-3 px-1 text-[0.846rem]">
                        {issueRef(s.issue)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-[0.923rem] text-fg-2">
                    <span
                      className="flex items-center gap-0.5"
                      title={t("agents.aheadHint", { count: card.ahead, base: s.base })}
                    >
                      <ArrowUp size={12} />
                      {card.ahead}
                    </span>
                    <span
                      className="flex items-center gap-0.5"
                      title={t("agents.behindHint", { count: card.behind, base: s.base })}
                    >
                      <ArrowDown size={12} />
                      {card.behind}
                    </span>
                    <span className="flex items-center gap-1">
                      <FileDiff size={12} />
                      {card.exists
                        ? t("agents.changes", { count: card.changes })
                        : t("agents.gone")}
                    </span>
                  </div>
                  <p
                    className="min-h-[1.25rem] truncate text-fg-2"
                    title={card.lastCommit ?? undefined}
                  >
                    {card.lastCommit && card.ahead > 0
                      ? card.lastCommit
                      : t("agents.noCommit", { base: s.base })}
                  </p>
                  <div className="mt-auto flex gap-1.5">
                    {term?.alive ? (
                      <Button size="sm" onClick={() => showAgentTerminal(path, term.key)}>
                        <SquareTerminal size={13} /> {t("agents.showTerminal")}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        disabled={!card.exists}
                        onClick={() => void start(card, true)}
                        title={t("agents.resumeHint")}
                      >
                        <Play size={13} /> {t("agents.resume")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!card.exists}
                      onClick={() => onOpenRepo(s.worktree)}
                    >
                      <FolderOpen size={13} /> {t("agents.open")}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function CardMenu({ trigger, children }: { trigger: ReactNode; children: ReactNode }) {
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="end"
          sideOffset={4}
          className="z-50 min-w-56 rounded-ui bg-bg-2 p-1 text-[0.923rem] shadow-ui ring-1 ring-[var(--border-strong)]"
        >
          {children}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

function MenuItem({
  icon,
  children,
  onSelect,
  danger,
  disabled,
}: {
  icon: ReactNode;
  children: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <Menu.Item
      className={`${itemClass} ${danger ? "text-danger data-[highlighted]:bg-danger data-[highlighted]:text-white" : ""}`}
      onSelect={onSelect}
      disabled={disabled}
    >
      <span className="flex w-4 justify-center">{icon}</span>
      {children}
    </Menu.Item>
  );
}
