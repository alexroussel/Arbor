import type { AgentCard } from "../../ipc";

/** What a card shows: the hooks' state while the agent's terminal runs, else a guess. */
export type LiveState = "working" | "waiting" | "ready" | "done" | "idle" | "stopped" | "missing";

/** The agent's terminal in this run of Arbor, if any. */
export interface TermInfo {
  alive: boolean;
  /** Last output, ms. */
  lastOutput: number;
}

/** Output in the last few seconds counts as working when there are no hooks. */
export const QUIET_MS = 4000;

/** Without a terminal here, a hook state this recent still counts (an agent started outside). */
export const HOOK_FRESH_MS = 10 * 60_000;

export function liveState(card: AgentCard, term: TermInfo | null, now: number): LiveState {
  if (!card.exists) return "missing";
  const hook = card.status;
  if (!term?.alive) {
    const running = hook && ["ready", "working", "waiting"].includes(hook.state);
    return running && now - hook.at < HOOK_FRESH_MS ? hook.state : "stopped";
  }
  if (hook && hook.state !== "ended") return hook.state;
  return now - term.lastOutput < QUIET_MS ? "working" : "idle";
}

/** Needs the user first, then busy, then the rest. */
const ORDER: LiveState[] = ["waiting", "working", "ready", "done", "idle", "stopped", "missing"];
export const statePriority = (s: LiveState) => ORDER.indexOf(s);

export type AgentFilter = "all" | "active" | "waiting" | "stopped";
export const AGENT_FILTERS: AgentFilter[] = ["all", "active", "waiting", "stopped"];

export function matchesFilter(state: LiveState, filter: AgentFilter) {
  if (filter === "all") return true;
  if (filter === "active") return state !== "stopped" && state !== "missing";
  if (filter === "waiting") return state === "waiting";
  return state === "stopped" || state === "missing";
}

export type AgentSort = "recent" | "status" | "name";
export const AGENT_SORTS: AgentSort[] = ["recent", "status", "name"];

export interface Shown {
  card: AgentCard;
  state: LiveState;
}

/** Cards matching `query` (title, branch, issue, agent) and `filter`, sorted. */
export function arrange(
  list: Shown[],
  query: string,
  filter: AgentFilter,
  sort: AgentSort,
): Shown[] {
  const q = query.trim().toLowerCase();
  const out = list.filter(({ card: { session: s }, state }) => {
    if (!matchesFilter(state, filter)) return false;
    if (!q) return true;
    return [s.title, s.branch, s.agent, s.issue ? `#${s.issue}` : ""].some((f) =>
      f.toLowerCase().includes(q),
    );
  });
  const byRecent = (a: Shown, b: Shown) => b.card.session.created - a.card.session.created;
  if (sort === "recent") out.sort(byRecent);
  if (sort === "status")
    out.sort((a, b) => statePriority(a.state) - statePriority(b.state) || byRecent(a, b));
  if (sort === "name") out.sort((a, b) => a.card.session.title.localeCompare(b.card.session.title));
  return out;
}
