import { useQuery } from "@tanstack/react-query";
import { getBackend } from "../../ipc";

/** Shells detected on this machine, offered for the integrated terminal. */
export function useTerminalShells() {
  return useQuery({
    queryKey: ["terminal-shells"],
    queryFn: async () => (await getBackend()).commands.terminalShells(),
    staleTime: Infinity,
  });
}
