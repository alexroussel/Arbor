import { create } from "zustand";
import type { Issue } from "../../ipc";

export type RepoMainView = "list" | "agents";

interface AgentsUi {
  /** What the main area of each repository shows. */
  view: Record<string, RepoMainView>;
  setView: (repo: string, view: RepoMainView) => void;
  /** The "New agent session" dialog, per repository, with the issue it starts from. */
  dialog: Record<string, { issue: Issue | null } | undefined>;
  openDialog: (repo: string, issue?: Issue | null) => void;
  closeDialog: (repo: string) => void;
  /** Terminal session key of each agent session started in this run. */
  terminals: Record<number, string>;
  setTerminal: (session: number, key: string) => void;
}

export const useAgentsUi = create<AgentsUi>()((set) => ({
  view: {},
  setView: (repo, view) => set((s) => ({ view: { ...s.view, [repo]: view } })),
  dialog: {},
  openDialog: (repo, issue = null) =>
    set((s) => ({
      dialog: { ...s.dialog, [repo]: { issue } },
      view: { ...s.view, [repo]: "agents" },
    })),
  closeDialog: (repo) => set((s) => ({ dialog: { ...s.dialog, [repo]: undefined } })),
  terminals: {},
  setTerminal: (session, key) => set((s) => ({ terminals: { ...s.terminals, [session]: key } })),
}));
