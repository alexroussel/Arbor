import { useQuery } from "@tanstack/react-query";
import { getBackend, unwrap } from "../../ipc";

export const agentSessionsKey = (path: string) => ["agent-sessions", path] as const;
export const agentClisKey = ["agent-clis"] as const;

/** The repository's agent sessions; polled while shown, for the hooks' state. */
export function useAgentSessions(path: string, live: boolean) {
  return useQuery({
    queryKey: agentSessionsKey(path),
    queryFn: async () => unwrap(await (await getBackend()).commands.agentSessions(path)),
    refetchInterval: live ? 3000 : false,
  });
}

/** Agent CLIs found on PATH. */
export function useAgentClis(enabled = true) {
  return useQuery({
    queryKey: agentClisKey,
    queryFn: async () => unwrap(await (await getBackend()).commands.agentClis()),
    enabled,
    staleTime: 60_000,
  });
}
