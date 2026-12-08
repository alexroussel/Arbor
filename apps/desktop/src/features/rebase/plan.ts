import type { PlanCommit, RebaseAction, RebaseStep } from "../../ipc";

/** One commit of the editor (newest first), with its action and edited message. */
export interface EditorItem extends PlanCommit {
  action: RebaseAction;
  /** New message for the commit this item starts (reword, or a squash group's base). */
  edited: string | null;
}

/** A commit of the result: a pick or reword `base` and the commits squashed into it. */
export interface ResultGroup {
  /** Index (in the editor list) of the commit the group starts with. */
  base: number;
  /** Indexes of every commit of the group, oldest first, `base` first. */
  members: number[];
  /** The resulting message: the edited one, or what git would write. */
  message: string;
  edited: boolean;
}

/**
 * Groups the editor list (newest first) into the commits of the result, oldest first.
 * `error` is set when the oldest kept commit is squashed: there is nothing to squash it into.
 */
export function buildGroups(items: EditorItem[]): { list: ResultGroup[]; error: boolean } {
  const list: ResultGroup[] = [];
  let error = false;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i] as EditorItem;
    if (it.action === "drop") continue;
    const last = list.at(-1);
    if (it.action === "squash" || it.action === "fixup") {
      if (!last) {
        error = true;
        continue;
      }
      last.members.push(i);
      continue;
    }
    list.push({ base: i, members: [i], message: "", edited: false });
  }
  for (const g of list) {
    const base = items[g.base] as EditorItem;
    if (base.edited !== null) {
      g.message = base.edited;
      g.edited = true;
      continue;
    }
    // Git keeps every message of a squash, and drops those of fixups.
    g.message = g.members
      .map((m) => items[m] as EditorItem)
      .filter((it, k) => k === 0 || it.action === "squash")
      .map((it) => it.message.trim())
      .join("\n\n");
  }
  return { list, error };
}

/**
 * The steps to send (oldest first). An edited message goes on the last commit of its group,
 * where the backend amends it once the group is complete.
 */
export function buildSteps(
  items: EditorItem[],
  groups: { list: ResultGroup[] } = buildGroups(items),
): RebaseStep[] {
  const messages = new Map<number, string>();
  for (const g of groups.list) {
    const base = items[g.base] as EditorItem;
    if (base.edited !== null) messages.set(g.members.at(-1) as number, base.edited);
  }
  const steps: RebaseStep[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i] as EditorItem;
    const message = messages.get(i);
    steps.push(
      message === undefined
        ? { sha: it.sha, action: it.action }
        : { sha: it.sha, action: it.action, message },
    );
  }
  return steps;
}
