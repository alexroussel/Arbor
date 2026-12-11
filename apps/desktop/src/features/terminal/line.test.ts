import { describe, expect, it } from "vitest";
import { completeGit, LineTracker, quotePath, runsGit, shellFamily } from "./line";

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
    expect(completeGit("git switch x", ["x$(rm -rf ~)"])).toBe(null);
  });
  it("ignores other commands", () => {
    expect(completeGit("ls ma", branches)).toBe(null);
    expect(completeGit("git commit -m fe", branches)).toBe(null);
  });
});

describe("quotePath", () => {
  it("always quotes, per shell family", () => {
    expect(quotePath("src/app.ts", "powershell")).toBe("'src/app.ts'");
    expect(quotePath("it's.txt", "powershell")).toBe("'it''s.txt'");
    expect(quotePath("it\u2019s.txt", "powershell")).toBe("'it\u2019\u2019s.txt'");
    expect(quotePath("$(rm x)`y`.txt", "powershell")).toBe("'$(rm x)`y`.txt'");
    expect(quotePath("it's.txt", "posix")).toBe("'it'\\''s.txt'");
    expect(quotePath("my file.txt", "cmd")).toBe('"my file.txt"');
    expect(quotePath("it's\\.txt", "fish")).toBe("'it\\'s\\\\.txt'");
    expect(quotePath("src/app.ts", "other")).toBe("src/app.ts");
  });
  it("refuses what cannot be inserted safely", () => {
    expect(quotePath("a\nrm -rf x", "posix")).toBe(null);
    expect(quotePath("a\rb", "powershell")).toBe(null);
    expect(quotePath("100%.txt", "cmd")).toBe(null);
    expect(quotePath('a".txt', "cmd")).toBe(null);
    expect(quotePath("my file.txt", "other")).toBe(null);
  });
});

describe("shellFamily", () => {
  it("maps shells to quoting rules", () => {
    expect(shellFamily("", true)).toBe("powershell");
    expect(shellFamily("", false)).toBe("posix");
    expect(shellFamily("pwsh.exe", true)).toBe("powershell");
    expect(shellFamily("cmd.exe", true)).toBe("cmd");
    expect(shellFamily("/bin/zsh", false)).toBe("posix");
    expect(shellFamily("wsl.exe", true)).toBe("posix");
    expect(shellFamily("/usr/bin/fish", false)).toBe("fish");
    expect(shellFamily("/usr/bin/nu", false)).toBe("other");
  });
});
