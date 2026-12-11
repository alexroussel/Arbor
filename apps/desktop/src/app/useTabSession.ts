import { useEffect } from "react";
import { getBackend } from "../ipc";
import { newId, useUi, type Tab } from "./store";

const KEY = "session.tabs";

interface SavedTab {
  path: string | null;
  alias?: string;
  inbox?: boolean;
  workspace?: string;
}
interface SavedSession {
  tabs: SavedTab[];
  active: number;
}

/**
 * Restores the tabs of the previous session (stored in SQLite), then opens repositories
 * passed on the command line, and keeps the session saved as tabs change.
 */
export function useTabSession() {
  useEffect(() => {
    let disposed = false;
    let unsubscribe = () => {};
    void (async () => {
      const { commands } = await getBackend();
      const saved = await commands.getSetting(KEY);
      if (disposed) return;
      if (saved.status === "ok" && saved.data) {
        try {
          const session = JSON.parse(saved.data) as SavedSession;
          const paths = session.tabs.map((t) => t.path).filter((p): p is string => p !== null);
          const reopened = await commands.reopenRepositories(paths);
          if (disposed) return;
          if (reopened.status === "ok") {
            const byPath = new Map(paths.map((p, i) => [p, reopened.data[i] ?? null]));
            const tabs: Tab[] = [];
            for (const t of session.tabs) {
              const repo = t.path ? byPath.get(t.path) : null;
              if (repo) tabs.push({ id: newId(), kind: "repo", repo, alias: t.alias });
              else if (t.inbox) tabs.push({ id: newId(), kind: "inbox" });
              else if (t.workspace)
                tabs.push({ id: newId(), kind: "workspace", folder: t.workspace });
              else if (!t.path) tabs.push({ id: newId(), kind: "welcome" });
            }
            useUi.getState().restoreTabs(tabs, session.active);
          }
        } catch {
          // A corrupt session document only means starting with a fresh tab.
        }
      }
      const startup = await commands.startupRepositories();
      if (disposed) return;
      if (startup.status === "ok") {
        startup.data.forEach((repo) => useUi.getState().openRepoInTab(repo));
      }

      // Save on every tab change (debounced).
      let timer: ReturnType<typeof setTimeout> | undefined;
      unsubscribe = useUi.subscribe((state, prev) => {
        if (state.tabs === prev.tabs && state.activeTabId === prev.activeTabId) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          const session: SavedSession = {
            tabs: state.tabs.map((t) =>
              t.kind === "repo"
                ? { path: t.repo.path, alias: t.alias }
                : t.kind === "inbox"
                  ? { path: null, inbox: true }
                  : t.kind === "workspace"
                    ? { path: null, workspace: t.folder }
                    : { path: null },
            ),
            active: Math.max(
              0,
              state.tabs.findIndex((t) => t.id === state.activeTabId),
            ),
          };
          void commands.setSetting(KEY, JSON.stringify(session));
        }, 300);
      });
    })();
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);
}
