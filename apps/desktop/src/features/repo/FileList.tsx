import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, Folder } from "lucide-react";
import type { FileStatus } from "../../ipc";
import { buildFileTree, itemsOf, type FileTreeNode } from "../../lib/fileTree";
import { FolderMenu } from "./FileMenu";
import { startFileDrag } from "../terminal/fileDrag";

const STATUS_STYLE: Record<FileStatus, { letter: string; color: string }> = {
  added: { letter: "A", color: "var(--file-added)" },
  untracked: { letter: "A", color: "var(--file-untracked)" },
  modified: { letter: "M", color: "var(--file-modified)" },
  deleted: { letter: "D", color: "var(--file-deleted)" },
  renamed: { letter: "R", color: "var(--file-renamed)" },
  copied: { letter: "C", color: "var(--file-renamed)" },
  typeChanged: { letter: "T", color: "var(--file-modified)" },
  conflicted: { letter: "!", color: "var(--file-conflict)" },
};

export function StatusBadge({ status }: { status: FileStatus }) {
  const { t } = useTranslation();
  const s = STATUS_STYLE[status];
  return (
    <span
      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] text-[0.77rem] font-bold"
      style={{ color: s.color, background: `color-mix(in srgb, ${s.color} 18%, transparent)` }}
      title={t(`fileStatus.${status}`)}
    >
      {s.letter}
    </span>
  );
}

export interface FileRowProps {
  path: string;
  oldPath?: string | null;
  status: FileStatus;
  selected?: boolean;
  onClick?: () => void;
  actions?: ReactNode;
  trailing?: ReactNode;
  /** Nesting level in the tree view; the folder is then not repeated after the name. */
  depth?: number;
}

/** One file in a list: status badge, file name, dimmed directory, hover actions. */
export function FileRow({
  path,
  oldPath,
  status,
  selected,
  onClick,
  actions,
  trailing,
  depth,
}: FileRowProps) {
  const { t } = useTranslation();
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash) : "";
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  return (
    <div
      role="row"
      aria-selected={selected}
      tabIndex={-1}
      className={`group flex h-6 cursor-default items-center gap-2 rounded-[4px] pr-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)] ${
        selected ? "bg-bg-4" : "hover:bg-bg-3"
      }`}
      style={{ paddingLeft: 8 + (depth ?? 0) * 14 + (depth !== undefined ? 15 : 0) }}
      onClick={onClick}
      onPointerDown={(e) => startFileDrag(e, path, t("terminal.dropHint"))}
      title={oldPath ? `${oldPath} → ${path}` : path}
    >
      <StatusBadge status={status} />
      <span role="gridcell" className="min-w-0 flex-1 truncate">
        <span className={status === "deleted" ? "text-fg-1 line-through" : "text-fg-0"}>
          {name}
        </span>
        {dir && depth === undefined && <span className="ml-1.5 text-fg-3">{dir}</span>}
      </span>
      {trailing}
      {actions && (
        <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex">{actions}</span>
      )}
    </div>
  );
}

/**
 * Files grouped in collapsible folders. `renderFile` draws a file at a nesting depth (pass it
 * to `FileRow`); `folderActions` gets every item under a folder (hover buttons).
 */
export function FileTree<T extends { path: string }>({
  items,
  renderFile,
  folderActions,
  repo,
}: {
  items: readonly T[];
  renderFile: (item: T, depth: number) => ReactNode;
  folderActions?: (items: T[]) => ReactNode;
  /** The repository, for the folders' context menu (folder history). */
  repo?: string;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const render = (nodes: FileTreeNode<T>[], depth: number): ReactNode =>
    nodes.map((n) => {
      if (n.kind === "file") return renderFile(n.item, depth);
      const open = !collapsed.has(n.path);
      return (
        <div key={`dir:${n.path}`} role="rowgroup">
          {repo ? (
            <FolderMenu repo={repo} path={n.path}>
              <div
                role="row"
                aria-expanded={open}
                tabIndex={-1}
                className="group flex h-6 cursor-default items-center gap-1 rounded-[4px] pr-1 text-fg-1 hover:bg-bg-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]"
                style={{ paddingLeft: 4 + depth * 14 }}
                onClick={() => toggle(n.path)}
                title={n.path}
              >
                {open ? (
                  <ChevronDown size={13} className="shrink-0 text-fg-2" />
                ) : (
                  <ChevronRight size={13} className="shrink-0 text-fg-2" />
                )}
                <Folder size={13} className="shrink-0 text-fg-2" />
                <span role="gridcell" className="ml-1 min-w-0 flex-1 truncate">
                  {n.name}
                </span>
                <span className="shrink-0 text-[0.846rem] tabular-nums text-fg-3 group-hover:hidden">
                  {n.count}
                </span>
                {folderActions && (
                  <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                    {folderActions(itemsOf(n))}
                  </span>
                )}
              </div>
            </FolderMenu>
          ) : (
            <div
              role="row"
              aria-expanded={open}
              tabIndex={-1}
              className="group flex h-6 cursor-default items-center gap-1 rounded-[4px] pr-1 text-fg-1 hover:bg-bg-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]"
              style={{ paddingLeft: 4 + depth * 14 }}
              onClick={() => toggle(n.path)}
              title={n.path}
            >
              {open ? (
                <ChevronDown size={13} className="shrink-0 text-fg-2" />
              ) : (
                <ChevronRight size={13} className="shrink-0 text-fg-2" />
              )}
              <Folder size={13} className="shrink-0 text-fg-2" />
              <span role="gridcell" className="ml-1 min-w-0 flex-1 truncate">
                {n.name}
              </span>
              <span className="shrink-0 text-[0.846rem] tabular-nums text-fg-3 group-hover:hidden">
                {n.count}
              </span>
              {folderActions && (
                <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                  {folderActions(itemsOf(n))}
                </span>
              )}
            </div>
          )}
          {open && render(n.children, depth + 1)}
        </div>
      );
    });
  return <>{render(buildFileTree(items), 0)}</>;
}
