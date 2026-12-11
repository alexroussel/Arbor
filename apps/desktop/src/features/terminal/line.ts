/**
 * Framework-free helpers of the integrated terminal: following the line being typed,
 * recognising git commands and completing simple git command lines.
 */

/**
 * Follows what the user types to know the command line run on Enter. Cursor moves,
 * history recall and other escape sequences make the line unknown until the next Enter.
 */
export class LineTracker {
  line = "";
  known = true;

  /** Feeds typed data; returns each line submitted with Enter (`null` when unknown). */
  feed(data: string): (string | null)[] {
    const submitted: (string | null)[] = [];
    for (let i = 0; i < data.length; i++) {
      const ch = data.charAt(i);
      if (ch === "\r") {
        submitted.push(this.known ? this.line : null);
        this.line = "";
        this.known = true;
      } else if (ch === "\x7f" || ch === "\b") {
        this.line = this.line.slice(0, -1);
      } else if (ch === "\x03" || ch === "\x15") {
        // Ctrl+C and Ctrl+U drop the line.
        this.line = "";
        this.known = true;
      } else if (ch === "\x1b") {
        this.known = false;
        // Skip the rest of a CSI sequence such as an arrow key.
        if (data[i + 1] === "[") {
          i += 2;
          while (i < data.length && !/[@-~]/.test(data.charAt(i))) i++;
        }
      } else if (ch === "\t" || ch < " ") {
        this.known = false;
      } else {
        this.line += ch;
      }
    }
    return submitted;
  }
}

/** Whether a command line runs git (the graph is refreshed after it). */
export function runsGit(line: string): boolean {
  const first = line.trim().split(/\s+/)[0] ?? "";
  const name = first.split(/[\\/]/).pop() ?? "";
  return /^git(\.exe)?$/i.test(name);
}

export type ShellFamily = "powershell" | "cmd" | "posix" | "fish" | "other";

/** Quoting rules of a shell program ("" is the system default). */
export function shellFamily(shell: string, windows: boolean): ShellFamily {
  const name = (shell.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (!name) return windows ? "powershell" : "posix";
  if (name.startsWith("pwsh") || name.startsWith("powershell")) return "powershell";
  if (name.startsWith("cmd")) return "cmd";
  const base = name.replace(/\.exe$/, "");
  // wsl.exe starts the distribution's shell, bash by default.
  if (["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "wsl"].includes(base)) return "posix";
  if (base === "fish") return "fish";
  return "other";
}

/**
 * A path quoted as one literal argument for `family`, or `null` when it cannot be
 * inserted safely (control characters such as a newline would run a command).
 */
export function quotePath(path: string, family: ShellFamily): string | null {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(path)) return null;
  if (family === "powershell") return `'${path.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
  if (family === "posix") return `'${path.replace(/'/g, "'\\''")}'`;
  // In fish, backslash escapes ' and \ even inside single quotes.
  if (family === "fish") return `'${path.replace(/[\\']/g, "\\$&")}'`;
  // Unknown quoting rules: only plain paths, inserted as they are.
  if (family === "other") return /^[\w./-]+$/.test(path) ? path : null;
  // cmd.exe has no escape inside double quotes, and expands %VAR% even there.
  if (/["%^!]/.test(path)) return null;
  return `"${path}"`;
}

export const GIT_SUBCOMMANDS = [
  "add",
  "bisect",
  "blame",
  "branch",
  "checkout",
  "cherry-pick",
  "clean",
  "clone",
  "commit",
  "config",
  "diff",
  "fetch",
  "grep",
  "init",
  "log",
  "merge",
  "mv",
  "pull",
  "push",
  "rebase",
  "reflog",
  "remote",
  "reset",
  "restore",
  "revert",
  "rm",
  "show",
  "stash",
  "status",
  "submodule",
  "switch",
  "tag",
  "worktree",
];

/** Subcommands whose next argument is usually a branch. */
const TAKES_BRANCH = new Set([
  "checkout",
  "switch",
  "merge",
  "rebase",
  "branch",
  "cherry-pick",
  "log",
  "diff",
  "reset",
  "show",
  "push",
  "pull",
]);

function commonPrefix(words: string[]): string {
  if (!words.length) return "";
  let prefix = words[0] ?? "";
  for (const w of words) while (!w.startsWith(prefix)) prefix = prefix.slice(0, -1);
  return prefix;
}

/**
 * Text to append so that the last word of a `git …` line is completed, from git
 * subcommands or `branches`; `null` when nothing (or nothing longer) matches.
 */
export function completeGit(line: string, branches: readonly string[]): string | null {
  const m = /^\s*git\s+(.*)$/i.exec(line);
  if (!m) return null;
  const words = (m[1] ?? "").split(/\s+/);
  const word = words[words.length - 1] ?? "";
  let candidates: string[];
  if (words.length === 1) candidates = GIT_SUBCOMMANDS;
  else if (TAKES_BRANCH.has(words[0] ?? "") && !word.startsWith("-"))
    // Git allows "$", "`" or ";" in branch names: only plain names are inserted.
    candidates = branches.filter((b) => /^[\w./@+-]+$/.test(b));
  else return null;
  const matches = candidates.filter((c) => c.startsWith(word));
  if (!matches.length) return null;
  const prefix = commonPrefix(matches);
  const rest = prefix.slice(word.length);
  if (matches.length === 1) return rest + " ";
  return rest || null;
}
