import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { AiProvider, AiProviderKind, PullMode, RepoInfo, ToolKind } from "../ipc";

export const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2, 2.5, 3] as const;
export type Theme = "dark" | "light" | "high-contrast";
export const THEMES: Theme[] = ["dark", "light", "high-contrast"];

export type DiffMode = "hunk" | "inline" | "split";
/** How the image diff shows both versions. */
export type ImageDiffMode = "side" | "swipe" | "difference";

/** Minutes between background fetches; 0 turns auto-fetch off. */
export const AUTO_FETCH_STEPS = [0, 1, 5, 10, 30] as const;
export type AutoFetchMinutes = (typeof AUTO_FETCH_STEPS)[number];

export type LanguagePref = "system" | "en" | "fr";

/** Which branches the graph walks, per repository (full ref names). */
export interface GraphLayout {
  /** Branch whose first-parent chain gets lane 0 (HEAD when null). */
  pinned: string | null;
  hidden: string[];
  /** When not empty, only these branches (and the checked-out one) are shown. */
  solo: string[];
}
export const DEFAULT_LAYOUT: GraphLayout = { pinned: null, hidden: [], solo: [] };

export type ColumnId = "refs" | "graph" | "message" | "author" | "date" | "sha" | "changes";
/** Graph columns per repository: order, hidden ones, custom widths. */
export interface ColumnLayout {
  order: ColumnId[];
  hidden: ColumnId[];
  widths: Partial<Record<ColumnId, number>>;
}
export const DEFAULT_COLUMNS: ColumnLayout = {
  order: ["refs", "graph", "message", "author", "date", "sha", "changes"],
  // Opt-in: it asks git for line counts as rows scroll into view.
  hidden: ["changes"],
  widths: {},
};

export type PrefsSection =
  | "general"
  | "appearance"
  | "editor"
  | "git"
  | "language"
  | "shortcuts"
  | "advanced"
  | "profiles"
  | "terminal"
  | "externalTools"
  | "integrations"
  | "ai";

/** Sortable columns of the repository manager. */
export type RepoColumn = "name" | "path" | "opened";
export interface RepoManagerLayout {
  widths: Record<RepoColumn, number>;
  sort: { column: RepoColumn; desc: boolean };
  /** Project folders created empty (folders holding repositories come from the store). */
  folders: string[];
  collapsed: string[];
}
export const DEFAULT_REPO_MANAGER: RepoManagerLayout = {
  widths: { name: 220, path: 340, opened: 130 },
  sort: { column: "opened", desc: true },
  folders: [],
  collapsed: [],
};

export interface DiffPrefs {
  diffMode: DiffMode;
  diffWrap: boolean;
  diffMinimap: boolean;
  diffIgnoreWhitespace: boolean;
  imageDiffMode: ImageDiffMode;
}

export type Tab =
  | { id: string; kind: "welcome" }
  | { id: string; kind: "inbox" }
  /** A project folder of the repository manager, shown as a workspace. */
  | { id: string; kind: "workspace"; folder: string }
  | { id: string; kind: "repo"; repo: RepoInfo; alias?: string };

/**
 * Tabs of a repository and of its linked worktrees share a group: the repository's path.
 * Tabs saved before worktrees were grouped have no `worktreeOf`.
 */
export function tabGroup(tab: Tab): string | null {
  if (tab.kind !== "repo") return null;
  return (tab.repo.worktreeOf ?? tab.repo.path).replace(/\\/g, "/").toLowerCase();
}

/** Display name of a tab: its alias, the repository or workspace name, or null. */
export function tabTitle(tab: Tab): string | null {
  if (tab.kind === "workspace") return tab.folder;
  return tab.kind === "repo" ? tab.alias || tab.repo.name : null;
}

let nextId = 1;
export const newId = () => `tab-${Date.now().toString(36)}-${nextId++}`;

export interface RunningOp {
  opId: string;
  label: string;
  phase?: string;
  percent?: number | null;
  /** Detail of the current step ("1.2 / 4.7 GB"). */
  line?: string;
}

/** AI features that can use their own model. */
export type AiTask = "commit" | "explain" | "pullRequest" | "conflict";
export const AI_TASKS: AiTask[] = ["commit", "explain", "pullRequest", "conflict"];

interface UiState extends DiffPrefs {
  pullMode: PullMode;
  autoStash: boolean;
  /** Explains each Git operation after it runs, with a diagram and the git command. */
  learningMode: boolean;
  setLearningMode: (on: boolean) => void;
  /** Asks the release server for a newer version at startup (off: only when asked). */
  checkUpdates: boolean;
  setCheckUpdates: (on: boolean) => void;
  setPullMode: (mode: PullMode) => void;
  setAutoStash: (v: boolean) => void;
  /** File lists: flat paths or a folder tree. */
  fileView: "path" | "tree";
  setFileView: (v: "path" | "tree") => void;
  /** Push the branch right after each commit. */
  pushAfterCommit: boolean;
  setPushAfterCommit: (v: boolean) => void;
  autoFetchMinutes: AutoFetchMinutes;
  setAutoFetchMinutes: (m: AutoFetchMinutes) => void;
  /** Rebound shortcuts by command id; absent means the default keys. */
  keyOverrides: Record<string, string[]>;
  /** Sets a command's keys, or restores its defaults with `null`. */
  setKeyOverride: (id: string, keys: string[] | null) => void;
  resetKeyOverrides: () => void;
  graphLayouts: Record<string, GraphLayout>;
  setGraphLayout: (repo: string, patch: Partial<GraphLayout>) => void;
  graphColumns: Record<string, ColumnLayout>;
  setGraphColumns: (repo: string, patch: Partial<ColumnLayout> | null) => void;
  /** Collapsed sections and folders of the left panel, per repository path. */
  collapsedRefs: Record<string, string[]>;
  setCollapsedRefs: (repo: string, keys: string[]) => void;
  /** Chosen external editor / terminal ids; null picks the first one detected. */
  externalEditor: string | null;
  externalTerminal: string | null;
  externalDiffTool: string | null;
  setExternalTool: (kind: ToolKind, id: string | null) => void;
  language: LanguagePref;
  setLanguage: (l: LanguagePref) => void;
  /** The first-run setup was finished or skipped. */
  onboarded: boolean;
  setOnboarded: (done: boolean) => void;
  /** Open preferences section, or null when the screen is closed. */
  prefs: PrefsSection | null;
  openPrefs: (section?: PrefsSection) => void;
  closePrefs: () => void;
  repoManagerOpen: boolean;
  setRepoManagerOpen: (open: boolean) => void;
  repoManager: RepoManagerLayout;
  setRepoManager: (patch: Partial<RepoManagerLayout>) => void;
  setDiffPref: (prefs: Partial<DiffPrefs>) => void;
  tabs: Tab[];
  activeTabId: string;
  theme: Theme;
  zoom: number;
  op: RunningOp | null;
  graphDensity: "comfortable" | "compact";
  dimMerges: boolean;
  leftPanel: { open: boolean; width: number };
  rightPanel: { open: boolean; width: number };
  setGraphDensity: (d: "comfortable" | "compact") => void;
  setDimMerges: (v: boolean) => void;
  toggleLeftPanel: () => void;
  toggleRightPanel: () => void;
  /** Integrated terminal panel, under the graph. */
  terminal: { open: boolean; height: number };
  toggleTerminal: (open?: boolean) => void;
  setTerminalHeight: (height: number) => void;
  /** Shell program of the integrated terminal; empty for the system default. */
  terminalShell: string;
  setTerminalShell: (shell: string) => void;
  /** Local AI (ADR-034): off until the user turns it on. */
  aiEnabled: boolean;
  setAiEnabled: (on: boolean) => void;
  aiProvider: AiProvider;
  setAiProvider: (provider: AiProvider) => void;
  /** Model used for every AI feature; "" until one is picked. */
  aiModel: string;
  setAiModel: (model: string) => void;
  /** Per-task model; a missing task uses `aiModel`. */
  aiTaskModels: Partial<Record<AiTask, string>>;
  setAiTaskModel: (task: AiTask, model: string | null) => void;
  setPanelWidth: (side: "left" | "right", width: number) => void;
  newTab: () => void;
  closeTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  /** Moves a tab to `index` (drag and drop). */
  moveTab: (id: string, index: number) => void;
  /** Sets (or clears with an empty string) a tab alias. */
  renameTab: (id: string, alias: string) => void;
  /** Replaces all tabs (restoring a previous session). */
  restoreTabs: (tabs: Tab[], activeIndex: number) => void;
  activateTab: (id: string) => void;
  /** Opens a repo in the active welcome tab, or focuses an existing tab for it. */
  openRepoInTab: (repo: RepoInfo) => void;
  showWelcomeInActiveTab: () => void;
  /** Shows the inbox: its tab if one is open, else a new tab (or the active welcome tab). */
  openInbox: () => void;
  /** Shows a project folder as a workspace, in its tab if one is open. */
  openWorkspace: (folder: string) => void;
  /** Follows a renamed project folder (`to` null: the folder was deleted). */
  renameWorkspace: (from: string, to: string | null) => void;
  setTheme: (theme: Theme) => void;
  cycleTheme: () => void;
  setZoom: (zoom: number) => void;
  zoomBy: (direction: 1 | -1) => void;
  setOp: (op: RunningOp | null) => void;
}

const firstTab: Tab = { id: newId(), kind: "welcome" };

export function nearestZoomIndex(zoom: number): number {
  let best = 0;
  ZOOM_STEPS.forEach((z, i) => {
    if (Math.abs(z - zoom) < Math.abs((ZOOM_STEPS[best] ?? 1) - zoom)) best = i;
  });
  return best;
}

/** Mirrors `arbor_core::ai::{OLLAMA_URL, OPENAI_COMPATIBLE_URL}`. */
export const AI_DEFAULT_URL: Record<AiProviderKind, string> = {
  ollama: "http://127.0.0.1:11434",
  openAiCompatible: "http://127.0.0.1:1234/v1",
};

export const useUi = create<UiState>()(
  persist(
    (set, get) => ({
      tabs: [firstTab],
      activeTabId: firstTab.id,
      theme: "dark",
      zoom: 1,
      op: null,
      pullMode: "fastForward",
      autoStash: true,
      setPullMode: (pullMode) => set({ pullMode }),
      setAutoStash: (autoStash) => set({ autoStash }),
      learningMode: false,
      setLearningMode: (learningMode) => set({ learningMode }),
      checkUpdates: false,
      setCheckUpdates: (checkUpdates) => set({ checkUpdates }),
      fileView: "path",
      setFileView: (fileView) => set({ fileView }),
      pushAfterCommit: false,
      setPushAfterCommit: (pushAfterCommit) => set({ pushAfterCommit }),
      autoFetchMinutes: 0,
      setAutoFetchMinutes: (autoFetchMinutes) => set({ autoFetchMinutes }),
      keyOverrides: {},
      setKeyOverride: (id, keys) =>
        set((s) => {
          if (keys === null) {
            return {
              keyOverrides: Object.fromEntries(
                Object.entries(s.keyOverrides).filter(([k]) => k !== id),
              ),
            };
          }
          return { keyOverrides: { ...s.keyOverrides, [id]: keys } };
        }),
      resetKeyOverrides: () => set({ keyOverrides: {} }),
      graphLayouts: {},
      setGraphLayout: (repo, patch) =>
        set((s) => ({
          graphLayouts: {
            ...s.graphLayouts,
            [repo]: { ...(s.graphLayouts[repo] ?? DEFAULT_LAYOUT), ...patch },
          },
        })),
      graphColumns: {},
      setGraphColumns: (repo, patch) =>
        set((s) => {
          if (patch === null) {
            return {
              graphColumns: Object.fromEntries(
                Object.entries(s.graphColumns).filter(([k]) => k !== repo),
              ),
            };
          }
          return {
            graphColumns: {
              ...s.graphColumns,
              [repo]: { ...(s.graphColumns[repo] ?? DEFAULT_COLUMNS), ...patch },
            },
          };
        }),
      collapsedRefs: {},
      setCollapsedRefs: (repo, keys) =>
        set((s) => ({ collapsedRefs: { ...s.collapsedRefs, [repo]: keys } })),
      externalEditor: null,
      externalTerminal: null,
      externalDiffTool: null,
      setExternalTool: (kind, id) =>
        set(
          kind === "editor"
            ? { externalEditor: id }
            : kind === "terminal"
              ? { externalTerminal: id }
              : { externalDiffTool: id },
        ),
      language: "system",
      setLanguage: (language) => set({ language }),
      onboarded: false,
      setOnboarded: (onboarded) => set({ onboarded }),
      prefs: null,
      openPrefs: (section = "general") => set({ prefs: section }),
      closePrefs: () => set({ prefs: null }),
      repoManagerOpen: false,
      setRepoManagerOpen: (repoManagerOpen) => set({ repoManagerOpen }),
      repoManager: DEFAULT_REPO_MANAGER,
      setRepoManager: (patch) => set((s) => ({ repoManager: { ...s.repoManager, ...patch } })),
      diffMode: "hunk",
      diffWrap: false,
      diffMinimap: false,
      diffIgnoreWhitespace: false,
      imageDiffMode: "side",
      setDiffPref: (prefs) => set(prefs),
      graphDensity: "comfortable",
      dimMerges: false,
      leftPanel: { open: true, width: 250 },
      rightPanel: { open: true, width: 380 },
      setGraphDensity: (graphDensity) => set({ graphDensity }),
      setDimMerges: (dimMerges) => set({ dimMerges }),
      toggleLeftPanel: () =>
        set((s) => ({ leftPanel: { ...s.leftPanel, open: !s.leftPanel.open } })),
      toggleRightPanel: () =>
        set((s) => ({ rightPanel: { ...s.rightPanel, open: !s.rightPanel.open } })),
      terminal: { open: false, height: 240 },
      toggleTerminal: (open) =>
        set((s) => ({ terminal: { ...s.terminal, open: open ?? !s.terminal.open } })),
      setTerminalHeight: (height) => set((s) => ({ terminal: { ...s.terminal, height } })),
      terminalShell: "",
      setTerminalShell: (terminalShell) => set({ terminalShell }),
      aiEnabled: false,
      setAiEnabled: (aiEnabled) => set({ aiEnabled }),
      aiProvider: { kind: "ollama", url: AI_DEFAULT_URL.ollama },
      setAiProvider: (aiProvider) => set({ aiProvider }),
      aiModel: "",
      setAiModel: (aiModel) => set({ aiModel }),
      aiTaskModels: {},
      setAiTaskModel: (task, model) =>
        set((s) => ({
          aiTaskModels: model
            ? { ...s.aiTaskModels, [task]: model }
            : Object.fromEntries(Object.entries(s.aiTaskModels).filter(([k]) => k !== task)),
        })),
      setPanelWidth: (side, width) =>
        set((s) =>
          side === "left"
            ? { leftPanel: { ...s.leftPanel, width } }
            : { rightPanel: { ...s.rightPanel, width } },
        ),
      newTab: () => {
        const tab: Tab = { id: newId(), kind: "welcome" };
        set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
      },
      closeTab: (id) => {
        const { tabs, activeTabId } = get();
        const index = tabs.findIndex((t) => t.id === id);
        if (index < 0) return;
        const rest = tabs.filter((t) => t.id !== id);
        if (rest.length === 0) {
          const tab: Tab = { id: newId(), kind: "welcome" };
          set({ tabs: [tab], activeTabId: tab.id });
          return;
        }
        const neighbour = rest[Math.min(index, rest.length - 1)] ?? rest[0];
        const nextActive = activeTabId === id && neighbour ? neighbour.id : activeTabId;
        set({ tabs: rest, activeTabId: nextActive });
      },
      activateTab: (id) => set({ activeTabId: id }),
      closeOtherTabs: (id) =>
        set((s) => ({ tabs: s.tabs.filter((t) => t.id === id), activeTabId: id })),
      moveTab: (id, index) =>
        set((s) => {
          const from = s.tabs.findIndex((t) => t.id === id);
          if (from < 0) return {};
          const tabs = [...s.tabs];
          const [tab] = tabs.splice(from, 1);
          if (!tab) return {};
          tabs.splice(Math.max(0, Math.min(index, tabs.length)), 0, tab);
          return { tabs };
        }),
      renameTab: (id, alias) =>
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === id && t.kind === "repo" ? { ...t, alias: alias.trim() || undefined } : t,
          ),
        })),
      restoreTabs: (restored, activeIndex) => {
        if (restored.length === 0) return;
        set({
          tabs: restored,
          activeTabId: (restored[activeIndex] ?? restored[0])?.id ?? get().activeTabId,
        });
      },
      openRepoInTab: (repo) => {
        const { tabs, activeTabId } = get();
        const existing = tabs.find((t) => t.kind === "repo" && t.repo.path === repo.path);
        if (existing) {
          set({ activeTabId: existing.id });
          return;
        }
        const active = tabs.find((t) => t.id === activeTabId);
        if (active?.kind === "welcome") {
          set({
            tabs: tabs.map((t) => (t.id === active.id ? { id: t.id, kind: "repo", repo } : t)),
          });
        } else {
          const tab: Tab = { id: newId(), kind: "repo", repo };
          // A worktree opens next to its repository's tabs (and the repository next to its
          // worktrees).
          const group = tabGroup(tab);
          const last = tabs.findLastIndex((t) => tabGroup(t) === group);
          const next = [...tabs];
          next.splice(last === -1 ? tabs.length : last + 1, 0, tab);
          set({ tabs: next, activeTabId: tab.id });
        }
      },
      openInbox: () => {
        const { tabs, activeTabId } = get();
        const existing = tabs.find((t) => t.kind === "inbox");
        if (existing) {
          set({ activeTabId: existing.id });
          return;
        }
        const active = tabs.find((t) => t.id === activeTabId);
        if (active?.kind === "welcome") {
          set({ tabs: tabs.map((t) => (t.id === active.id ? { id: t.id, kind: "inbox" } : t)) });
          return;
        }
        const tab: Tab = { id: newId(), kind: "inbox" };
        set({ tabs: [...tabs, tab], activeTabId: tab.id });
      },
      openWorkspace: (folder) => {
        const { tabs, activeTabId } = get();
        const existing = tabs.find((t) => t.kind === "workspace" && t.folder === folder);
        if (existing) {
          set({ activeTabId: existing.id });
          return;
        }
        const active = tabs.find((t) => t.id === activeTabId);
        if (active?.kind === "welcome") {
          set({
            tabs: tabs.map((t) =>
              t.id === active.id ? { id: t.id, kind: "workspace", folder } : t,
            ),
          });
          return;
        }
        const tab: Tab = { id: newId(), kind: "workspace", folder };
        set({ tabs: [...tabs, tab], activeTabId: tab.id });
      },
      renameWorkspace: (from, to) => {
        const { tabs } = get();
        const hit = tabs.filter((t) => t.kind === "workspace" && t.folder === from);
        if (hit.length === 0) return;
        if (to !== null) {
          set({
            tabs: tabs.map((t) =>
              t.kind === "workspace" && t.folder === from ? { ...t, folder: to } : t,
            ),
          });
        } else {
          for (const t of hit) get().closeTab(t.id);
        }
      },
      showWelcomeInActiveTab: () => {
        const { activeTabId } = get();
        set((s) => ({
          tabs: s.tabs.map((t) => (t.id === activeTabId ? { id: t.id, kind: "welcome" } : t)),
        }));
      },
      setTheme: (theme) => set({ theme }),
      cycleTheme: () => {
        const i = THEMES.indexOf(get().theme);
        set({ theme: THEMES[(i + 1) % THEMES.length] ?? "dark" });
      },
      setZoom: (zoom) => set({ zoom: ZOOM_STEPS[nearestZoomIndex(zoom)] ?? 1 }),
      zoomBy: (direction) => {
        const i = nearestZoomIndex(get().zoom);
        const next = Math.max(0, Math.min(ZOOM_STEPS.length - 1, i + direction));
        set({ zoom: ZOOM_STEPS[next] ?? 1 });
      },
      setOp: (op) => set({ op }),
    }),
    {
      name: "arbor-ui",
      storage: createJSONStorage(() => localStorage),
      // Settings saved before the first-run screen existed belong to someone who already
      // set Arbor up: only a fresh install sees it.
      merge: (persisted, current) => {
        const saved = (persisted ?? null) as Partial<UiState> | null;
        return { ...current, ...saved, onboarded: saved ? (saved.onboarded ?? true) : false };
      },
      // Tabs are restored from SQLite in phase 1; only appearance is kept here for now.
      partialize: (s) => ({
        theme: s.theme,
        zoom: s.zoom,
        graphDensity: s.graphDensity,
        pullMode: s.pullMode,
        autoStash: s.autoStash,
        learningMode: s.learningMode,
        checkUpdates: s.checkUpdates,
        pushAfterCommit: s.pushAfterCommit,
        fileView: s.fileView,
        autoFetchMinutes: s.autoFetchMinutes,
        language: s.language,
        onboarded: s.onboarded,
        keyOverrides: s.keyOverrides,
        externalEditor: s.externalEditor,
        collapsedRefs: s.collapsedRefs,
        graphLayouts: s.graphLayouts,
        graphColumns: s.graphColumns,
        repoManager: s.repoManager,
        externalTerminal: s.externalTerminal,
        externalDiffTool: s.externalDiffTool,
        diffMode: s.diffMode,
        diffWrap: s.diffWrap,
        diffMinimap: s.diffMinimap,
        diffIgnoreWhitespace: s.diffIgnoreWhitespace,
        imageDiffMode: s.imageDiffMode,
        dimMerges: s.dimMerges,
        leftPanel: s.leftPanel,
        rightPanel: s.rightPanel,
        terminal: s.terminal,
        terminalShell: s.terminalShell,
        aiEnabled: s.aiEnabled,
        aiProvider: s.aiProvider,
        aiModel: s.aiModel,
        aiTaskModels: s.aiTaskModels,
      }),
    },
  ),
);

export const selectActiveTab = (s: UiState) => s.tabs.find((t) => t.id === s.activeTabId);
