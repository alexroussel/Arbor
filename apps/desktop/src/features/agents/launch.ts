/**
 * Command lines typed into an agent session's terminal: the setup commands, then the agent
 * CLI started by its absolute path, every argument quoted for the shell it runs in.
 */
import type { AgentLaunch, Issue } from "../../ipc";
import { issueRef } from "../issues/useIssues";
import { quotePath, type ShellFamily } from "../terminal/line";

/** `agent/<short-title>`: lowercased ASCII words, at most five words and 40 characters. */
export function branchForTitle(title: string, prefix = "agent/") {
  const words = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 5);
  let slug = "";
  for (const w of words) {
    const next = slug ? `${slug}-${w}` : w;
    if (next.length > 40) break;
    slug = next;
  }
  return slug ? `${prefix}${slug}` : "";
}

/** The first request sent to the agent for an issue. */
export function issuePrompt(issue: Issue) {
  return `Work on issue ${issueRef(issue.key)}: ${issue.title} (${issue.url})`;
}

export interface AgentArgs {
  /** Session title, shown by agents that name their sessions. */
  name: string;
  /** First request, if any. */
  prompt: string | null;
  /** Continue the last conversation in this folder instead of starting one. */
  resume: boolean;
}

/** Characters cmd.exe interprets in the arguments of a `.cmd` or `.bat` program. */
const BATCH_UNSAFE = /["%^!&|<>()`'\u2018-\u201f\\]/g;

const isBatch = (program: string) => /\.(cmd|bat)$/i.test(program);

/** An argument: free text (quoted) or one of Arbor's own option names (typed as is). */
type Arg = string | { flag: string };
const flag = (name: string): Arg => ({ flag: name });

/**
 * Arguments for `agent`, before quoting, in groups: an option with its value is one group,
 * kept or dropped as a whole.
 */
export function agentArgs(agent: string, launch: AgentLaunch, a: AgentArgs): Arg[][] {
  // Free text never starts with "-": an issue titled "--some-flag" must not become an option.
  // A batch shim (`opencode.cmd`) hands its arguments to cmd.exe, which parses them again
  // and expands `%VAR%` even inside quotes: its free text loses every character cmd.exe or
  // the shim's own quoting reads.
  const batch = isBatch(launch.program);
  const text = (v: string | null) =>
    (batch ? v?.replace(BATCH_UNSAFE, " ") : v)
      ?.replace(/\s+/g, " ")
      .replace(/^[\s-]+/, "")
      .trim() || null;
  const prompt = text(a.prompt);
  const name = text(a.name);
  const groups: Arg[][] = [];
  if (agent === "claude") {
    if (launch.settings) groups.push([flag("--settings"), launch.settings]);
    if (a.resume) groups.push([flag("--continue")]);
    else {
      if (name) groups.push([flag("-n"), name]);
      if (prompt) groups.push([prompt]);
    }
  } else if (agent === "codex") {
    if (a.resume) groups.push([flag("resume"), flag("--last")]);
    else if (prompt) groups.push([prompt]);
  } else if (agent === "gemini") {
    if (prompt && !a.resume) groups.push([flag("-i"), prompt]);
  }
  return groups;
}

/**
 * The line that starts the agent, or `null` when its program path cannot be typed safely
 * in this shell. An argument that cannot be quoted (cmd.exe and `%`, for one) is dropped
 * with its option; without the settings file the agent still runs, with no status hooks.
 */
export function agentCommand(
  agent: string,
  launch: AgentLaunch,
  family: ShellFamily,
  a: AgentArgs,
): string | null {
  const program = quotePath(launch.program, family);
  if (!program) return null;
  const out = [family === "powershell" ? `& ${program}` : program];
  const batch = isBatch(launch.program);
  for (const group of agentArgs(agent, launch, a)) {
    // A path cannot be cleaned like free text: with a batch shim, an unsafe one is dropped.
    const quoted = group.map((x) =>
      typeof x !== "string"
        ? x.flag
        : batch && new RegExp(BATCH_UNSAFE.source).test(x)
          ? null
          : quotePath(x, family),
    );
    if (quoted.every((q) => q !== null)) out.push(...(quoted as string[]));
  }
  return out.join(" ");
}

/** Setup commands as typed lines: blank lines and control characters are left out. */
export function setupLines(text: string): string[] {
  return (
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      // eslint-disable-next-line no-control-regex
      .filter((l) => l !== "" && !/[\u0000-\u001f\u007f]/.test(l))
  );
}
