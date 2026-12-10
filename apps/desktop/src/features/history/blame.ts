import type { BlameCommit } from "../../ipc";

/** A run of consecutive lines last changed by the same commit. */
export interface BlameBlock {
  /** First line, 0-based. */
  start: number;
  count: number;
  commit: number;
}

/** Groups consecutive lines that share a commit. */
export function blameBlocks(lines: number[]): BlameBlock[] {
  const blocks: BlameBlock[] = [];
  lines.forEach((commit, i) => {
    const last = blocks[blocks.length - 1];
    if (last && last.commit === commit) last.count++;
    else blocks.push({ start: i, count: 1, commit });
  });
  return blocks;
}

/**
 * How old each commit is among the file's commits, from 0 (newest, or not committed yet)
 * to 1 (oldest), evenly spread by rank so a long-lived file still shows a gradient.
 */
export function ageOf(commits: BlameCommit[]): number[] {
  const times = [...new Set(commits.filter((c) => !c.uncommitted).map((c) => c.authorTime))].sort(
    (a, b) => b - a,
  );
  const rank = new Map(times.map((t, i) => [t, i]));
  const span = Math.max(1, times.length - 1);
  return commits.map((c) => (c.uncommitted ? 0 : (rank.get(c.authorTime) ?? 0) / span));
}

/** The age bar's color: warm for recent changes, fading to the muted text color. */
export function ageColor(age: number): string {
  const warm = Math.round((1 - age) * 100);
  return `color-mix(in oklab, var(--warning) ${warm}%, var(--fg-3))`;
}
