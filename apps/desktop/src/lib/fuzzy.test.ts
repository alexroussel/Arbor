import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyMatch } from "./fuzzy";

describe("fuzzyMatch", () => {
  it("matches subsequences in order only", () => {
    expect(fuzzyMatch("abc", "a-b-c")).not.toBeNull();
    expect(fuzzyMatch("acb", "abc")).toBeNull();
  });

  it("is case-insensitive and returns indices", () => {
    expect(fuzzyMatch("API", "lumen-api")?.indices).toEqual([6, 7, 8]);
  });

  it("ranks substrings and word starts higher", () => {
    const exact = fuzzyMatch("orb", "orbit-mobile")!.score;
    const scattered = fuzzyMatch("orb", "aurora-web")!.score;
    expect(exact).toBeGreaterThan(scattered);
  });

  it("empty query matches everything", () => {
    expect(fuzzyMatch("  ", "x")).toEqual({ score: 0, indices: [] });
  });
});

describe("fuzzyFilter", () => {
  const repos = [
    { name: "aurora-web", path: "/code/aurora-web" },
    { name: "orbit-mobile", path: "/code/orbit-mobile" },
    { name: "tidepool", path: "/archive/tidepool" },
  ];

  it("sorts by best match and prefers the primary field", () => {
    const out = fuzzyFilter(repos, "orb", (r) => [r.name, r.path]);
    expect(out.map((o) => o.item.name)).toEqual(["orbit-mobile", "aurora-web"]);
    expect(out[0]!.field).toBe(0);
  });

  it("falls back to secondary fields", () => {
    const out = fuzzyFilter(repos, "archive", (r) => [r.name, r.path]);
    expect(out.map((o) => o.item.name)).toEqual(["tidepool"]);
    expect(out[0]!.field).toBe(1);
  });
});
