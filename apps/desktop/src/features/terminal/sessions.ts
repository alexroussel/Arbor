/**
 * Integrated terminal sessions, kept outside React so a shell and its scrollback survive
 * switching tabs or closing the panel. Each session owns an xterm instance drawn into a
 * detached element that the panel mounts while the session is shown.
 */
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { getBackend, unwrap } from "../../ipc";
import { completeGit, LineTracker, runsGit } from "./line";
import { EarlyEvents } from "./early";

export interface TermSession {
  key: string;
  repo: string;
  /** Shown in the tab: "1", "2"… */
  index: number;
  /** Shown in the tab instead of the number (an agent session's title). */
  label: string | null;
  /** Folder the shell started in. */
  cwd: string;
  /** When the shell last printed something (ms), 0 before. */
  lastOutput: number;
  /** Shell program asked for ("" for the system default). */
  shell: string;
  /** Backend id, once the shell started. */
  id: number | null;
  term: Terminal;
  fit: FitAddon;
  host: HTMLDivElement;
  exited: boolean;
}

interface RepoHooks {
  /** Called once output settles after a git command ran. */
  onGitCommand?: () => void;
  /** Branch names for completion. */
  branches?: () => readonly string[];
}

type InternalSession = TermSession & { output: () => void };

const sessions: InternalSession[] = [];
const active = new Map<string, string>();
const hooks = new Map<string, RepoHooks>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version++;
  listeners.forEach((l) => l());
};

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const getVersion = () => version;
export const sessionsOf = (repo: string) => sessions.filter((s) => s.repo === repo);
export function activeSession(repo: string): TermSession | undefined {
  const list = sessionsOf(repo);
  return list.find((s) => s.key === active.get(repo)) ?? list[list.length - 1];
}
export function setActive(repo: string, key: string) {
  active.set(repo, key);
  changed();
}
export function setRepoHooks(repo: string, h: RepoHooks) {
  hooks.set(repo, h);
}

function ended(s: InternalSession, code: number | null) {
  s.exited = true;
  s.term.write(`\r\n\x1b[2m[exit ${code ?? "?"}]\x1b[0m\r\n`);
  changed();
}

const early = new EarlyEvents();
let wired: Promise<void> | undefined;
/** Routes backend terminal events to their sessions (once). */
function wire() {
  wired ??= getBackend().then(async (b) => {
    await b.onTerminalOutput(({ id, data }) => {
      const s = sessions.find((x) => x.id === id);
      if (!s) return early.addOutput(id, data);
      s.lastOutput = Date.now();
      s.term.write(data);
      s.output();
    });
    await b.onTerminalExit(({ id, code }) => {
      const s = sessions.find((x) => x.id === id);
      if (s) ended(s, code);
      else early.addExit(id, code);
    });
  });
  return wired;
}

function cssVar(name: string, fallback: string) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/** xterm colours from the current theme tokens. */
export function terminalTheme() {
  return {
    background: cssVar("--bg-1", "#16181d"),
    foreground: cssVar("--fg-0", "#e6e8ee"),
    cursor: cssVar("--accent", "#4aa3ff"),
    cursorAccent: cssVar("--bg-1", "#16181d"),
    selectionBackground: cssVar("--accent-soft", "#4aa3ff55"),
  };
}

/** Starts a shell for `repo` in `cwd` and makes it the shown session. */
export async function createSession(
  repo: string,
  cwd: string,
  shell: string | null,
  label: string | null = null,
): Promise<TermSession> {
  await wire();
  // xterm loads with the first terminal, not at startup.
  const [{ Terminal }, { FitAddon }] = await Promise.all([
    import("@xterm/xterm"),
    import("@xterm/addon-fit"),
  ]);
  const host = document.createElement("div");
  host.className = "h-full w-full";
  const term = new Terminal({
    fontFamily: cssVar("--font-mono", "monospace"),
    fontSize: 12,
    cursorBlink: true,
    scrollback: 5000,
    allowProposedApi: false,
    theme: terminalTheme(),
    // Programs pick their own ANSI colours; xterm lightens any that would fall under AA
    // (4.5:1) on this background, as dark blue on a dark theme does.
    minimumContrastRatio: 4.5,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  const index = Math.max(0, ...sessionsOf(repo).map((s) => s.index)) + 1;
  const tracker = new LineTracker();
  let gitPending = false;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const session: InternalSession = {
    key: `${repo}#${index}#${Date.now()}`,
    repo,
    index,
    label,
    cwd,
    lastOutput: 0,
    shell: shell ?? "",
    id: null,
    term,
    fit,
    host,
    exited: false,
    output() {
      if (!gitPending) return;
      clearTimeout(settle);
      settle = setTimeout(() => {
        gitPending = false;
        hooks.get(repo)?.onGitCommand?.();
      }, 500);
    },
  };
  sessions.push(session);
  active.set(repo, session.key);
  changed();

  const { commands } = await getBackend();
  term.onData((data) => {
    if (session.id === null || session.exited) return;
    let send = data;
    if (data === "\t" && tracker.known) {
      const rest = completeGit(tracker.line, hooks.get(repo)?.branches?.() ?? []);
      if (rest) send = rest;
    }
    for (const line of tracker.feed(send)) if (line === null || runsGit(line)) gitPending = true;
    void commands.terminalWrite(session.id, send);
  });
  term.onResize(({ cols, rows }) => {
    if (session.id !== null && !session.exited)
      void commands.terminalResize(session.id, cols, rows);
  });
  try {
    const id = unwrap(
      await commands.terminalOpen(cwd, shell, Math.max(term.cols, 20), Math.max(term.rows, 5)),
    );
    session.id = id;
    // What the shell printed before its id was known; xterm answers its queries from here.
    const before = early.take(id);
    if (before.output) {
      term.write(before.output);
      session.output();
    }
    if (before.exited) ended(session, before.code);
  } catch (e) {
    session.exited = true;
    term.write(`\x1b[31m${e instanceof Error ? e.message : String(e)}\x1b[0m\r\n`);
  }
  changed();
  return session;
}

/** Kills a session's shell and forgets it. */
export function closeSession(key: string) {
  const i = sessions.findIndex((s) => s.key === key);
  const s = sessions[i];
  if (!s) return;
  sessions.splice(i, 1);
  const id = s.id;
  if (id !== null && !s.exited) void getBackend().then((b) => b.commands.terminalClose(id));
  s.term.dispose();
  changed();
}

export const sessionByKey = (key: string): TermSession | undefined =>
  sessions.find((s) => s.key === key);

/** Sends `text` to a session's shell as if typed (commands end with "\r"). */
export function typeInto(key: string, text: string): boolean {
  const s = sessions.find((x) => x.key === key);
  if (!s || s.id === null || s.exited) return false;
  const id = s.id;
  void getBackend().then((b) => b.commands.terminalWrite(id, text));
  return true;
}

/** Types `text` into the shown session of `repo` (a dropped file path). */
export function insertText(repo: string, text: string) {
  const s = activeSession(repo);
  if (!s || s.id === null || s.exited) return;
  s.term.paste(text);
  s.term.focus();
}

/** Re-applies theme colours to every session (after a theme switch). */
export function refreshThemes() {
  const theme = terminalTheme();
  for (const s of sessions) s.term.options.theme = theme;
}
