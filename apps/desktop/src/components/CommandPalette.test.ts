import { describe, expect, it } from "vitest";
import type { PaletteItem } from "../lib/commands";
import { usageScore } from "../lib/frequency";
import { rankPalette } from "./CommandPalette";

const item = (id: string, title: string, group: string, subtitle?: string): PaletteItem => ({
  id,
  title,
  group,
  subtitle,
  run: () => {},
});

const items = [
  item("cmd:pull", "Pull", "actions"),
  item("cmd:push", "Push", "actions"),
  item("branch:main", "main", "branches"),
  item("branch:feature", "feature/push-button", "branches"),
  item("file:a", "app.ts", "files", "src/app.ts · Unstaged files"),
];

describe("command palette ranking", () => {
  it("keeps sections together without a query, frequent entries first", () => {
    const now = Date.now();
    const usage = { "cmd:push": { count: 5, last: now } };
    const ranked = rankPalette(items, "", usage).map((r) => r.item.id);
    expect(ranked.slice(0, 2)).toEqual(["cmd:push", "cmd:pull"]);
    expect(ranked.indexOf("branch:main")).toBeLessThan(ranked.indexOf("file:a"));
  });

  it("filters fuzzily and boosts frequently used entries", () => {
    expect(rankPalette(items, "psh", {}).map((r) => r.item.id)).toEqual([
      "cmd:push",
      "branch:feature",
    ]);
    const usage = { "branch:feature": { count: 20, last: Date.now() } };
    expect(rankPalette(items, "push", usage)[0]?.item.id).toBe("branch:feature");
  });

  it("matches subtitles but ranks them after titles", () => {
    const ranked = rankPalette(items, "src", {});
    expect(ranked.map((r) => r.item.id)).toEqual(["file:a"]);
    expect(ranked[0]?.indices).toEqual([]);
  });

  it("decays usage with a one-week half-life", () => {
    const now = Date.now();
    const usage = { x: { count: 4, last: now - 7 * 86_400_000 } };
    expect(usageScore("x", usage, now)).toBeCloseTo(2);
    expect(usageScore("missing", usage, now)).toBe(0);
  });
});
