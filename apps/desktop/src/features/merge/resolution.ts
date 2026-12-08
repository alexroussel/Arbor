import type { MergeRegion } from "../../ipc";

/** The lines picked for one conflict, and in which order the two sides go. */
export interface Choice {
  ours: boolean[];
  theirs: boolean[];
  theirsFirst: boolean;
}

export type ConflictRegion = Extract<MergeRegion, { kind: "conflict" }>;

export const emptyChoice = (r: ConflictRegion): Choice => ({
  ours: r.ours.map(() => false),
  theirs: r.theirs.map(() => false),
  theirsFirst: false,
});

export const sideChoice = (r: ConflictRegion, side: "ours" | "theirs"): Choice => ({
  ours: r.ours.map(() => side === "ours"),
  theirs: r.theirs.map(() => side === "theirs"),
  theirsFirst: false,
});

export const hasPick = (c: Choice) => c.ours.some(Boolean) || c.theirs.some(Boolean);

/** The output lines of a conflict for `choice`. */
export function conflictOutput(r: ConflictRegion, c: Choice): string[] {
  const ours = r.ours.filter((_, i) => c.ours[i]);
  const theirs = r.theirs.filter((_, i) => c.theirs[i]);
  return c.theirsFirst ? [...theirs, ...ours] : [...ours, ...theirs];
}

/** Lines as text, each ended by a newline. */
export const linesText = (lines: string[]) => lines.map((l) => `${l}\n`).join("");

/**
 * The whole output for `choices` (one per conflict, in order), with the first line (1-based)
 * and line count of each conflict's part.
 */
export function buildOutput(
  regions: MergeRegion[],
  choices: Choice[],
): { text: string; spans: { line: number; count: number }[] } {
  let text = "";
  let line = 1;
  const spans: { line: number; count: number }[] = [];
  let k = 0;
  for (const r of regions) {
    const lines = r.kind === "same" ? r.lines : conflictOutput(r, choices[k] ?? emptyChoice(r));
    if (r.kind === "conflict") {
      spans.push({ line, count: lines.length });
      k++;
    }
    text += linesText(lines);
    line += lines.length;
  }
  return { text, spans };
}

/** The text to save: without the last newline when the file had none. */
export const finalText = (text: string, finalNewline: boolean) =>
  finalNewline || !text.endsWith("\n") ? text : text.slice(0, -1);
