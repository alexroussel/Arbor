import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { getBackend, unwrap, type InboxGroup, type InboxItem, type ProviderKind } from "../../ipc";
import { fuzzyMatch } from "../../lib/fuzzy";
import { useAccounts } from "../integrations/useAccounts";

export const INBOX_KEY = ["inbox"] as const;
const INBOX_KINDS: ProviderKind[] = ["github", "gitlab", "jira"];
const REFRESH_MS = 10 * 60_000;

/**
 * Pull requests and issues of every connected account. Nothing is asked while no GitHub,
 * GitLab or Jira account is connected; then it refreshes every 10 minutes.
 */
export function useInbox() {
  const { accounts } = useAccounts();
  const enabled = accounts.some((a) => INBOX_KINDS.includes(a.kind));
  const query = useQuery({
    queryKey: INBOX_KEY,
    queryFn: async () => unwrap(await (await getBackend()).commands.inbox()),
    enabled,
    staleTime: 2 * 60_000,
    refetchInterval: REFRESH_MS,
  });
  return { ...query, enabled };
}

/** Pins and snoozes, by item id; snoozes hold the end time in ms. */
export interface InboxMarks {
  pins: string[];
  snoozes: Record<string, number>;
}

const MARKS_KEY = "inbox.marks";

export const useInboxMarks = create<
  InboxMarks & {
    loaded: boolean;
    load: () => Promise<void>;
    togglePin: (id: string) => void;
    snooze: (id: string, until: number | null) => void;
  }
>((set, get) => {
  const save = () => {
    const { pins, snoozes } = get();
    void getBackend().then((b) =>
      b.commands.setSetting(MARKS_KEY, JSON.stringify({ pins, snoozes })),
    );
  };
  return {
    pins: [],
    snoozes: {},
    loaded: false,
    load: async () => {
      if (get().loaded) return;
      set({ loaded: true });
      const saved = await (await getBackend()).commands.getSetting(MARKS_KEY);
      if (saved.status !== "ok" || !saved.data) return;
      try {
        const marks = JSON.parse(saved.data) as Partial<InboxMarks>;
        // Expired snoozes are dropped as they load.
        const now = Date.now();
        set({
          pins: Array.isArray(marks.pins) ? marks.pins : [],
          snoozes: Object.fromEntries(
            Object.entries(marks.snoozes ?? {}).filter(([, until]) => until > now),
          ),
        });
      } catch {
        // A corrupt document only loses the marks.
      }
    },
    togglePin: (id) => {
      set((s) => ({
        pins: s.pins.includes(id) ? s.pins.filter((p) => p !== id) : [...s.pins, id],
      }));
      save();
    },
    snooze: (id, until) => {
      set((s) => {
        const snoozes = Object.fromEntries(Object.entries(s.snoozes).filter(([k]) => k !== id));
        if (until !== null) snoozes[id] = until;
        return { snoozes };
      });
      save();
    },
  };
});

/** Loads the saved pins and snoozes once. */
export function useLoadInboxMarks() {
  useEffect(() => {
    void useInboxMarks.getState().load();
  }, []);
}

export const DAY_MS = 24 * 3_600_000;

export interface InboxFilter {
  text: string;
  kind: "all" | "pull" | "issue";
  /** `provider:repo`, or null for every repository. */
  repo: string | null;
  showSnoozed: boolean;
}

export const repoKey = (i: InboxItem) => `${i.provider}:${i.repo}`;

export type SectionId = "pinned" | InboxGroup | "snoozed";

export interface InboxSection {
  id: SectionId;
  items: InboxItem[];
}

const GROUP_ORDER: InboxGroup[] = [
  "needsReview",
  "changesRequested",
  "checksFailing",
  "readyToMerge",
  "waitingForReview",
  "draft",
  "assigned",
  "involved",
];

/**
 * Sorts filtered items into sections: pinned first, then each group in order, then (when
 * asked) the snoozed ones. Also counts the snoozed items the filter hides.
 */
export function sectionsOf(
  items: InboxItem[],
  marks: InboxMarks,
  filter: InboxFilter,
  now: number,
): { sections: InboxSection[]; snoozed: number } {
  const text = filter.text.trim();
  const shown = [...items]
    .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt))
    .filter(
      (i) =>
        (filter.kind === "all" || i.kind === filter.kind) &&
        (filter.repo === null || repoKey(i) === filter.repo) &&
        (!text || fuzzyMatch(text, `${i.repo} ${i.key} ${i.title} ${i.author ?? ""}`) !== null),
    );
  const isSnoozed = (i: InboxItem) => (marks.snoozes[i.id] ?? 0) > now;
  const pinned = new Set(marks.pins);
  const sections: InboxSection[] = [];
  const push = (id: SectionId, list: InboxItem[]) => {
    if (list.length > 0) sections.push({ id, items: list });
  };
  const awake = shown.filter((i) => !isSnoozed(i));
  push(
    "pinned",
    awake.filter((i) => pinned.has(i.id)),
  );
  for (const g of GROUP_ORDER) {
    push(
      g,
      awake.filter((i) => i.group === g && !pinned.has(i.id)),
    );
  }
  const snoozed = shown.filter(isSnoozed);
  if (filter.showSnoozed) push("snoozed", snoozed);
  return { sections, snoozed: snoozed.length };
}

/** Status-bar counts: reviews asked of the user, and the user's pull requests that need them. */
export function inboxSummary(items: InboxItem[], marks: InboxMarks, now: number) {
  const awake = items.filter((i) => (marks.snoozes[i.id] ?? 0) <= now);
  return {
    review: awake.filter((i) => i.group === "needsReview").length,
    blocked: awake.filter((i) => i.group === "changesRequested" || i.group === "checksFailing")
      .length,
    total: awake.length,
  };
}
