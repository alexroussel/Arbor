import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { selectActiveTab, useUi } from "./store";
import { TabBar, tabLabel } from "./TabBar";
import { syncMacMenuBar } from "./nativeMenu";
import { UpdateDialog } from "../features/updates/UpdateDialog";
import { OpenRequests } from "../features/launch/OpenRequests";
import { LicensesDialog } from "../features/licenses/LicensesDialog";
import { APP_NAME } from "./brand";
import { StatusBar } from "./StatusBar";
import { Toaster } from "../components/Toaster";
import { useGlobalCommands } from "./useGlobalCommands";
import { getBackend } from "../ipc";
import { WelcomeScreen } from "../features/welcome/WelcomeScreen";
import { RepoView } from "../features/repo/RepoView";
import { DialogHost } from "../components/Prompt";
import { CommandPalette } from "../components/CommandPalette";
import { usePaletteSources } from "./usePaletteSources";
import { useTabSession } from "./useTabSession";
import { SshKeyDialog } from "../features/signing/SshKeyDialog";
import { IgnoreDialog } from "../features/ignore/IgnoreDialog";
import { AuthHelpDialog } from "../features/repo/AuthHelp";
import { PreferencesDialog } from "../features/preferences/PreferencesDialog";
import { FolderDrop } from "./FolderDrop";
import { RepoManager } from "../features/welcome/RepoManager";
import { detectLanguage } from "../i18n";
import { setKeyOverrides } from "../lib/commands";
import { GitMissingScreen } from "../features/git-missing/GitMissingScreen";
import { InboxView } from "../features/inbox/InboxView";
import { WorkspaceView } from "../features/workspace/WorkspaceView";
import { Onboarding } from "../features/onboarding/Onboarding";
import { LearningCard } from "../features/learning/LearningCard";
import { Tour } from "../features/onboarding/Tour";

export function useGitInfo() {
  return useQuery({
    queryKey: ["git-info"],
    queryFn: async () => (await getBackend()).commands.gitInfo(),
    staleTime: Infinity,
  });
}

// Theme and zoom go on <html> as soon as the store changes, before React renders: canvases
// (the graph) read theme colors from CSS while drawing, in layout effects that run before
// any effect of this component would.
function applyRootStyle({ theme, zoom }: { theme: string; zoom: number }) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  // CSS zoom scales everything uniformly (text, icons, borders) on all three webviews.
  root.style.zoom = String(zoom);
}
applyRootStyle(useUi.getState());
useUi.subscribe(applyRootStyle);

export function App() {
  const activeTab = useUi(selectActiveTab);
  const setOp = useUi((s) => s.setOp);
  const { t, i18n } = useTranslation();
  const git = useGitInfo();

  useGlobalCommands();
  usePaletteSources();

  useTabSession();

  const keyOverrides = useUi((s) => s.keyOverrides);
  useEffect(() => setKeyOverrides(keyOverrides), [keyOverrides]);

  // macOS: the menu bar follows the commands, their shortcuts and the language.
  useEffect(() => syncMacMenuBar(), []);

  const language = useUi((s) => s.language);
  useEffect(() => {
    const lng = language === "system" ? detectLanguage() : language;
    if (i18n.language !== lng) void i18n.changeLanguage(lng);
  }, [language, i18n]);

  useEffect(() => {
    document.documentElement.lang = i18n.language;
  }, [i18n.language]);

  // The window title names the open repository (Mission Control, the Window menu, the
  // taskbar).
  const title =
    activeTab && activeTab.kind !== "welcome"
      ? `${tabLabel(activeTab, t)} — ${APP_NAME}`
      : APP_NAME;
  useEffect(() => {
    document.title = title;
    if (!("__TAURI_INTERNALS__" in window)) return;
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
      getCurrentWindow().setTitle(title),
    );
  }, [title]);

  // Route operation events to the status bar.
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let disposed = false;
    void getBackend()
      .then((b) =>
        b.onOpEvent(({ opId, event }) => {
          const current = useUi.getState().op;
          switch (event.kind) {
            case "start":
              setOp({ opId, label: event.label });
              break;
            case "progress":
              setOp({
                opId,
                label: current?.label ?? "",
                phase: event.phase,
                percent: event.percent,
                line: event.line,
              });
              break;
            case "done":
            case "error":
              if (current?.opId === opId) setOp(null);
              break;
          }
        }),
      )
      .then((off) => {
        if (disposed) off();
        else unsubscribe = off;
      });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [setOp]);

  return (
    <TooltipProvider delayDuration={400}>
      <div className="flex h-full flex-col bg-bg-0 text-fg-0">
        <TabBar />
        <main className="relative min-h-0 flex-1 overflow-hidden bg-bg-1">
          {/* The page title for screen readers: the app and the open tab. */}
          <h1 className="sr-only">
            {activeTab ? `${APP_NAME} — ${tabLabel(activeTab, t)}` : APP_NAME}
          </h1>
          {git.data && !git.data.supported ? (
            <GitMissingScreen info={git.data} onRetry={() => void git.refetch()} />
          ) : activeTab?.kind === "repo" ? (
            <RepoView key={activeTab.id} repo={activeTab.repo} />
          ) : activeTab?.kind === "inbox" ? (
            <InboxView />
          ) : activeTab?.kind === "workspace" ? (
            <WorkspaceView key={activeTab.id} folder={activeTab.folder} />
          ) : (
            <WelcomeScreen key={activeTab?.id} gitVersion={git.data?.version ?? null} />
          )}
        </main>
        <StatusBar gitVersion={git.data?.version ?? null} />
        <Toaster />
        <DialogHost />
        <CommandPalette />
        <UpdateDialog />
        <OpenRequests />
        <LicensesDialog />
        <AuthHelpDialog />
        <IgnoreDialog />
        <SshKeyDialog />
        <PreferencesDialog />
        <FolderDrop />
        <RepoManager />
        <Onboarding />
        <Tour />
        <LearningCard />
      </div>
    </TooltipProvider>
  );
}
