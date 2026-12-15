import { create } from "zustand";

/** Repositories whose commit composer is open. */
export const useComposer = create<{
  open: Record<string, boolean | undefined>;
  show: (repo: string) => void;
  close: (repo: string) => void;
}>((set) => ({
  open: {},
  show: (repo) => set((s) => ({ open: { ...s.open, [repo]: true } })),
  close: (repo) => set((s) => ({ open: { ...s.open, [repo]: undefined } })),
}));
