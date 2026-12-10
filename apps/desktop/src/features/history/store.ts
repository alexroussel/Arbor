import { create } from "zustand";

/** What the history view of a repository shows. */
export interface HistoryTarget {
  /** The file or folder, as named in the working tree. */
  path: string;
  folder: boolean;
  mode: "history" | "blame";
  /** Blame of an older version: the commit and the file's name there. */
  rev?: { sha: string; path: string } | null;
}

/** The open history view of each repository, shown in place of the graph. */
export const useHistoryView = create<{
  views: Record<string, HistoryTarget | undefined>;
  open: (repo: string, target: HistoryTarget) => void;
  close: (repo: string) => void;
}>((set) => ({
  views: {},
  open: (repo, target) => set((s) => ({ views: { ...s.views, [repo]: target } })),
  close: (repo) => set((s) => ({ views: { ...s.views, [repo]: undefined } })),
}));

export const openHistory = (repo: string, path: string, folder = false) =>
  useHistoryView.getState().open(repo, { path, folder, mode: "history" });

export const openBlame = (repo: string, path: string) =>
  useHistoryView.getState().open(repo, { path, folder: false, mode: "blame" });
