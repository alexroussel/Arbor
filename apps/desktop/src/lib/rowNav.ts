import type { FocusEvent, KeyboardEvent } from "react";

/**
 * Keyboard for a grid of rows (file lists): the grid is one tab stop, the arrows move between
 * its `[role=row]` elements, Enter or Space opens the row, Left and Right fold and unfold a
 * folder row. Rows need `tabIndex={-1}` to take focus.
 */
const ROW = '[role="row"]';

function rowsOf(grid: HTMLElement): HTMLElement[] {
  return [...grid.querySelectorAll<HTMLElement>(ROW)];
}

export function onRowsKeyDown(e: KeyboardEvent<HTMLElement>) {
  const grid = e.currentTarget;
  const row = (e.target as HTMLElement).closest<HTMLElement>(ROW);
  const rows = rowsOf(grid);
  if (rows.length === 0) return;
  const at = row ? rows.indexOf(row) : -1;
  const go = (i: number) => {
    e.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, i))]?.focus();
  };
  switch (e.key) {
    case "ArrowDown":
      return go(at + 1);
    case "ArrowUp":
      return go(at <= 0 ? 0 : at - 1);
    case "Home":
      return go(0);
    case "End":
      return go(rows.length - 1);
    case "Enter":
    case " ":
      if (row && e.target === row) {
        e.preventDefault();
        row.click();
      }
      return;
    case "ArrowRight":
    case "ArrowLeft": {
      const expanded = row?.getAttribute("aria-expanded");
      if (row && expanded === (e.key === "ArrowLeft" ? "true" : "false")) {
        e.preventDefault();
        row.click();
      }
    }
  }
}

/** Focus landing on the grid itself goes to its selected row, or the first one. */
export function onRowsFocus(e: FocusEvent<HTMLElement>) {
  if (e.target !== e.currentTarget) return;
  const rows = rowsOf(e.currentTarget);
  (rows.find((r) => r.getAttribute("aria-selected") === "true") ?? rows[0])?.focus();
}

/** Props that make an element a keyboard-navigable grid of rows. */
export function rowGridProps(label: string) {
  return {
    role: "grid",
    "aria-label": label,
    tabIndex: 0,
    onKeyDown: onRowsKeyDown,
    onFocus: onRowsFocus,
  } as const;
}
