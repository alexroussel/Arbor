import { useEffect, useLayoutEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { getBackend, unwrap } from "../ipc";
import { registerCommand, registerPaletteSource } from "../lib/commands";
import { usePalette } from "../components/CommandPalette";
import { RECENT_KEY, useOpenRepository, usePickAndOpen } from "../features/welcome/useRepoActions";
import i18n from "../i18n";
import { THEMES, useUi } from "./store";
import { CONCEPTS, explain } from "../features/learning/lessons";

/** App-wide palette entries: tabs, recent repositories, appearance preferences. */
export function usePaletteSources() {
  const pickAndOpen = usePickAndOpen();
  const open = useOpenRepository();
  const recent = useQuery({
    queryKey: RECENT_KEY,
    queryFn: async () => unwrap(await (await getBackend()).commands.listRecentRepos()),
  });

  // Registered once; entries read the latest values through this ref.
  const latest = useRef({ pickAndOpen, open, recent: recent.data });
  useLayoutEffect(() => {
    latest.current = { pickAndOpen, open, recent: recent.data };
  });

  useEffect(() => {
    const ui = () => useUi.getState();
    const t = (key: string, options: Record<string, string> = {}): string => i18n.t(key, options);
    const offs = [
      registerCommand({
        id: "palette.open",
        titleKey: "palette.title",
        keys: ["$mod+KeyP", "$mod+Shift+KeyP"],
        allowInInput: true,
        hidden: true,
        run: () => usePalette.getState().setOpen(!usePalette.getState().open),
      }),
      registerCommand({
        id: "repo.openPicker",
        titleKey: "commands.openRepo",
        keys: ["$mod+KeyO"],
        run: () => void latest.current.pickAndOpen(),
      }),
      registerPaletteSource("tabs", () =>
        ui().tabs.map((tab, i) => ({
          id: `tab:${tab.id}`,
          title:
            tab.kind === "repo"
              ? tab.repo.name
              : tab.kind === "workspace"
                ? tab.folder
                : t(tab.kind === "inbox" ? "inbox.title" : "tabs.newTab"),
          subtitle: tab.kind === "repo" ? tab.repo.path : undefined,
          group: "tabs",
          keys: i < 8 ? [`$mod+Digit${i + 1}`] : undefined,
          run: () => ui().activateTab(tab.id),
        })),
      ),
      registerPaletteSource("repositories", () =>
        (latest.current.recent ?? [])
          .filter((r) => r.exists)
          .map((r) => ({
            id: `repo:${r.path}`,
            title: r.name,
            subtitle: r.path,
            group: "repositories",
            run: () => latest.current.open.mutate(r.path),
          })),
      ),
      registerPaletteSource("workspaces", () =>
        [
          ...new Set([
            ...ui().repoManager.folders,
            ...(latest.current.recent ?? []).flatMap((r) => (r.folder ? [r.folder] : [])),
          ]),
        ]
          .sort((a, b) => a.localeCompare(b))
          .map((folder) => ({
            id: `workspace:${folder}`,
            title: folder,
            subtitle: t("palette.workspace"),
            group: "workspaces",
            run: () => ui().openWorkspace(folder),
          })),
      ),
      registerPaletteSource("learning", () =>
        CONCEPTS.map((concept) => ({
          id: `learn:${concept}`,
          title: t("palette.learn", { concept: t(`learning.concepts.${concept}.title`) }),
          group: "learning",
          run: () => explain(concept),
        })),
      ),
      registerPaletteSource("preferences", () => [
        ...THEMES.map((theme) => ({
          id: `pref:theme:${theme}`,
          title: t("palette.prefs.theme", { theme: t(`status.themes.${theme}`) }),
          group: "preferences",
          run: () => ui().setTheme(theme),
        })),
        {
          id: "pref:density",
          title:
            ui().graphDensity === "compact"
              ? t("palette.prefs.comfortable")
              : t("palette.prefs.compact"),
          group: "preferences",
          run: () =>
            ui().setGraphDensity(ui().graphDensity === "compact" ? "comfortable" : "compact"),
        },
        {
          id: "pref:learning",
          title: ui().learningMode ? t("palette.prefs.learningOff") : t("palette.prefs.learningOn"),
          group: "preferences",
          run: () => ui().setLearningMode(!ui().learningMode),
        },
        {
          id: "pref:dimMerges",
          title: ui().dimMerges ? t("palette.prefs.undimMerges") : t("palette.prefs.dimMerges"),
          group: "preferences",
          run: () => ui().setDimMerges(!ui().dimMerges),
        },
      ]),
    ];
    return () => offs.forEach((off) => off());
  }, []);
}
