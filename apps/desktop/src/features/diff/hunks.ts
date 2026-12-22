import type { Hunk, LineRef } from "../../ipc";

/** One changed line of a hunk, with its number on its own side and its anchor on the new side. */
export interface ChangedLine {
  ref: LineRef;
  /** New-side line the change sits at (for a removed line: the line that follows it). */
  anchor: number;
}

export interface HunkInfo {
  index: number;
  hunk: Hunk;
  changes: ChangedLine[];
  /** First and last new-side lines touched by the hunk's changes. */
  firstNew: number;
  lastNew: number;
}

/**
 * Deleted lines above which only the side-by-side view is offered. The other views draw every
 * deleted line at once, on screen or not, which freezes the page for a rewritten large file.
 */
export const MAX_INLINE_DELETIONS = 2000;

/** Walks hunk lines to number every `+` / `-` line the way the backend does. */
export function analyzeHunks(hunks: Hunk[]): HunkInfo[] {
  return hunks.map((hunk, index) => {
    let oldNo = hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart;
    let newNo = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart;
    const changes: ChangedLine[] = [];
    for (const line of hunk.lines) {
      const tag = line[0];
      if (tag === " ") {
        oldNo++;
        newNo++;
      } else if (tag === "-") {
        changes.push({ ref: { old: true, line: oldNo }, anchor: newNo });
        oldNo++;
      } else if (tag === "+") {
        changes.push({ ref: { old: false, line: newNo }, anchor: newNo });
        newNo++;
      }
    }
    return {
      index,
      hunk,
      changes,
      // Anchors only grow along the hunk.
      firstNew: changes[0]?.anchor ?? hunk.newStart,
      lastNew: changes[changes.length - 1]?.anchor ?? hunk.newStart,
    };
  });
}

/**
 * Changed lines picked by a selection of new-side lines `from..=to` (modified editor):
 * added lines in the range, and removed lines anchored in it.
 */
export function linesInNewRange(info: HunkInfo[], from: number, to: number): LineRef[] {
  return info.flatMap((h) =>
    h.changes.filter((c) => c.anchor >= from && c.anchor <= to).map((c) => c.ref),
  );
}

/** Removed lines picked by a selection of old-side lines `from..=to` (original editor). */
export function linesInOldRange(info: HunkInfo[], from: number, to: number): LineRef[] {
  return info.flatMap((h) =>
    h.changes.filter((c) => c.ref.old && c.ref.line >= from && c.ref.line <= to).map((c) => c.ref),
  );
}
