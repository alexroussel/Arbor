import { describe, expect, it } from "vitest";
import { ignoreSuggestions } from "./suggest";

describe("ignoreSuggestions", () => {
  it("offers the file, its extension and its folder", () => {
    expect(ignoreSuggestions("logs/debug.log")).toEqual([
      { kind: "file", pattern: "/logs/debug.log" },
      { kind: "extension", pattern: "*.log" },
      { kind: "folder", pattern: "/logs/" },
    ]);
  });

  it("skips the extension of dotfiles and the folder at the root", () => {
    expect(ignoreSuggestions(".env")).toEqual([{ kind: "file", pattern: "/.env" }]);
  });

  it("escapes special characters", () => {
    expect(ignoreSuggestions("a[1]/#notes*.txt")[0]?.pattern).toBe("/a\\[1\\]/\\#notes\\*.txt");
  });
});
