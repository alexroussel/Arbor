import { describe, expect, it } from "vitest";
import { LANE_COLORS_DARK, LANE_COLORS_LIGHT, laneColor } from "@arbor/ui";
import {
  DEUTERANOPIA,
  PROTANOPIA,
  deltaE,
  hexToLinear,
  linearToLab,
  simulate,
} from "./colorVision";

const palettes = { dark: LANE_COLORS_DARK, light: LANE_COLORS_LIGHT };
const visions = { normal: null, protanopia: PROTANOPIA, deuteranopia: DEUTERANOPIA } as const;

function lab(hex: string, vision: (typeof visions)[keyof typeof visions]) {
  const lin = hexToLinear(hex);
  return linearToLab(vision ? simulate(lin, vision) : lin);
}

describe("lane palette", () => {
  it("has 12 distinct colors per theme", () => {
    for (const p of Object.values(palettes)) {
      expect(p).toHaveLength(12);
      expect(new Set(p).size).toBe(12);
    }
  });

  it("wraps indices", () => {
    expect(laneColor(12)).toBe(laneColor(0));
    expect(laneColor(-1)).toBe(laneColor(11));
  });

  for (const [theme, palette] of Object.entries(palettes)) {
    for (const [name, matrix] of Object.entries(visions)) {
      it(`neighbouring lanes stay distinguishable (${theme}, ${name})`, () => {
        const min = name === "normal" ? 40 : 20;
        for (let i = 0; i < palette.length; i++) {
          const a = palette[i]!;
          const b = palette[(i + 1) % palette.length]!;
          const d = deltaE(lab(a, matrix), lab(b, matrix));
          expect(d, `${a} vs ${b}: ΔE ${d.toFixed(1)}`).toBeGreaterThanOrEqual(min);
        }
      });
    }
  }
});
