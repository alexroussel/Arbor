import { useEffect, useLayoutEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import i18n from "../../i18n";
import { getBackend, IpcFailure, unwrap, type ExternalTool, type ToolKind } from "../../ipc";
import { useUi } from "../../app/store";
import { toast } from "../../components/Toaster";
import { registerPaletteSource } from "../../lib/commands";

export const externalToolsKey = ["external-tools"] as const;

/** Editors and terminals installed on this machine (detected once per session). */
export function useExternalTools() {
  return useQuery({
    queryKey: externalToolsKey,
    queryFn: async () => unwrap(await (await getBackend()).commands.externalTools()),
    staleTime: Infinity,
  });
}

/** The tool of `kind` chosen in Preferences, or the first one detected. */
export function pickTool(
  tools: ExternalTool[] | undefined,
  kind: ToolKind,
  chosen: string | null,
): ExternalTool | null {
  const ofKind = (tools ?? []).filter((t) => t.kind === kind);
  return ofKind.find((t) => t.id === chosen) ?? ofKind[0] ?? null;
}

export function useDefaultTool(kind: ToolKind): ExternalTool | null {
  const tools = useExternalTools();
  const chosen = useUi((s) => (kind === "editor" ? s.externalEditor : s.externalTerminal));
  return pickTool(tools.data, kind, chosen);
}

/** Opens `repo` (or `file` inside it) in `tool`; failures become a toast. */
export async function openInTool(repo: string, tool: ExternalTool, file?: string) {
  try {
    unwrap(await (await getBackend()).commands.openInTool(repo, tool.id, file ?? null));
  } catch (e) {
    const detail = e instanceof IpcFailure ? e.message : String(e);
    toast.error(i18n.t("tools.failed", { name: tool.name, detail }));
  }
}

/** Palette entries "Open in <tool>" for the repository shown in this view. */
export function useOpenInPalette(repo: string) {
  const tools = useExternalTools();
  const latest = useRef({ repo, tools: tools.data });
  useLayoutEffect(() => {
    latest.current = { repo, tools: tools.data };
  });
  useEffect(
    () =>
      registerPaletteSource("openIn", () =>
        (latest.current.tools ?? []).map((tool) => ({
          id: `open-in:${tool.id}`,
          title: i18n.t(tool.kind === "editor" ? "tools.openIn" : "tools.openTerminalIn", {
            name: tool.name,
          }),
          subtitle: latest.current.repo,
          group: "openIn",
          run: () => void openInTool(latest.current.repo, tool),
        })),
      ),
    [],
  );
}
