/** Starts (or resumes) an agent session's CLI in a terminal tab of the repository. */
import { getBackend, unwrap, type AgentSession } from "../../ipc";
import { useUi } from "../../app/store";
import { createSession, setActive, typeInto } from "../terminal/sessions";
import { shellFamily } from "../terminal/line";
import { agentCommand, setupLines } from "./launch";
import { useAgentsUi } from "./store";

export interface StartOptions {
  /** Setup commands, one per line, typed before the agent. */
  setup?: string;
  prompt?: string | null;
  resume: boolean;
}

export class AgentLaunchError extends Error {}

/** Opens a terminal in the session's worktree, types the setup lines and the agent. */
export async function startAgent(repo: string, session: AgentSession, options: StartOptions) {
  const launch = unwrap(await (await getBackend()).commands.agentLaunch(session.id));
  const shell = useUi.getState().terminalShell;
  const windows = /win/i.test(navigator.userAgent);
  const line = agentCommand(session.agent, launch, shellFamily(shell, windows), {
    name: session.title,
    prompt: options.prompt ?? null,
    resume: options.resume,
  });
  if (!line) throw new AgentLaunchError(launch.program);
  const term = await createSession(repo, launch.cwd, shell || null, session.title);
  useAgentsUi.getState().setTerminal(session.id, term.key);
  useUi.getState().toggleTerminal(true);
  const lines = [...setupLines(options.setup ?? ""), line];
  typeInto(term.key, lines.map((l) => `${l}\r`).join(""));
  return term.key;
}

/** Shows an agent session's terminal tab. */
export function showAgentTerminal(repo: string, key: string) {
  setActive(repo, key);
  useUi.getState().toggleTerminal(true);
}
