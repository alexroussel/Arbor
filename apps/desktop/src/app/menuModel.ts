/**
 * The application menu, built from the command registry so a command is declared once
 * (ADR-046). Pure: `nativeMenu.ts` turns it into the OS menu.
 */
import { APP_NAME } from "./brand";
import { toAccelerator } from "../lib/keys";
import type { ResolvedCommand } from "../lib/commands";

/** Menu entries the OS provides itself (text editing, window, app services). */
export type NativeItem =
  | "Undo"
  | "Redo"
  | "Cut"
  | "Copy"
  | "Paste"
  | "SelectAll"
  | "Minimize"
  | "Maximize"
  | "Fullscreen"
  | "Hide"
  | "HideOthers"
  | "ShowAll"
  | "Services"
  | "Quit"
  | "About"
  | "BringAllToFront";

export type MenuEntry =
  | { kind: "command"; id: string; text: string; accelerator?: string; enabled: boolean }
  | { kind: "native"; item: NativeItem }
  | { kind: "separator" };

export interface MenuSection {
  text: string;
  items: MenuEntry[];
  /** The macOS Window or Help menu: the system adds the open windows, or a search field. */
  role?: "window" | "help";
}

/** Commands whose shortcut the menu must not claim (see `menuModel`). */
const NO_ACCELERATOR_ON_MAC = new Set(["repo.undo", "repo.redo"]);
/**
 * Titles of commands that a repository tab registers, for the menus shown before one is open
 * (the entries are then disabled, but still named).
 */
const TITLES_BEFORE_REGISTRATION: Record<string, string> = {
  "graph.search": "commands.searchCommits",
  "repo.fetch": "pull.modes.fetchAll",
  "repo.goToHead": "commands.goToHead",
  "repo.newBranch": "refs.newBranchTitle",
  "repo.pop": "stash.pop",
  "repo.pull": "toolbar.pull",
  "repo.push": "toolbar.push",
  "repo.recovery": "recovery.open",
  "repo.redo": "toolbar.redo",
  "repo.refresh": "toolbar.refresh",
  "repo.stageAll": "staging.stageAll",
  "repo.stash": "stash.title",
  "repo.toggleLeftPanel": "commands.toggleLeftPanel",
  "repo.toggleRightPanel": "commands.toggleRightPanel",
  "repo.toggleTerminal": "terminal.toggle",
  "repo.undo": "toolbar.undo",
};

const sep: MenuEntry = { kind: "separator" };
const native = (item: NativeItem): MenuEntry => ({ kind: "native", item });

/**
 * The menu for a platform. macOS gets the full menu bar with its standard entries; Windows
 * and Linux get the same commands without the entries their own window already provides.
 * A command that is not registered (no repository open) is shown disabled.
 */
export function menuModel(
  commands: ResolvedCommand[],
  t: (key: string, options?: Record<string, string>) => string,
  mac: boolean,
): MenuSection[] {
  const byId = new Map(commands.map((c) => [c.id, c]));
  const cmd = (id: string, textKey?: string): MenuEntry => {
    const c = byId.get(id);
    const binding = c?.keys?.[0];
    // On macOS Edit > Undo owns ⌘Z: the page handles it first (repository undo outside a
    // text field), and the native entry keeps undo working inside text fields.
    const accelerator =
      binding && !(mac && NO_ACCELERATOR_ON_MAC.has(id)) ? toAccelerator(binding) : undefined;
    return {
      kind: "command",
      id,
      text: t(textKey ?? c?.titleKey ?? TITLES_BEFORE_REGISTRATION[id] ?? id),
      accelerator,
      enabled: c !== undefined,
    };
  };
  const drop = (items: (MenuEntry | false)[]) => items.filter((i): i is MenuEntry => i !== false);

  const sections: MenuSection[] = [];
  if (mac) {
    sections.push({
      text: APP_NAME,
      items: [
        native("About"),
        sep,
        cmd("prefs.open", "appMenu.preferences"),
        cmd("prefs.shortcuts"),
        sep,
        native("Services"),
        sep,
        native("Hide"),
        native("HideOthers"),
        native("ShowAll"),
        sep,
        native("Quit"),
      ],
    });
  }
  sections.push({
    text: t("appMenu.file"),
    items: drop([
      cmd("tab.new"),
      cmd("repo.openPicker"),
      cmd("repo.clone"),
      cmd("repos.manage"),
      sep,
      cmd("tab.close"),
      !mac && sep,
      !mac && cmd("prefs.open", "appMenu.preferences"),
      !mac && cmd("prefs.shortcuts"),
      !mac && sep,
      !mac && cmd("app.quit", "appMenu.quit"),
    ]),
  });
  if (mac) {
    sections.push({
      text: t("appMenu.edit"),
      items: [
        native("Undo"),
        native("Redo"),
        sep,
        native("Cut"),
        native("Copy"),
        native("Paste"),
        native("SelectAll"),
      ],
    });
  }
  sections.push({
    text: t("appMenu.view"),
    items: drop([
      cmd("palette.open"),
      cmd("inbox.open"),
      sep,
      cmd("repo.toggleLeftPanel"),
      cmd("repo.toggleRightPanel"),
      cmd("repo.toggleTerminal"),
      sep,
      cmd("view.zoomIn"),
      cmd("view.zoomOut"),
      cmd("view.zoomReset"),
      sep,
      cmd("view.cycleTheme"),
      mac && native("Fullscreen"),
    ]),
  });
  sections.push({
    text: t("appMenu.repository"),
    items: [
      cmd("repo.undo"),
      cmd("repo.redo"),
      sep,
      cmd("repo.fetch"),
      cmd("repo.pull"),
      cmd("repo.push"),
      sep,
      cmd("repo.newBranch"),
      cmd("repo.stageAll"),
      cmd("repo.stash"),
      cmd("repo.pop"),
      cmd("repo.recovery"),
      sep,
      cmd("repo.goToHead"),
      cmd("graph.search"),
      cmd("repo.refresh"),
    ],
  });
  if (mac) {
    sections.push({
      text: t("appMenu.window"),
      role: "window",
      items: [native("Minimize"), native("Maximize"), sep, native("BringAllToFront")],
    });
  }
  sections.push({
    text: t("appMenu.help"),
    role: "help",
    items: [
      cmd("tour.start"),
      cmd("onboarding.show"),
      sep,
      cmd("app.checkUpdates"),
      cmd("app.licenses"),
    ],
  });
  return sections;
}
