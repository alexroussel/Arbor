import { perOs } from "../../lib/keys";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { FlowConfig, GraphRef, LfsStatus, WorkingStatus } from "../../ipc";
import { flowBranch } from "../flow/flow";
import { registerCommand, registerPaletteSource } from "../../lib/commands";
import { useUi } from "../../app/store";
import { useRecovery } from "../recovery/RecoveryDialog";
import type { DiffFile } from "../diff/DiffView";
import type { RepoOps } from "./useRepoOps";

interface Inputs {
  ops: RepoOps;
  path: string;
  refs: GraphRef[];
  status: WorkingStatus | undefined;
  headRow: number | null;
  jumpToRow: (row: number) => void;
  openDiff: (file: DiffFile) => void;
  refresh: () => void;
  flow: FlowConfig | null;
  lfs: LfsStatus | null;
}

/** Commands, shortcuts and palette entries of the open repository. */
export function useRepoCommands(inputs: Inputs) {
  const { t } = useTranslation();
  const latest = useRef({ ...inputs, t });
  useLayoutEffect(() => {
    latest.current = { ...inputs, t };
  });

  useEffect(() => {
    const cur = () => latest.current;
    const ui = () => useUi.getState();
    const st = () => cur().status;
    const offs = [
      registerCommand({
        id: "repo.toggleLeftPanel",
        titleKey: "commands.toggleLeftPanel",
        keys: ["$mod+KeyJ"],
        run: () => ui().toggleLeftPanel(),
      }),
      registerCommand({
        id: "repo.toggleRightPanel",
        titleKey: "commands.toggleRightPanel",
        keys: ["$mod+KeyK"],
        run: () => ui().toggleRightPanel(),
      }),
      registerCommand({
        id: "repo.toggleTerminal",
        titleKey: "terminal.toggle",
        keys: ["Alt+KeyT"],
        allowInInput: true,
        run: () => ui().toggleTerminal(),
      }),
      registerCommand({
        id: "repo.stageAll",
        titleKey: "staging.stageAll",
        keys: ["$mod+Shift+KeyS"],
        enabled: () => (st()?.unstaged.length ?? 0) > 0,
        run: () => void cur().ops.stageAll(),
      }),
      registerCommand({
        id: "repo.fetch",
        titleKey: "pull.modes.fetchAll",
        run: () => void cur().ops.fetchAll(),
      }),
      registerCommand({
        id: "repo.pull",
        titleKey: "toolbar.pull",
        run: () => void cur().ops.pull(),
      }),
      registerCommand({
        id: "repo.push",
        titleKey: "toolbar.push",
        enabled: () => Boolean(st()?.head),
        run: () =>
          void cur().ops.push({
            hasUpstream: Boolean(st()?.upstream),
            branch: st()?.branch ?? null,
          }),
      }),
      registerCommand({
        id: "repo.newBranch",
        titleKey: "refs.newBranchTitle",
        keys: ["$mod+Shift+KeyB"],
        enabled: () => Boolean(st()?.head),
        run: () => void cur().ops.createBranch(null),
      }),
      registerCommand({
        id: "repo.applyPatch",
        titleKey: "patch.apply",
        enabled: () => Boolean(st()),
        run: () => void cur().ops.applyPatch(),
      }),
      registerCommand({
        id: "repo.addSubmodule",
        titleKey: "submodules.addTitle",
        enabled: () => Boolean(st()?.head),
        run: () => void cur().ops.addSubmodule(),
      }),
      registerCommand({
        id: "repo.lfsInstall",
        titleKey: "lfs.installCommand",
        enabled: () => Boolean(cur().lfs?.version && !cur().lfs?.ready),
        run: () => void cur().ops.lfsInstall(),
      }),
      registerCommand({
        id: "repo.lfsTrack",
        titleKey: "lfs.trackTitle",
        enabled: () => Boolean(cur().lfs?.version),
        run: () => void cur().ops.lfsTrack(),
      }),
      registerCommand({
        id: "repo.lfsPull",
        titleKey: "lfs.pullCommand",
        enabled: () => Boolean(cur().lfs?.ready),
        run: () => void cur().ops.lfsPull(),
      }),
      registerCommand({
        id: "repo.flowInit",
        titleKey: "flow.initTitle",
        enabled: () => Boolean(st()?.head) && !cur().flow,
        run: () =>
          void cur().ops.flowInit(
            cur()
              .refs.filter((r) => r.kind === "local")
              .map((r) => r.short),
          ),
      }),
      registerCommand({
        id: "repo.flowStart",
        titleKey: "flow.startTitle",
        enabled: () => Boolean(cur().flow),
        run: () => void cur().ops.flowStart(),
      }),
      registerCommand({
        id: "repo.flowFinish",
        titleKey: "flow.finishCurrent",
        enabled: () => Boolean(flowBranch(cur().flow, st()?.branch ?? "")),
        run: () => {
          const f = flowBranch(cur().flow, st()?.branch ?? "");
          if (f) void cur().ops.flowFinish(f.kind, f.name);
        },
      }),
      registerCommand({
        id: "repo.stash",
        titleKey: "stash.title",
        enabled: () => Boolean(st() && (st()?.staged.length || st()?.unstaged.length)),
        run: () => void cur().ops.stash(),
      }),
      registerCommand({
        id: "repo.pop",
        titleKey: "stash.pop",
        enabled: () => cur().refs.some((r) => r.kind === "stash"),
        run: () => void cur().ops.applyStash(0, true),
      }),
      registerCommand({
        id: "repo.recovery",
        titleKey: "recovery.open",
        run: () => useRecovery.getState().show(cur().path),
      }),
      registerCommand({
        id: "repo.goToHead",
        titleKey: "commands.goToHead",
        keys: ["$mod+Shift+KeyH"],
        enabled: () => cur().headRow !== null,
        run: () => {
          const row = cur().headRow;
          if (row !== null) cur().jumpToRow(row);
        },
      }),
      registerCommand({
        id: "repo.refresh",
        titleKey: "toolbar.refresh",
        keys: perOs(["$mod+KeyR"], ["F5"]),
        run: () => cur().refresh(),
      }),
      registerPaletteSource("branches", () =>
        cur()
          .refs.filter((r) => r.kind === "local" || r.kind === "remote")
          .map((r) => ({
            id: `branch:${r.name}`,
            title: r.short,
            subtitle: r.isHead
              ? cur().t("palette.current")
              : r.kind === "remote"
                ? cur().t("palette.remoteBranch")
                : undefined,
            group: "branches",
            run: () => {
              if (r.isHead) cur().jumpToRow(r.row);
              else void cur().ops.checkout(r.short, r.kind === "remote" ? "remote" : "local");
            },
          })),
      ),
      registerPaletteSource("files", () => {
        const s = st();
        if (!s) return [];
        const staged = s.staged.map((f) => ({ f, kind: "staged" as const }));
        const unstaged = s.unstaged.map((f) => ({ f, kind: "unstaged" as const }));
        return [...unstaged, ...staged].map(({ f, kind }) => ({
          id: `file:${kind}:${f.path}`,
          title: f.path.split("/").pop() ?? f.path,
          subtitle: `${f.path} · ${cur().t(`staging.${kind}`)}`,
          group: "files",
          run: () =>
            cur().openDiff({
              path: f.path,
              oldPath: f.oldPath,
              status: f.status,
              target: { kind },
            }),
        }));
      }),
    ];
    return () => offs.forEach((off) => off());
  }, []);
}
