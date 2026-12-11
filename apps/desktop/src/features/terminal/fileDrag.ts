/**
 * Dragging a file row onto the integrated terminal inserts its path. Pointer events
 * rather than HTML5 drag and drop, which the desktop window's file drop handler takes.
 */
import type { PointerEvent as ReactPointerEvent } from "react";

export const INSERT_PATH_EVENT = "arbor-insert-path";

const dropZone = (x: number, y: number) =>
  document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-terminal-drop]") ?? null;

/** `onPointerDown` handler of a file row; does nothing while no terminal is shown. */
export function startFileDrag(e: ReactPointerEvent, path: string, hint: string) {
  if (e.button !== 0 || !document.querySelector("[data-terminal-drop]")) return;
  const startX = e.clientX;
  const startY = e.clientY;
  let ghost: HTMLDivElement | null = null;
  let over: HTMLElement | null = null;
  const setOver = (el: HTMLElement | null) => {
    if (el === over) return;
    over?.removeAttribute("data-drop-over");
    el?.setAttribute("data-drop-over", "");
    over = el;
  };
  const move = (ev: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
      ghost = document.createElement("div");
      ghost.className =
        "pointer-events-none fixed z-50 rounded-ui bg-bg-4 px-2 py-1 text-fg-0 shadow-lg ring-1 ring-line";
      ghost.textContent = path.split("/").pop() ?? path;
      ghost.title = hint;
      document.body.appendChild(ghost);
    }
    ghost.style.left = `${ev.clientX + 12}px`;
    ghost.style.top = `${ev.clientY + 8}px`;
    setOver(dropZone(ev.clientX, ev.clientY));
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (!ghost) return;
    ghost.remove();
    setOver(null);
    // The click that ends a drag must not select the row.
    window.addEventListener("click", (c) => c.stopPropagation(), { capture: true, once: true });
    dropZone(ev.clientX, ev.clientY)?.dispatchEvent(
      new CustomEvent(INSERT_PATH_EVENT, { detail: path }),
    );
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
