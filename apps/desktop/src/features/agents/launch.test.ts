import { describe, expect, it } from "vitest";
import { agentCommand, branchForTitle, setupLines } from "./launch";

const claude = {
  cwd: "/code/app-agent-x",
  program: "/usr/local/bin/claude",
  settings: "/code/app/.git/worktrees/x/arbor-claude-settings.json",
};

describe("agent launch lines", () => {
  it("quotes every argument for the shell", () => {
    expect(
      agentCommand("claude", claude, "posix", {
        name: "Fix it",
        prompt: "Work on issue #28: it's `broken`\n$(rm -rf ~)",
        resume: false,
      }),
    ).toBe(
      "'/usr/local/bin/claude' --settings '/code/app/.git/worktrees/x/arbor-claude-settings.json' -n 'Fix it' 'Work on issue #28: it'\\''s `broken` $(rm -rf ~)'",
    );
    expect(
      agentCommand(
        "claude",
        { ...claude, program: "C:\\Users\\me\\.local\\bin\\claude.exe", settings: null },
        "powershell",
        { name: "Fix", prompt: "say 'hi' $env:PATH", resume: false },
      ),
    ).toBe("& 'C:\\Users\\me\\.local\\bin\\claude.exe' -n 'Fix' 'say ''hi'' $env:PATH'");
  });

  it("cleans free text handed to a batch shim, which cmd.exe parses again", () => {
    const shim = { cwd: "C:\\code\\app-x", program: "C:\\npm\\codex.cmd", settings: null };
    expect(
      agentCommand("codex", shim, "powershell", {
        name: "",
        prompt: 'Fix "%PATH%" & calc ^ (now) | x > y! it\u2019s',
        resume: false,
      }),
    ).toBe("& 'C:\\npm\\codex.cmd' 'Fix PATH calc now x y it s'");
    // The same text for a real executable stays as typed.
    expect(
      agentCommand("codex", { ...shim, program: "C:\\bin\\codex.exe" }, "powershell", {
        name: "",
        prompt: "a & b",
        resume: false,
      }),
    ).toBe("& 'C:\\bin\\codex.exe' 'a & b'");
  });

  it("keeps hostile issue text inside one PowerShell argument", () => {
    const ps = { ...claude, settings: null };
    // PowerShell closes a single-quoted string on typographic quotes too.
    expect(
      agentCommand("claude", ps, "powershell", {
        name: "x",
        prompt: "Fix \u2019; calc; \u2018 \u201a \u201b",
        resume: false,
      }),
    ).toBe(
      "& '/usr/local/bin/claude' -n 'x' 'Fix \u2019\u2019; calc; \u2018\u2018 \u201a\u201a \u201b\u201b'",
    );
    // Control characters (escape sequences, C1 controls) drop the text altogether.
    for (const bad of ["a\u001b[2Jb", "a\u0085b", "a\u009bb"])
      expect(
        agentCommand("claude", ps, "powershell", { name: "x", prompt: bad, resume: false }),
      ).toBe("& '/usr/local/bin/claude' -n 'x'");
  });

  it("drops what cmd.exe cannot quote, and resumes", () => {
    expect(
      agentCommand("claude", { ...claude, settings: null }, "cmd", {
        name: "100% done",
        prompt: "ok",
        resume: false,
      }),
    ).toBe('"/usr/local/bin/claude" "ok"');
    expect(agentCommand("claude", claude, "posix", { name: "x", prompt: "y", resume: true })).toBe(
      "'/usr/local/bin/claude' --settings '/code/app/.git/worktrees/x/arbor-claude-settings.json' --continue",
    );
    expect(
      agentCommand("codex", { ...claude, program: "/bin/codex" }, "posix", {
        name: "x",
        prompt: null,
        resume: true,
      }),
    ).toBe("'/bin/codex' resume --last");
    expect(
      agentCommand("aider", { ...claude, program: "/bin/ai\nder" }, "posix", {
        name: "",
        prompt: null,
        resume: false,
      }),
    ).toBeNull();
  });

  it("never lets free text become an option", () => {
    expect(
      agentCommand("claude", { ...claude, settings: null }, "posix", {
        name: "--dangerously-skip-permissions",
        prompt: " --dangerously-skip-permissions",
        resume: false,
      }),
    ).toBe(
      "'/usr/local/bin/claude' -n 'dangerously-skip-permissions' 'dangerously-skip-permissions'",
    );
  });

  it("names branches and cleans setup lines", () => {
    expect(branchForTitle("Remind me before a task is due!")).toBe("agent/remind-me-before-a-task");
    expect(branchForTitle("¿¡")).toBe("");
    expect(setupLines("pnpm install\n\n  cp .env.example .env \r\nbad\u0007")).toEqual([
      "pnpm install",
      "cp .env.example .env",
    ]);
  });
});
