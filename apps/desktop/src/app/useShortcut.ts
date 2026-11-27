import { useEffect, useReducer } from "react";
import { getCommands, onRegistryChange } from "../lib/commands";
import { formatKeys } from "../lib/keys";

/**
 * Display label of a command's current shortcut (after any rebinding), or "" when it has
 * none or is not registered. Re-renders when shortcuts change.
 */
export function useShortcut(id: string): string {
  const [, refresh] = useReducer((x: number) => x + 1, 0);
  useEffect(() => onRegistryChange(refresh), []);
  const key = getCommands()
    .find((c) => c.id === id)
    ?.keys?.find((k) => !k.includes("Numpad"));
  return key ? formatKeys(key) : "";
}
