/**
 * A pretend shell for the in-browser mock: echoes keystrokes, answers a few commands
 * (`git status`, `git log`, `ls`, `clear`, `exit`) and prints a prompt.
 */
import type { TerminalExit, TerminalOutput } from "./bindings";

type OutputListener = (e: TerminalOutput) => void;
type ExitListener = (e: TerminalExit) => void;

const GREEN = "\x1b[32m";
const BLUE = "\x1b[34m";
const RED = "\x1b[31m";
const RESET = "\x1b[0m";

const AGENTS = ["claude", "codex", "gemini", "opencode", "aider", "amp", "cursor-agent"];

function answer(line: string): string | null {
  // An agent CLI started by its path: `& '/usr/local/bin/claude' …` or `'/…/codex' …`.
  const program = /^(?:&\s*)?['"]?([^'"\s]+)/.exec(line.trim())?.[1] ?? "";
  const agent = AGENTS.find((a) => program === a || program.endsWith(`/${a}`));
  if (agent)
    return [
      `${BLUE}●${RESET} ${agent} (mock) is ready in this worktree.`,
      `  Type a request, or ${GREEN}/exit${RESET} to leave.`,
    ].join("\r\n");
  if (/^(pnpm|npm|yarn|bun) (install|i)\b/.test(line.trim()))
    return `Packages: +412\r\n${GREEN}Done in 2.4s${RESET}`;
  const [cmd, ...args] = line.trim().split(/\s+/);
  const sub = args[0];
  if (!cmd) return "";
  if (cmd === "git" && sub === "status")
    return [
      "On branch main",
      "Your branch is up to date with 'origin/main'.",
      "",
      "Changes not staged for commit:",
      `\t${RED}modified:   src/theme.ts${RESET}`,
      "",
    ].join("\r\n");
  if (cmd === "git" && sub === "log")
    return [
      `${GREEN}a1b2c3d${RESET} Add the theme switcher`,
      `${GREEN}e4f5a6b${RESET} Fix the header overflow`,
      `${GREEN}c7d8e9f${RESET} Initial commit`,
    ].join("\r\n");
  if (cmd === "git" && sub === "--version") return "git version 2.52.0";
  if (cmd === "git") return `git ${args.join(" ")}: done`;
  if (cmd === "ls" || cmd === "dir")
    return `${BLUE}src${RESET}  ${BLUE}docs${RESET}  package.json  README.md`;
  if (cmd === "echo") return args.join(" ");
  if (cmd === "clear" || cmd === "cls") return "\x1b[2J\x1b[H";
  if (cmd === "exit") return null;
  return `${cmd}: command not found`;
}

export function createMockTerminals() {
  const outputs = new Set<OutputListener>();
  const exits = new Set<ExitListener>();
  const shells = new Map<number, { line: string; prompt: string }>();
  let next = 1;
  const print = (id: number, data: string) =>
    setTimeout(() => outputs.forEach((l) => l({ id, data })), 0);

  return {
    open(cwd: string): number {
      const id = next++;
      const name = cwd.split(/[\\/]/).filter(Boolean).pop() ?? "~";
      const prompt = `${GREEN}demo${RESET} ${BLUE}~/${name}${RESET} $ `;
      shells.set(id, { line: "", prompt });
      print(id, `Demo shell (mock backend)\r\n${prompt}`);
      return id;
    },
    write(id: number, data: string) {
      const shell = shells.get(id);
      if (!shell) return;
      for (const ch of data) {
        if (ch === "\r") {
          const out = answer(shell.line);
          shell.line = "";
          if (out === null) {
            shells.delete(id);
            print(id, "\r\n");
            setTimeout(() => exits.forEach((l) => l({ id, code: 0 })), 0);
            return;
          }
          print(id, `\r\n${out}${out && !out.endsWith("\x1b[H") ? "\r\n" : ""}${shell.prompt}`);
        } else if (ch === "\x7f" || ch === "\b") {
          if (shell.line) {
            shell.line = shell.line.slice(0, -1);
            print(id, "\b \b");
          }
        } else if (ch === "\x03") {
          shell.line = "";
          print(id, `^C\r\n${shell.prompt}`);
        } else if (ch >= " ") {
          shell.line += ch;
          print(id, ch);
        }
      }
    },
    close(id: number) {
      shells.delete(id);
    },
    onOutput(l: OutputListener) {
      outputs.add(l);
      return () => void outputs.delete(l);
    },
    onExit(l: ExitListener) {
      exits.add(l);
      return () => void exits.delete(l);
    },
  };
}
