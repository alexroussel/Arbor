import { beforeEach, describe, expect, it } from "vitest";
import { tabGroup, tabTitle, useUi, ZOOM_STEPS } from "./store";

const repo = (name: string, worktreeOf: string | null = null) => ({
  path: `/r/${name}`,
  name,
  headBranch: "main",
  isBare: false,
  worktreeOf,
});

describe("ui store", () => {
  beforeEach(() => {
    useUi.setState({
      tabs: [{ id: "w", kind: "welcome" }],
      activeTabId: "w",
      zoom: 1,
      theme: "dark",
    });
  });

  it("opens a repo in the active welcome tab, then in new tabs", () => {
    useUi.getState().openRepoInTab(repo("a"));
    expect(useUi.getState().tabs).toHaveLength(1);
    useUi.getState().openRepoInTab(repo("b"));
    expect(useUi.getState().tabs).toHaveLength(2);
  });

  it("opens a worktree next to its repository's tabs", () => {
    const ui = useUi.getState();
    ui.openRepoInTab(repo("a"));
    ui.newTab();
    ui.openRepoInTab(repo("b"));
    ui.openRepoInTab(repo("a-fix", "/r/a"));
    ui.openRepoInTab(repo("a-docs", "/R/a"));
    const names = useUi.getState().tabs.map((t) => (t.kind === "repo" ? t.repo.name : t.kind));
    expect(names).toEqual(["a", "a-fix", "a-docs", "b"]);
    expect(tabGroup(useUi.getState().tabs[1]!)).toBe("/r/a");
  });

  it("focuses an already open repo instead of duplicating it", () => {
    useUi.getState().openRepoInTab(repo("a"));
    useUi.getState().newTab();
    useUi.getState().openRepoInTab(repo("a"));
    const s = useUi.getState();
    expect(s.tabs.filter((t) => t.kind === "repo")).toHaveLength(1);
    expect(s.tabs.find((t) => t.id === s.activeTabId)?.kind).toBe("repo");
  });

  it("closing the last tab leaves a welcome tab", () => {
    useUi.getState().closeTab("w");
    const s = useUi.getState();
    expect(s.tabs).toHaveLength(1);
    expect(s.tabs[0]!.kind).toBe("welcome");
    expect(s.activeTabId).toBe(s.tabs[0]!.id);
  });

  it("closing the active tab activates its neighbour", () => {
    useUi.getState().newTab();
    useUi.getState().newTab();
    const [a, b, c] = useUi.getState().tabs;
    useUi.getState().activateTab(b!.id);
    useUi.getState().closeTab(b!.id);
    expect(useUi.getState().activeTabId).toBe(c!.id);
    expect(useUi.getState().tabs.map((t) => t.id)).toEqual([a!.id, c!.id]);
  });

  it("moves, renames, closes others and restores tabs", () => {
    const ui = () => useUi.getState();
    ui().openRepoInTab(repo("one"));
    ui().newTab();
    ui().openRepoInTab(repo("two"));
    ui().newTab();
    ui().openRepoInTab(repo("three"));
    const names = () => ui().tabs.map((t) => tabTitle(t) ?? "welcome");
    expect(names().slice(-3)).toEqual(["one", "two", "three"]);

    const three = ui().tabs.at(-1)!;
    ui().moveTab(three.id, 0);
    expect(names()[0]).toBe("three");

    ui().renameTab(three.id, "  Frontend  ");
    expect(names()[0]).toBe("Frontend");
    ui().renameTab(three.id, "");
    expect(names()[0]).toBe("three");

    ui().closeOtherTabs(three.id);
    expect(names()).toEqual(["three"]);
    expect(ui().activeTabId).toBe(three.id);

    ui().restoreTabs(
      [
        { id: "a", kind: "repo", repo: repo("x"), alias: "X!" },
        { id: "b", kind: "welcome" },
      ],
      1,
    );
    expect(names()).toEqual(["X!", "welcome"]);
    expect(ui().activeTabId).toBe("b");
  });

  it("opens workspaces and the inbox once, and follows renamed folders", () => {
    const ui = useUi.getState();
    ui.openWorkspace("Aurora");
    expect(useUi.getState().tabs).toEqual([{ id: "w", kind: "workspace", folder: "Aurora" }]);
    ui.openInbox();
    ui.openWorkspace("Client");
    ui.openWorkspace("Aurora");
    const s = useUi.getState();
    expect(s.tabs.map((t) => tabTitle(t) ?? t.kind)).toEqual(["Aurora", "inbox", "Client"]);
    expect(s.activeTabId).toBe("w");
    ui.renameWorkspace("Aurora", "Borealis");
    expect(tabTitle(useUi.getState().tabs[0]!)).toBe("Borealis");
    ui.renameWorkspace("Client", null);
    expect(useUi.getState().tabs.map((t) => t.kind)).toEqual(["workspace", "inbox"]);
  });

  it("zoom steps follow the spec and clamp", () => {
    expect([...ZOOM_STEPS]).toEqual([0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2, 2.5, 3]);
    for (let i = 0; i < 20; i++) useUi.getState().zoomBy(1);
    expect(useUi.getState().zoom).toBe(3);
    for (let i = 0; i < 20; i++) useUi.getState().zoomBy(-1);
    expect(useUi.getState().zoom).toBe(0.8);
    useUi.getState().setZoom(1.7);
    expect(useUi.getState().zoom).toBe(1.75);
  });
});

describe("first-run flag", () => {
  const merge = useUi.persist.getOptions().merge;
  const current = useUi.getState();
  it("is off for a fresh install, on for settings saved before it existed", () => {
    expect(merge?.(undefined, current).onboarded).toBe(false);
    expect(merge?.({ theme: "light" }, current).onboarded).toBe(true);
    expect(merge?.({ theme: "light", onboarded: false }, current).onboarded).toBe(false);
  });
});
