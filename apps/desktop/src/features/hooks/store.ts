import { create } from "zustand";

export interface HookReport {
  /** What ran: "commit" for the commit hooks. */
  op: "commit";
  output: string;
  /** A hook stopped the operation. */
  failed: boolean;
}

/** The last hook output per repository, shown until dismissed or replaced. */
export const useHookOutput = create<{
  reports: Record<string, HookReport>;
  show: (repo: string, report: HookReport) => void;
  clear: (repo: string) => void;
}>((set) => ({
  reports: {},
  show: (repo, report) => set((s) => ({ reports: { ...s.reports, [repo]: report } })),
  clear: (repo) =>
    set((s) => {
      if (!(repo in s.reports)) return s;
      return {
        reports: Object.fromEntries(Object.entries(s.reports).filter(([r]) => r !== repo)),
      };
    }),
}));

/** git's own wrapper around a failing command's output, removed for display. */
export function hookText(message: string): string {
  return message.replace(/^git exited with status [^:]*: /, "").trim();
}
