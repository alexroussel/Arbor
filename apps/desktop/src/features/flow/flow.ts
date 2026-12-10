import type { FlowConfig, FlowKind } from "../../ipc";

export const flowKey = (path: string) => ["flow", path] as const;

export const FLOW_KINDS: FlowKind[] = ["feature", "release", "hotfix"];

/** The Git Flow kind and name of a local branch, or null when it is not a flow branch. */
export function flowBranch(
  cfg: FlowConfig | null | undefined,
  branch: string,
): { kind: FlowKind; name: string } | null {
  if (!cfg) return null;
  for (const kind of FLOW_KINDS) {
    const prefix = cfg[kind];
    if (prefix && branch.startsWith(prefix) && branch.length > prefix.length)
      return { kind, name: branch.slice(prefix.length) };
  }
  return null;
}
