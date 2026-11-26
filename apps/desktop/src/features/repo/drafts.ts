import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export interface Draft {
  summary: string;
  description: string;
}

interface DraftState {
  /** Keyed by `<repo path>::<branch>`. */
  drafts: Record<string, Draft>;
  setDraft: (key: string, draft: Draft | null) => void;
}

/** Commit message drafts, one per repository and branch (kept in this browser profile). */
export const useDrafts = create<DraftState>()(
  persist(
    (set) => ({
      drafts: {},
      setDraft: (key, draft) =>
        set((s) => {
          const rest = Object.fromEntries(Object.entries(s.drafts).filter(([k]) => k !== key));
          return {
            drafts:
              draft && (draft.summary || draft.description) ? { ...rest, [key]: draft } : rest,
          };
        }),
    }),
    { name: "arbor-drafts", storage: createJSONStorage(() => localStorage) },
  ),
);
