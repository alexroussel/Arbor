/**
 * Graph lane palette: 12 vivid, saturated colors. The order was optimized so that lanes
 * one and two apart stay distinguishable under normal vision, protanopia and deuteranopia
 * in both themes (checked by `apps/desktop/src/test/lanes.test.ts`).
 */
export const LANE_COLORS_DARK = [
  "#3fb4ff",
  "#2ee6a6",
  "#ff9f1c",
  "#5b8cff",
  "#ff5fa2",
  "#e8d500",
  "#d86bff",
  "#00c2d1",
  "#7bdc3a",
  "#a78bfa",
  "#f5f5f5",
  "#ff6b4a",
] as const;

export const LANE_COLORS_LIGHT = [
  "#0a7fd1",
  "#00a06b",
  "#d97400",
  "#2f5fe0",
  "#d6246e",
  "#a69400",
  "#a63bd4",
  "#008a99",
  "#4a9a10",
  "#7350e0",
  "#3d3d3d",
  "#d9381e",
] as const;

export function laneColor(index: number, theme: "dark" | "light" = "dark"): string {
  const palette = theme === "dark" ? LANE_COLORS_DARK : LANE_COLORS_LIGHT;
  const i = ((index % palette.length) + palette.length) % palette.length;
  return palette[i] as string;
}
