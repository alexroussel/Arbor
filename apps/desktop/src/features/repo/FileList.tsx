import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { FileStatus } from "../../ipc";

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
}: FileRowProps) {
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash) : "";
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  return (
    <div
      role="row"
      aria-selected={selected}
      tabIndex={-1}
      className={`group flex h-6 cursor-default items-center gap-2 rounded-[4px] pl-2 pr-1 ${
        selected ? "bg-bg-4" : "hover:bg-bg-3"
      }`}
      onClick={onClick}
      title={oldPath ? `${oldPath} → ${path}` : path}
    >
      <StatusBadge status={status} />
      <span className="min-w-0 flex-1 truncate">
        <span className={status === "deleted" ? "text-fg-1 line-through" : "text-fg-0"}>
          {name}
        </span>
        {dir && <span className="ml-1.5 text-fg-3">{dir}</span>}
      </span>
      {trailing}
      {actions && (
        <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex">{actions}</span>
      )}
    </div>
  );
}
