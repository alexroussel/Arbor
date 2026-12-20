import { describe, expect, it } from "vitest";
import type { ResolvedCommand } from "../lib/commands";
import { menuModel, type MenuEntry } from "./menuModel";

const command = (id: string, keys: string[] = []): ResolvedCommand => ({
  id,
  titleKey: `title.${id}`,
  keys,
  defaultKeys: keys,
  customized: false,
  run: () => {},
});

const t = (key: string) => key;
const commands = [
  command("tab.new", ["$mod+KeyT"]),
  command("prefs.open", ["$mod+Comma"]),
  command("repo.undo", ["$mod+KeyZ"]),
  command("repo.refresh", ["F5"]),
];
const find = (sections: ReturnType<typeof menuModel>, id: string) =>
  sections
    .flatMap((s) => s.items)
    .find((i): i is Extract<MenuEntry, { kind: "command" }> => i.kind === "command" && i.id === id);

describe("menuModel", () => {
  it("names a repository's entries before a repository is open", () => {
    const tFake = (key: string) => `«${key}»`;
    const entries = menuModel([], tFake, true)
      .flatMap((s) => s.items ?? [])
      .filter((i): i is Extract<MenuEntry, { kind: "command" }> => i.kind === "command")
      // Registered by a repository tab; the app's own commands always are.
      .filter(
        (e) => /^(repo|graph)\./.test(e.id) && !["repo.openPicker", "repo.clone"].includes(e.id),
      );
    expect(entries.length).toBeGreaterThan(10);
    expect(entries.filter((e) => e.text === `«${e.id}»`).map((e) => e.id)).toEqual([]);
  });

  it("gives macOS its app, edit and window menus", () => {
    const titles = menuModel(commands, t, true).map((s) => s.text);
    expect(titles).toEqual([
      "Arbor",
      "appMenu.file",
      "appMenu.edit",
      "appMenu.view",
      "appMenu.repository",
      "appMenu.window",
      "appMenu.help",
    ]);
  });

  it("marks the Window and Help menus for macOS to fill in", () => {
    const roles = menuModel(commands, t, true).map((s) => s.role);
    expect(roles.filter(Boolean)).toEqual(["window", "help"]);
    expect(menuModel(commands, t, true).find((s) => s.role === "window")?.text).toBe(
      "appMenu.window",
    );
  });

  it("keeps Windows and Linux to the app's own menus, with preferences and exit under File", () => {
    const sections = menuModel(commands, t, false);
    expect(sections.map((s) => s.text)).toEqual([
      "appMenu.file",
      "appMenu.view",
      "appMenu.repository",
      "appMenu.help",
    ]);
    expect(sections.flatMap((s) => s.items).some((i) => i.kind === "native")).toBe(false);
    expect(find(sections, "app.quit")?.text).toBe("appMenu.quit");
  });

  it("shows each command's shortcut as an accelerator and disables missing commands", () => {
    const sections = menuModel(commands, t, false);
    expect(find(sections, "tab.new")).toMatchObject({
      text: "title.tab.new",
      accelerator: "CmdOrCtrl+T",
      enabled: true,
    });
    expect(find(sections, "repo.refresh")?.accelerator).toBe("F5");
    expect(find(sections, "repo.push")?.enabled).toBe(false);
  });

  it("leaves ⌘Z to Edit > Undo on macOS", () => {
    expect(find(menuModel(commands, t, true), "repo.undo")?.accelerator).toBeUndefined();
    expect(find(menuModel(commands, t, false), "repo.undo")?.accelerator).toBe("CmdOrCtrl+Z");
  });
});
