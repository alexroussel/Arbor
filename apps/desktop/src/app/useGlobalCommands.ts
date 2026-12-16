import { isMac, perOs } from "../lib/keys";
import { inTauri } from "./nativeMenu";
import { checkForUpdates } from "../features/updates/useUpdates";
import { useLicenses } from "../features/licenses/LicensesDialog";
import { useEffect } from "react";
import { bindCommandKeys, registerCommand } from "../lib/commands";
import { useUi } from "./store";
import { takeTour } from "../features/onboarding/tourSteps";
import { toast } from "../components/Toaster";
import i18n from "../i18n";

/** App-wide commands. Feature-specific commands are registered by their feature. */
export function useGlobalCommands() {
  useEffect(() => {
    const ui = () => useUi.getState();
    const offs = [
      registerCommand({
        id: "tab.new",
        titleKey: "commands.newTab",
        keys: ["$mod+KeyT"],
        allowInInput: true,
        run: () => ui().newTab(),
      }),
      registerCommand({
        id: "tab.close",
        titleKey: "commands.closeTab",
        keys: perOs(["$mod+KeyW"], ["$mod+KeyW", "Control+F4"]),
        allowInInput: true,
        run: () => ui().closeTab(ui().activeTabId),
      }),
      ...Array.from({ length: 9 }, (_, i) =>
        registerCommand({
          id: `tab.goto.${i + 1}`,
          titleKey: "commands.newTab",
          hidden: true,
          keys: [`$mod+Digit${i + 1}`],
          allowInInput: true,
          run: () => {
            const tabs = ui().tabs;
            const tab = i === 8 ? tabs[tabs.length - 1] : tabs[i];
            if (tab) ui().activateTab(tab.id);
          },
        }),
      ),
      registerCommand({
        id: "onboarding.show",
        titleKey: "commands.showSetup",
        run: () => ui().setOnboarded(false),
      }),
      registerCommand({
        id: "tour.start",
        titleKey: "commands.takeTour",
        run: () =>
          void takeTour().catch((e: unknown) =>
            toast.error(`${i18n.t("errors.unknown")} ${e instanceof Error ? e.message : ""}`),
          ),
      }),
      registerCommand({
        id: "prefs.open",
        titleKey: "commands.openPreferences",
        keys: ["$mod+Comma"],
        allowInInput: true,
        run: () => (ui().prefs ? ui().closePrefs() : ui().openPrefs()),
      }),
      registerCommand({
        id: "repos.manage",
        titleKey: "commands.manageRepositories",
        keys: ["$mod+Shift+KeyO"],
        allowInInput: true,
        run: () => ui().setRepoManagerOpen(!ui().repoManagerOpen),
      }),
      registerCommand({
        id: "inbox.open",
        titleKey: "commands.openInbox",
        keys: ["$mod+Shift+KeyI"],
        allowInInput: true,
        run: () => ui().openInbox(),
      }),
      registerCommand({
        id: "prefs.shortcuts",
        titleKey: "commands.shortcuts",
        keys: ["$mod+Slash"],
        allowInInput: true,
        run: () => (ui().prefs === "shortcuts" ? ui().closePrefs() : ui().openPrefs("shortcuts")),
      }),
      registerCommand({
        id: "view.zoomIn",
        titleKey: "commands.zoomIn",
        keys: ["$mod+Equal", "$mod+Shift+Equal", "$mod+NumpadAdd"],
        allowInInput: true,
        run: () => ui().zoomBy(1),
      }),
      registerCommand({
        id: "view.zoomOut",
        titleKey: "commands.zoomOut",
        keys: ["$mod+Minus", "$mod+NumpadSubtract"],
        allowInInput: true,
        run: () => ui().zoomBy(-1),
      }),
      registerCommand({
        id: "view.zoomReset",
        titleKey: "commands.zoomReset",
        keys: ["$mod+Digit0", "$mod+Numpad0"],
        allowInInput: true,
        run: () => ui().setZoom(1),
      }),
      registerCommand({
        id: "app.checkUpdates",
        titleKey: "updates.check",
        run: () => void checkForUpdates(),
      }),
      registerCommand({
        id: "app.licenses",
        titleKey: "licenses.open",
        run: () => useLicenses.getState().setOpen(true),
      }),
      registerCommand({
        id: "view.cycleTheme",
        titleKey: "commands.cycleTheme",
        run: () => ui().cycleTheme(),
      }),
    ];
    // macOS quits from its app menu (⌘Q); elsewhere the menu offers Exit, which closes the
    // window like its close button.
    if (inTauri && !isMac()) {
      offs.push(
        registerCommand({
          id: "app.quit",
          titleKey: "appMenu.quit",
          hidden: true,
          run: () =>
            void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
              getCurrentWindow().close(),
            ),
        }),
      );
    }
    const unbind = bindCommandKeys(window);
    return () => {
      unbind();
      offs.forEach((off) => off());
    };
  }, []);
}
