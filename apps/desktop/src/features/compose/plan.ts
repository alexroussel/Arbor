import type { ComposedCommit } from "../../ipc";

/** One proposed commit while it is being composed. */
export interface Draft {
  key: string;
  summary: string;
  description: string;
  units: number[];
}

export interface History {
  past: Draft[][];
  present: Draft[];
  future: Draft[][];
  /** Consecutive edits with the same tag (typing in one field) make one undo step. */
  tag: string | null;
}

let counter = 0;
export const newKey = () => `c${++counter}`;

export const drafts = (plan: ComposedCommit[]): Draft[] =>
  plan.map((c) => ({ key: newKey(), ...c, units: [...c.units] }));

export const history = (present: Draft[]): History => ({
  past: [],
  present,
  future: [],
  tag: null,
});

/** Records `next` as a new step (or folds it into the last one when `tag` repeats). */
export function commit(h: History, next: Draft[], tag: string | null = null): History {
  if (tag !== null && tag === h.tag) return { ...h, present: next, future: [] };
  return { past: [...h.past, h.present], present: next, future: [], tag };
}

export function undo(h: History): History {
  const prev = h.past[h.past.length - 1];
  if (!prev) return h;
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future], tag: null };
}

export function redo(h: History): History {
  const [next, ...rest] = h.future;
  if (!next) return h;
  return { past: [...h.past, h.present], present: next, future: rest, tag: null };
}

/** Units in no commit: they stay uncommitted. */
export function leftOut(plan: Draft[], all: number[]): number[] {
  const used = new Set(plan.flatMap((d) => d.units));
  return all.filter((u) => !used.has(u));
}

/**
 * Moves `unit` into the commit `to` (or out of every commit when `to` is null), before the
 * unit `before` when given, else at the end.
 */
export function moveUnit(
  plan: Draft[],
  unit: number,
  to: string | null,
  before: number | null = null,
): Draft[] {
  return plan.map((d) => {
    const units = d.units.filter((u) => u !== unit);
    if (d.key !== to) return units.length === d.units.length ? d : { ...d, units };
    const at = before === null ? -1 : units.indexOf(before);
    if (at < 0) units.push(unit);
    else units.splice(at, 0, unit);
    return { ...d, units };
  });
}

export function addDraft(plan: Draft[]): Draft[] {
  return [...plan, { key: newKey(), summary: "", description: "", units: [] }];
}

/** Removes a commit; its units are left out. */
export const removeDraft = (plan: Draft[], key: string) => plan.filter((d) => d.key !== key);

export function moveDraft(plan: Draft[], key: string, by: -1 | 1): Draft[] {
  const i = plan.findIndex((d) => d.key === key);
  const j = i + by;
  if (i < 0 || j < 0 || j >= plan.length) return plan;
  const next = [...plan];
  [next[i], next[j]] = [next[j] as Draft, next[i] as Draft];
  return next;
}

export const editDraft = (plan: Draft[], key: string, patch: Partial<Draft>) =>
  plan.map((d) => (d.key === key ? { ...d, ...patch } : d));

/** The commits that will be created: those with changes. */
export const toCreate = (plan: Draft[]) => plan.filter((d) => d.units.length > 0);

/** What blocks creating the commits, if anything. */
export function problem(plan: Draft[]): "empty" | "summary" | null {
  const commits = toCreate(plan);
  if (commits.length === 0) return "empty";
  if (commits.some((d) => !d.summary.trim())) return "summary";
  return null;
}

export const toPlan = (plan: Draft[]): ComposedCommit[] =>
  toCreate(plan).map(({ summary, description, units }) => ({
    summary: summary.trim(),
    description: description.trim(),
    units,
  }));
