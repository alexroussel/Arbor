import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Contrast of the theme tokens, read straight from the design system's stylesheet
// (tests run from apps/desktop).
const css = readFileSync(resolve(process.cwd(), "../../packages/ui/src/styles.css"), "utf8");

function tokens(theme: string): Record<string, string> {
  const block = new RegExp(`\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\b/g))
    out[m[1] ?? ""] = m[2] ?? "";
  return out;
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (c: number[]) => {
  const [r = 0, g = 0, b = 0] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
};
/** `fg` drawn at `alpha` over `bg`, as the file status badges do. */
const tint = (fg: number[], bg: number[], alpha: number) =>
  fg.map((v, i) => v * alpha + (bg[i] ?? 0) * (1 - alpha));

// WCAG 2.1 AA: 4.5:1 for text, 3:1 for the focus ring. Every text level holds on every
// surface up to hover (bg-3); the main levels also on the selected surface (bg-4).
const TEXT_ON_ALL = ["fg-0", "fg-1", "fg-2"];
const TEXT_UP_TO_HOVER = ["fg-3", "accent", "success", "warning", "danger", "file-renamed"];

describe.each(["dark", "light", "high-contrast"])("%s theme tokens", (theme) => {
  const t = tokens(theme);
  it("are found in the stylesheet", () => {
    expect(Object.keys(t).length).toBeGreaterThan(10);
  });
  const surface = (k: string) => rgb(t[k] ?? "");
  const all = ["bg-0", "bg-1", "bg-2", "bg-3", "bg-4"];

  it("keeps every text level at AA (4.5:1) on the surfaces it is drawn on", () => {
    const check = (fg: string, bgs: string[]) => {
      for (const bg of bgs)
        expect(contrast(rgb(t[fg] ?? ""), surface(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(
          4.5,
        );
    };
    for (const fg of TEXT_ON_ALL) check(fg, all);
    for (const fg of TEXT_UP_TO_HOVER) check(fg, all.slice(0, 4));
    expect(
      contrast(rgb(t["accent-fg"] ?? ""), surface("accent")),
      "accent-fg",
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the focus ring visible (3:1) on every surface", () => {
    for (const bg of all)
      expect(contrast(rgb(t.focus ?? ""), surface(bg)), `focus on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  it("keeps file status letters readable on their tinted badge", () => {
    const panel = rgb(t["bg-1"] ?? "");
    for (const k of Object.keys(t).filter((k) => k.startsWith("file-"))) {
      const c = rgb(t[k] ?? "");
      expect(contrast(c, tint(c, panel, 0.18)), k).toBeGreaterThanOrEqual(3);
    }
  });
});
