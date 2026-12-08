import { describe, expect, it } from "vitest";
import type { RebaseAction } from "../../ipc";
import { buildGroups, buildSteps, type EditorItem } from "./plan";

/** Newest first, like the editor list. */
const list = (...specs: [string, RebaseAction, string?][]): EditorItem[] =>
  specs.map(([sha, action, edited]) => ({
    sha,
    summary: `msg ${sha}`,
    message: `msg ${sha}`,
    author: "Dev",
    action,
    edited: edited ?? null,
  }));

describe("buildGroups", () => {
  it("keeps one result commit per pick, oldest first", () => {
    const g = buildGroups(list(["c", "pick"], ["b", "drop"], ["a", "pick"]));
    expect(g.error).toBe(false);
    expect(g.list.map((x) => x.base)).toEqual([2, 0]);
  });

  it("squashes into the older commit below and joins squash messages, not fixups", () => {
    const g = buildGroups(list(["d", "fixup"], ["c", "squash"], ["b", "pick"], ["a", "pick"]));
    expect(g.list).toHaveLength(2);
    expect(g.list[1]?.members).toEqual([2, 1, 0]);
    expect(g.list[1]?.message).toBe("msg b\n\nmsg c");
  });

  it("flags a squash with nothing below it", () => {
    expect(buildGroups(list(["b", "pick"], ["a", "squash"])).error).toBe(true);
    expect(buildGroups(list(["b", "squash"], ["a", "drop"])).error).toBe(true);
  });

  it("uses the edited message of the group", () => {
    const g = buildGroups(list(["b", "squash"], ["a", "reword", "new"]));
    expect(g.list[0]?.message).toBe("new");
    expect(g.list[0]?.edited).toBe(true);
  });
});

describe("buildSteps", () => {
  it("sends every commit oldest first with the message on the group's last commit", () => {
    const items = list(["d", "pick"], ["c", "squash"], ["b", "pick", "edited b"], ["a", "drop"]);
    expect(buildSteps(items)).toEqual([
      { sha: "a", action: "drop" },
      { sha: "b", action: "pick" },
      { sha: "c", action: "squash", message: "edited b" },
      { sha: "d", action: "pick" },
    ]);
  });

  it("puts a reword's message on the reword itself", () => {
    expect(buildSteps(list(["b", "pick"], ["a", "reword", "x"]))).toEqual([
      { sha: "a", action: "reword", message: "x" },
      { sha: "b", action: "pick" },
    ]);
  });
});
