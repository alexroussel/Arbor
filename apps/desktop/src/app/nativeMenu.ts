/**
 * Turns the menu model into the OS menu (ADR-046): the menu bar on macOS, a native pop-up
 * from the tab bar's menu button on Windows and Linux.
 */
import i18n from "../i18n";
import { getCommands, onRegistryChange, runCommand } from "../lib/commands";
import { isMac } from "../lib/keys";
import { APP_NAME } from "./brand";
import { menuModel, type MenuEntry } from "./menuModel";

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function build() {
  const { Menu, MenuItem, PredefinedMenuItem, Submenu } = await import("@tauri-apps/api/menu");
  const t = (key: string, options: Record<string, string> = {}): string => i18n.t(key, options);
  const item = (entry: MenuEntry) => {
    switch (entry.kind) {
      case "separator":
        return PredefinedMenuItem.new({ item: "Separator" });
      case "native":
        // The standard About panel reads the name and version from the app bundle.
        return entry.item === "About"
          ? PredefinedMenuItem.new({
              item: { About: null },
              text: t("appMenu.about", { name: APP_NAME }),
            })
          : PredefinedMenuItem.new({ item: entry.item });
      case "command":
        return MenuItem.new({
          id: entry.id,
          text: entry.text,
          accelerator: entry.accelerator,
          enabled: entry.enabled,
          action: () => runCommand(entry.id),
        });
    }
  };
  const model = menuModel(getCommands(), t, isMac());
  const sections = await Promise.all(
    model.map(async (section) =>
      Submenu.new({ text: section.text, items: await Promise.all(section.items.map(item)) }),
    ),
  );
  const menu = await Menu.new({ items: sections });
  const role = (r: "window" | "help") => sections[model.findIndex((s) => s.role === r)];
  return { menu, windowMenu: role("window"), helpMenu: role("help") };
}

/** Opens the menu under the given point (Windows and Linux). */
export async function popupAppMenu(x: number, y: number) {
  const { LogicalPosition } = await import("@tauri-apps/api/dpi");
  const { menu } = await build();
  await menu.popup(new LogicalPosition(x, y));
}

/**
 * Keeps the macOS menu bar in step with the registered commands, their shortcuts and the
 * language. Returns a cleanup function.
 */
export function syncMacMenuBar(): () => void {
  if (!inTauri || !isMac()) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const update = () => {
    clearTimeout(timer);
    // Commands come and go in bursts (a tab switch re-registers dozens).
    timer = setTimeout(
      () =>
        void build().then(async ({ menu, windowMenu, helpMenu }) => {
          await menu.setAsAppMenu();
          // Lets macOS list the open windows in Window, and add its search field to Help.
          await windowMenu?.setAsWindowsMenuForNSApp();
          await helpMenu?.setAsHelpMenuForNSApp();
        }),
      100,
    );
  };
  update();
  const off = onRegistryChange(update);
  i18n.on("languageChanged", update);
  return () => {
    clearTimeout(timer);
    off();
    i18n.off("languageChanged", update);
  };
}
