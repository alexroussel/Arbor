import { describe, expect, it } from "vitest";
import { placeCard } from "./tourSteps";

const view = { w: 1200, h: 800 };
const card = { w: 300, h: 160 };

describe("tour card placement", () => {
  it("goes below a toolbar button, centered on it and kept in the window", () => {
    expect(placeCard({ x: 500, y: 20, w: 100, h: 40 }, card, view)).toEqual({ x: 400, y: 72 });
    expect(placeCard({ x: 1150, y: 20, w: 40, h: 40 }, card, view)).toEqual({ x: 888, y: 72 });
  });
  it("goes beside a tall panel, and inside one that fills the window", () => {
    expect(placeCard({ x: 0, y: 60, w: 280, h: 720 }, card, view)).toEqual({ x: 292, y: 340 });
    expect(placeCard({ x: 900, y: 60, w: 300, h: 720 }, card, view)).toEqual({ x: 588, y: 340 });
    expect(placeCard({ x: 0, y: 0, w: 1200, h: 800 }, card, view)).toEqual({ x: 450, y: 616 });
  });
  it("is centered without a target", () => {
    expect(placeCard(null, card, view)).toEqual({ x: 450, y: 320 });
  });
});
