import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The UI zoom is CSS `zoom` on <html>. Viewport units (vh, vw, dvh…) are not scaled by it, so
// a `100vh` box is twice the window at 200 %. Fixed elements size against the viewport with
// percentages instead, which do follow the zoom.
const roots = ["src", "../../packages/ui/src"].map((p) => resolve(process.cwd(), p));
const unit = /\b\d+(?:\.\d+)?(?:[dsl]?v[hw]|vmin|vmax)\b/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(tsx?|css)$/.test(e.name) && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

describe("zoom-safe sizing", () => {
  it("uses no viewport units", () => {
    const offenders = roots.flatMap(files).flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .flatMap((line, i) => (unit.test(line) ? [`${f}:${i + 1}`] : [])),
    );
    expect(offenders).toEqual([]);
  });
});
