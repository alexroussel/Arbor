import { copyText } from "../../lib/clipboard";
import type { ReactNode } from "react";
import * as Menu from "@radix-ui/react-context-menu";
import { useTranslation } from "react-i18next";
import {
  Code,
  Copy,
  CopyPlus,
  EyeOff,
  FileClock,
  FolderClock,
  FolderOpen,
  GitCompare,
  HardDrive,
  ScanText,
} from "lucide-react";
import type { DiffTarget } from "../../ipc";
import { openDiffInTool, openInTool, useDefaultTool } from "../tools/useExternalTools";
import { revealInFileManager } from "../../lib/openUrl";
import { toast } from "../../components/Toaster";
import { openBlame, openHistory } from "../history/store";
import { useAddIgnore, useIgnoreDialog } from "../ignore/IgnoreDialog";
import { ignoreSuggestions } from "../ignore/suggest";
import { lfsPatternFor } from "../lfs/lfs";

const itemClass =
  "flex h-7 cursor-default items-center gap-2 rounded-[4px] px-2 text-fg-0 outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-fg data-[disabled]:opacity-40";

/**
 * Context menu of a changed file: open in the editor or the diff tool, show in the file
 * manager, copy.
 */
export function FileMenu({
  repo,
  path,
  exists = true,
  diff,
  cherryPick,
  untracked = false,
  lfsTrack,
  lfsTracked = [],
  children,
}: {
  repo: string;
  path: string;
  /** False for a deleted file: nothing to open or show. */
  exists?: boolean;
  /** The change this row shows, for "Open diff in <tool>". */
  diff?: { oldPath: string | null; target: DiffTarget };
  /** Applies this file's change from a commit to the working tree. */
  cherryPick?: () => void;
  /** An untracked file: offers to ignore it. */
  untracked?: boolean;
  /** Stores files matching a pattern in Git LFS (when LFS is set up). */
  lfsTrack?: (pattern: string) => void;
  /** Patterns already stored in LFS. */
  lfsTracked?: string[];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const addIgnore = useAddIgnore();
  const openIgnore = useIgnoreDialog((s) => s.open);
  const editor = useDefaultTool("editor");
  const diffTool = useDefaultTool("diff");
  const sep = repo.includes("\\") ? "\\" : "/";
  const absolute = `${repo}${sep}${path.split("/").join(sep)}`;
  const copy = (text: string) =>
    void copyText(text).then((ok) =>
      ok ? toast.success(t("commit.copied")) : toast.error(t("commit.copyFailed")),
    );
  return (
    <Menu.Root>
      {/* A plain wrapper: the row component does not forward trigger props. */}
      <Menu.Trigger asChild>
        <div>{children}</div>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="z-50 min-w-56 rounded-ui bg-bg-2 p-1 text-[0.923rem] shadow-ui ring-1 ring-[var(--border-strong)]">
          <Menu.Item
            className={itemClass}
            disabled={!exists || !editor}
            onSelect={() => editor && void openInTool(repo, editor, path)}
          >
            <Code size={13} />
            {editor ? t("tools.openIn", { name: editor.name }) : t("tools.noEditor")}
          </Menu.Item>
          {diff && (
            <Menu.Item
              className={itemClass}
              disabled={!diffTool}
              onSelect={() => diffTool && void openDiffInTool(repo, diffTool, { path, ...diff })}
            >
              <GitCompare size={13} />
              {diffTool ? t("tools.openDiffIn", { name: diffTool.name }) : t("tools.noDiffTool")}
            </Menu.Item>
          )}
          <Menu.Separator className="my-1 h-px bg-[var(--border)]" />
          <Menu.Item
            className={itemClass}
            disabled={untracked}
            onSelect={() => openHistory(repo, path)}
          >
            <FileClock size={13} /> {t("history.open")}
          </Menu.Item>
          <Menu.Item
            className={itemClass}
            disabled={!exists || untracked}
            onSelect={() => openBlame(repo, path)}
          >
            <ScanText size={13} /> {t("history.openBlame")}
          </Menu.Item>
          <Menu.Separator className="my-1 h-px bg-[var(--border)]" />
          <Menu.Item
            className={itemClass}
            disabled={!exists}
            onSelect={() => void revealInFileManager(absolute)}
          >
            <FolderOpen size={13} /> {t("tabs.reveal")}
          </Menu.Item>
          {cherryPick && (
            <Menu.Item className={itemClass} onSelect={cherryPick}>
              <CopyPlus size={13} /> {t("cherryPick.file")}
            </Menu.Item>
          )}
          {untracked && (
            <Menu.Sub>
              <Menu.SubTrigger className={itemClass}>
                <EyeOff size={13} /> {t("ignore.menu")}
              </Menu.SubTrigger>
              <Menu.Portal>
                <Menu.SubContent className="z-50 min-w-56 rounded-ui bg-bg-2 p-1 text-[0.923rem] shadow-ui ring-1 ring-[var(--border-strong)]">
                  {ignoreSuggestions(path).map((s) => (
                    <Menu.Item
                      key={s.kind}
                      className={itemClass}
                      onSelect={() => void addIgnore(repo, s.pattern)}
                    >
                      <span className="flex-1">{t(`ignore.kinds.${s.kind}`)}</span>
                      <span className="max-w-48 truncate font-mono text-[0.846rem] opacity-70">
                        {s.pattern}
                      </span>
                    </Menu.Item>
                  ))}
                  <Menu.Separator className="my-1 h-px bg-[var(--border)]" />
                  <Menu.Item
                    className={itemClass}
                    onSelect={() => openIgnore(repo, ignoreSuggestions(path)[0]?.pattern ?? path)}
                  >
                    {t("ignore.custom")}
                  </Menu.Item>
                </Menu.SubContent>
              </Menu.Portal>
            </Menu.Sub>
          )}
          {lfsTrack && (
            <Menu.Item
              className={itemClass}
              disabled={lfsTracked.includes(lfsPatternFor(path))}
              onSelect={() => lfsTrack(lfsPatternFor(path))}
            >
              <HardDrive size={13} />
              <span className="flex-1">{t("lfs.trackFile")}</span>
              <span className="font-mono text-[0.846rem] opacity-70">{lfsPatternFor(path)}</span>
            </Menu.Item>
          )}
          <Menu.Separator className="my-1 h-px bg-[var(--border)]" />
          <Menu.Item className={itemClass} onSelect={() => copy(path)}>
            <Copy size={13} /> {t("tools.copyPath")}
          </Menu.Item>
          <Menu.Item className={itemClass} onSelect={() => copy(absolute)}>
            <Copy size={13} /> {t("tools.copyFullPath")}
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** Context menu of a folder in a file tree. */
export function FolderMenu({
  repo,
  path,
  children,
}: {
  repo: string;
  path: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <div>{children}</div>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="z-50 min-w-56 rounded-ui bg-bg-2 p-1 text-[0.923rem] shadow-ui ring-1 ring-[var(--border-strong)]">
          <Menu.Item className={itemClass} onSelect={() => openHistory(repo, path, true)}>
            <FolderClock size={13} /> {t("history.openFolder")}
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
