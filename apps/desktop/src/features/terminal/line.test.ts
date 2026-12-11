import { describe, expect, it } from "vitest";
import { completeGit, LineTracker, quotePath, runsGit } from "./line";

describe("LineTracker", () => {
  it("returns submitted lines and follows backspace", () => {
    const t = new LineTracker();
    expect(t.feed("git stas")).toEqual([]);
    expect(t.feed("\x7ftus\r")).toEqual(["git status"]);
    expect(t.line).toBe("");
  });

  it("forgets the line after cursor keys, until the next Enter", () => {
    const t = new LineTracker();
    expect(t.feed("\x1b[Agi\r")).toEqual([null]);
    expect(t.feed("ls\r")).toEqual(["ls"]);
  });

  it("drops the line on Ctrl+C", () => {
    const t = new LineTracker();
    t.feed("rm -rf\x03");
    expect(t.feed("pwd\r")).toEqual(["pwd"]);
  });
});

describe("runsGit", () => {
  it("recognises git, with a path or an extension", () => {
    expect(runsGit("git status")).toBe(true);
    expect(runsGit("  git.exe pull")).toBe(true);
    expect(runsGit("/usr/bin/git log")).toBe(true);
    expect(runsGit("gitk")).toBe(false);
    expect(runsGit("echo git")).toBe(false);
  });
});

describe("completeGit", () => {
  const branches = ["main", "feature/login", "feature/logout"];
  it("completes a unique subcommand with a space", () => {
    expect(completeGit("git sta", branches)).toBe(null); // stash, status
    expect(completeGit("git stat", branches)).toBe("us ");
    expect(completeGit("git chec", branches)).toBe("kout ");
  });
  it("completes branches up to the common prefix", () => {
    expect(completeGit("git switch fe", branches)).toBe("ature/log");
    expect(completeGit("git switch m", branches)).toBe("ain ");
    expect(completeGit("git switch -", branches)).toBe(null);
  });
  it("ignores other commands", () => {
    expect(completeGit("ls ma", branches)).toBe(null);
    expect(completeGit("git commit -m fe", branches)).toBe(null);
  });
});

describe("quotePath", () => {
  it("quotes only when needed", () => {
    expect(quotePath("src/app.ts")).toBe("src/app.ts");
    expect(quotePath("my file.txt")).toBe("'my file.txt'");
    expect(quotePath("it's here.txt")).toBe("'it''s here.txt'");
  });
});
