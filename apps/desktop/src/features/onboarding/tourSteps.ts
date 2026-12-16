import { create } from "zustand";
import { getBackend, unwrap } from "../../ipc";
import { useUi } from "../../app/store";

/** One stop of the guided tour: the `data-tour` element it points at (none: centered). */
export interface TourStep {
  id: string;
  target: string | null;
}

export const TOUR_STEPS: TourStep[] = [
  { id: "graph", target: "graph" },
  { id: "details", target: "details" },
  { id: "sidebar", target: "sidebar" },
  { id: "sync", target: "sync" },
  { id: "undo", target: "undo" },
  { id: "views", target: "views" },
  { id: "palette", target: null },
];

export const useTour = create<{
  step: number | null;
  go: (step: number | null) => void;
}>((set) => ({
  step: null,
  go: (step) => set({ step: step === null || step < 0 || step >= TOUR_STEPS.length ? null : step }),
}));

export function startTour() {
  useTour.getState().go(0);
}

/** Opens (building it the first time) the demo repository, then starts the tour on it. */
export async function takeTour() {
  const repo = unwrap(await (await getBackend()).commands.openDemoRepository());
  const ui = useUi.getState();
  ui.openRepoInTab(repo);
  // The tour points at both side panels.
  if (!ui.leftPanel.open) ui.toggleLeftPanel();
  if (!ui.rightPanel.open) ui.toggleRightPanel();
  startTour();
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where the step's card goes: beside the highlighted element where it fits (below, above,
 * right, left), else in the middle of the window. `card` is the card's size.
 */
export function placeCard(
  target: Rect | null,
  card: { w: number; h: number },
  view: { w: number; h: number },
  gap = 12,
): { x: number; y: number } {
  const center = { x: (view.w - card.w) / 2, y: (view.h - card.h) / 2 };
  if (!target) return center;
  const clampX = (x: number) => Math.min(Math.max(gap, x), view.w - card.w - gap);
  const clampY = (y: number) => Math.min(Math.max(gap, y), view.h - card.h - gap);
  const midX = target.x + target.w / 2 - card.w / 2;
  const midY = target.y + target.h / 2 - card.h / 2;
  if (target.y + target.h + gap + card.h <= view.h - gap)
    return { x: clampX(midX), y: target.y + target.h + gap };
  if (target.y - gap - card.h >= gap) return { x: clampX(midX), y: target.y - gap - card.h };
  if (target.x + target.w + gap + card.w <= view.w - gap)
    return { x: target.x + target.w + gap, y: clampY(midY) };
  if (target.x - gap - card.w >= gap) return { x: target.x - gap - card.w, y: clampY(midY) };
  // A large element (the graph): the card sits inside it, near its bottom.
  return { x: clampX(midX), y: clampY(target.y + target.h - card.h - gap * 2) };
}
