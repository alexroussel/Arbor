import { describe, expect, it } from "vitest";
import type { AgentCard } from "../../ipc";
import { arrange, liveState, type Shown } from "./status";

const card = (id: number, title: string, extra: Partial<AgentCard> = {}): AgentCard => ({
  session: {
    id,
    repo: "/r",
    worktree: `/r-${id}`,
    branch: `agent/${title.toLowerCase()}`,
    base: "main",
    title,
    agent: "claude",
    issue: id === 2 ? "28" : null,
    statusHooks: true,
    created: id * 1000,
  },
  exists: true,
  changes: 0,
  ahead: 0,
  behind: 0,
  lastCommit: null,
  lastCommitAt: null,
  status: null,
  ...extra,
});

describe("agent card state", () => {
  it("trusts the hooks while the terminal runs, else guesses from output", () => {
    const now = 1_000_000_000;
    const waiting = card(1, "A", { status: { state: "waiting", at: 1 } });
    expect(liveState(waiting, { alive: true, lastOutput: 0 }, now)).toBe("waiting");
    expect(liveState(waiting, null, now)).toBe("stopped");
    const outside = card(1, "A", { status: { state: "working", at: now - 60_000 } });
    expect(liveState(outside, null, now)).toBe("working");
    const done = card(1, "A", { status: { state: "done", at: now - 1000 } });
    expect(liveState(done, null, now)).toBe("stopped");
    expect(liveState(card(1, "A"), { alive: true, lastOutput: now - 1000 }, now)).toBe("working");
    expect(liveState(card(1, "A"), { alive: true, lastOutput: now - 9000 }, now)).toBe("idle");
    const ended = card(1, "A", { status: { state: "ended", at: 1 } });
    expect(liveState(ended, { alive: true, lastOutput: 0 }, now)).toBe("idle");
    expect(liveState(card(1, "A", { exists: false }), null, now)).toBe("missing");
  });

  it("searches, filters and sorts", () => {
    const list: Shown[] = [
      { card: card(1, "Beta"), state: "working" },
      { card: card(2, "Alpha"), state: "waiting" },
      { card: card(3, "Gamma"), state: "stopped" },
    ];
    const titles = (l: Shown[]) => l.map((s) => s.card.session.title);
    expect(titles(arrange(list, "", "all", "recent"))).toEqual(["Gamma", "Alpha", "Beta"]);
    expect(titles(arrange(list, "", "all", "status"))).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(titles(arrange(list, "", "all", "name"))).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(titles(arrange(list, "", "active", "name"))).toEqual(["Alpha", "Beta"]);
    expect(titles(arrange(list, "#28", "all", "name"))).toEqual(["Alpha"]);
    expect(titles(arrange(list, "agent/gam", "stopped", "name"))).toEqual(["Gamma"]);
  });
});
