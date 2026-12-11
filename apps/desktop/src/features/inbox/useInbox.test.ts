import { describe, expect, it } from "vitest";
import type { InboxItem } from "../../ipc";
import { inboxSummary, sectionsOf, type InboxFilter } from "./useInbox";

const item = (
  key: string,
  group: InboxItem["group"],
  extra: Partial<InboxItem> = {},
): InboxItem => ({
  id: `github:github.com/acme/api#${key}`,
  kind: group === "assigned" ? "issue" : "pull",
  group,
  accountId: 1,
  provider: "github",
  repo: "acme/api",
  key,
  title: `Item ${key}`,
  url: "",
  author: "ada",
  draft: false,
  checks: null,
  comments: 0,
  updatedAt: "",
  localPath: null,
  localRemote: null,
  ...extra,
});

const all: InboxFilter = { text: "", kind: "all", repo: null, showSnoozed: false };
const items = [
  item("1", "needsReview"),
  item("2", "checksFailing"),
  item("3", "assigned"),
  item("4", "needsReview", { repo: "lumen/web", id: "github:github.com/lumen/web#4" }),
];
const ids = (r: ReturnType<typeof sectionsOf>) =>
  r.sections.map((s) => `${s.id}:${s.items.map((i) => i.key).join(",")}`);

describe("sectionsOf", () => {
  it("groups items in order, pinned first, hiding snoozed ones", () => {
    const marks = { pins: [items[2]!.id], snoozes: { [items[3]!.id]: 2000 } };
    const r = sectionsOf(items, marks, all, 1000);
    expect(ids(r)).toEqual(["pinned:3", "needsReview:1", "checksFailing:2"]);
    expect(r.snoozed).toBe(1);
    expect(ids(sectionsOf(items, marks, { ...all, showSnoozed: true }, 1000))).toContain(
      "snoozed:4",
    );
    // An expired snooze wakes the item up.
    expect(ids(sectionsOf(items, marks, all, 3000))).toContain("needsReview:1,4");
  });

  it("filters by kind, repository and text", () => {
    const none = { pins: [], snoozes: {} };
    expect(ids(sectionsOf(items, none, { ...all, kind: "issue" }, 0))).toEqual(["assigned:3"]);
    expect(ids(sectionsOf(items, none, { ...all, repo: "github:lumen/web" }, 0))).toEqual([
      "needsReview:4",
    ]);
    expect(ids(sectionsOf(items, none, { ...all, text: "item 2" }, 0))).toEqual([
      "checksFailing:2",
    ]);
  });
});

describe("inboxSummary", () => {
  it("counts reviews and blocked pull requests that are awake", () => {
    const marks = { pins: [], snoozes: { [items[0]!.id]: 2000 } };
    expect(inboxSummary(items, marks, 1000)).toEqual({ review: 1, blocked: 1, total: 3 });
  });
});
