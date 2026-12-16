import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as RadixDialog from "@radix-ui/react-dialog";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderInput,
  FolderPlus,
  FolderSearch,
  FolderX,
  LayoutGrid,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Button, laneColor } from "@arbor/ui";
import { getBackend, unwrap, type RecentRepo } from "../../ipc";
import { useUi, type RepoColumn } from "../../app/store";
import { hashIndex } from "../../app/TabBar";
import { fuzzyFilter } from "../../lib/fuzzy";
import { relativeTime, useNow } from "../../lib/time";
import { promptDialog } from "../../components/Prompt";
import { toast } from "../../components/Toaster";
import { RECENT_KEY, fixFor, useErrorMessage, useOpenRepository } from "./useRepoActions";

const COLUMNS: RepoColumn[] = ["name", "path", "opened"];
const MIN_WIDTH = 80;
/** Sentinel group for repositories outside any project folder. */
const NO_FOLDER = "\0none";

const itemClass =
  "flex h-7 cursor-default items-center gap-2 rounded-[4px] px-2 text-fg-0 outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-fg data-[disabled]:opacity-40";
const contentClass =
  "z-50 min-w-48 rounded-ui bg-bg-2 p-1 text-[0.923rem] shadow-ui ring-1 ring-[var(--border-strong)]";

function MenuItem({
  icon,
  children,
  onSelect,
  danger,
}: {
  icon?: React.ReactNode;
  children: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
}) {
  return (
    <Menu.Item
      className={`${itemClass} ${danger ? "text-danger data-[highlighted]:bg-danger data-[highlighted]:text-white" : ""}`}
      onSelect={onSelect}
    >
      <span className="flex w-4 justify-center">{icon}</span>
      {children}
    </Menu.Item>
  );
}

function compare(a: RecentRepo, b: RecentRepo, column: RepoColumn) {
  if (column === "opened") return a.lastOpened - b.lastOpened;
  return (column === "name" ? a.name : a.path).localeCompare(column === "name" ? b.name : b.path);
}

/** Every listed repository, grouped by project folder, with folder scans. */
export function RepoManager() {
  const { t, i18n } = useTranslation();
  const open = useUi((s) => s.repoManagerOpen);
  const setOpen = useUi((s) => s.setRepoManagerOpen);
  const layout = useUi((s) => s.repoManager);
  const setLayout = useUi((s) => s.setRepoManager);
  const theme = useUi((s) => s.theme) === "light" ? "light" : "dark";
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const openRepo = useOpenRepository();
  const now = useNow();
  const [query, setQuery] = useState("");
  // Widths being dragged; saved to the store on release.
  const [dragWidths, setDragWidths] = useState<Record<RepoColumn, number> | null>(null);
  const widths = dragWidths ?? layout.widths;
  const dragRef = useRef<Record<RepoColumn, number> | null>(null);

  const repos = useQuery({
    queryKey: RECENT_KEY,
    queryFn: async () => unwrap(await (await getBackend()).commands.listRecentRepos()),
    enabled: open,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: RECENT_KEY });
  const run = useMutation({
    mutationFn: async (fn: () => Promise<unknown>) => fn(),
    onSettled: refresh,
    onError: (e) => toast.error(errorMessage(e), fixFor(e)),
  });
  const commands = async () => (await getBackend()).commands;

  const folders = useMemo(() => {
    const names = new Set(layout.folders);
    repos.data?.forEach((r) => r.folder && names.add(r.folder));
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [layout.folders, repos.data]);

  const groups = useMemo(() => {
    const { column, desc } = layout.sort;
    const list = query
      ? fuzzyFilter(repos.data ?? [], query, (r) => [r.name, r.path]).map((m) => m.item)
      : [...(repos.data ?? [])].sort((a, b) => compare(a, b, column) * (desc ? -1 : 1));
    const byFolder = new Map<string, RecentRepo[]>(
      [...folders, NO_FOLDER].map((f) => [f, []] as const),
    );
    for (const r of list) byFolder.get(r.folder ?? NO_FOLDER)?.push(r);
    return [...byFolder].filter(([f, items]) => items.length > 0 || (!query && f !== NO_FOLDER));
  }, [repos.data, folders, layout.sort, query]);

  const template = `${widths.name}px ${widths.path}px ${widths.opened}px minmax(40px,1fr)`;

  const startResize = (column: RepoColumn) => (e: React.PointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const start = { ...layout.widths };
    const onMove = (ev: PointerEvent) => {
      const next = {
        ...start,
        [column]: Math.round(Math.max(MIN_WIDTH, start[column] + ev.clientX - startX)),
      };
      dragRef.current = next;
      setDragWidths(next);
    };
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      if (dragRef.current) setLayout({ widths: dragRef.current });
      dragRef.current = null;
      setDragWidths(null);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
  };

  const sortBy = (column: RepoColumn) =>
    setLayout({
      sort: {
        column,
        // Dates read newest first; text reads A → Z.
        desc: layout.sort.column === column ? !layout.sort.desc : column === "opened",
      },
    });

  const askFolderName = async (title: string, initial = "") => {
    const r = await promptDialog({
      title,
      label: t("repos.folderName"),
      initial,
      confirm: t("repos.save"),
      validate: (v) =>
        v.trim() !== initial && folders.includes(v.trim()) ? t("repos.folderExists") : null,
    });
    return r?.value ?? null;
  };

  const newFolder = async (moving?: RecentRepo) => {
    const name = await askFolderName(t("repos.newFolder"));
    if (!name) return;
    setLayout({ folders: [...new Set([...layout.folders, name])] });
    if (moving) moveTo(moving, name);
  };

  const moveTo = (r: RecentRepo, folder: string | null) =>
    run.mutate(async () => unwrap(await (await commands()).setRecentRepoFolder(r.path, folder)));

  const renameFolder = async (from: string) => {
    const to = await askFolderName(t("repos.renameFolder", { name: from }), from);
    if (!to || to === from) return;
    setLayout({
      folders: layout.folders.map((f) => (f === from ? to : f)),
      collapsed: layout.collapsed.map((f) => (f === from ? to : f)),
    });
    useUi.getState().renameWorkspace(from, to);
    run.mutate(async () => unwrap(await (await commands()).renameProjectFolder(from, to)));
  };

  const deleteFolder = (name: string) => {
    setLayout({
      folders: layout.folders.filter((f) => f !== name),
      collapsed: layout.collapsed.filter((f) => f !== name),
    });
    useUi.getState().renameWorkspace(name, null);
    run.mutate(async () => unwrap(await (await commands()).renameProjectFolder(name, null)));
  };

  const scan = async (folder: string | null) => {
    const backend = await commands();
    const root = await backend.pickFolder(t("repos.scanTitle"));
    if (!root) return;
    run.mutate(async () => {
      const result = unwrap(await backend.scanForRepositories(root, folder));
      toast.success(
        result.found === 0
          ? t("repos.scanNone")
          : t("repos.scanDone", { count: result.found, added: result.added }),
      );
    });
  };

  const toggleGroup = (folder: string) =>
    setLayout({
      collapsed: layout.collapsed.includes(folder)
        ? layout.collapsed.filter((f) => f !== folder)
        : [...layout.collapsed, folder],
    });

  const openOne = (r: RecentRepo) => {
    if (!r.exists) return;
    openRepo.mutate(r.path, { onSuccess: () => setOpen(false) });
  };

  const row = (r: RecentRepo) => {
    const color = laneColor(hashIndex(r.name), theme);
    return (
      <div
        key={r.path}
        role="row"
        tabIndex={0}
        aria-disabled={!r.exists}
        onDoubleClick={() => openOne(r)}
        // Keys from the row's menu bubble here through the portal: only the row itself counts.
        onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && openOne(r)}
        className={`group grid h-9 items-center rounded-ui pl-3 outline-none hover:bg-bg-3 focus-visible:ring-1 focus-visible:ring-focus ${
          r.exists ? "" : "opacity-55"
        }`}
        style={{ gridTemplateColumns: template }}
        title={r.exists ? t("repos.openHint") : t("welcome.missing")}
      >
        <span role="cell" className="flex min-w-0 items-center gap-2 pr-3">
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] text-[0.846rem] font-semibold uppercase"
            style={{ background: `${color}26`, color }}
          >
            {r.exists ? r.name.slice(0, 1) : <FolderX size={13} />}
          </span>
          <span className="truncate font-medium">{r.name}</span>
          {r.pinned && <Pin size={11} className="shrink-0 text-accent" />}
        </span>
        <span role="cell" className="truncate pr-3 font-mono text-[0.846rem] text-fg-2">
          {r.path}
        </span>
        <span role="cell" className="truncate pr-3 text-[0.885rem] text-fg-2">
          {r.lastOpened > 0
            ? relativeTime(t, r.lastOpened, now, i18n.language)
            : t("repos.neverOpened")}
        </span>
        <span role="cell" className="flex justify-end pr-1">
          <Menu.Root>
            <Menu.Trigger
              className="rounded-[4px] p-1 text-fg-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-bg-4 hover:text-fg-0 data-[state=open]:opacity-100"
              aria-label={t("repos.actions", { name: r.name })}
            >
              <MoreHorizontal size={15} />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content align="end" className={contentClass}>
                <MenuItem icon={<FolderInput size={13} />} onSelect={() => openOne(r)}>
                  {t("repos.open")}
                </MenuItem>
                <MenuItem
                  icon={r.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                  onSelect={() =>
                    run.mutate(async () =>
                      unwrap(await (await commands()).setRecentRepoPinned(r.path, !r.pinned)),
                    )
                  }
                >
                  {r.pinned ? t("welcome.unpin") : t("welcome.pin")}
                </MenuItem>
                <Menu.Sub>
                  <Menu.SubTrigger className={itemClass}>
                    <span className="flex w-4 justify-center">
                      <Folder size={13} />
                    </span>
                    <span className="flex-1">{t("repos.moveTo")}</span>
                    <ChevronRight size={13} />
                  </Menu.SubTrigger>
                  <Menu.Portal>
                    <Menu.SubContent className={contentClass}>
                      {folders
                        .filter((f) => f !== r.folder)
                        .map((f) => (
                          <MenuItem
                            key={f}
                            icon={<Folder size={13} />}
                            onSelect={() => moveTo(r, f)}
                          >
                            {f}
                          </MenuItem>
                        ))}
                      {r.folder && (
                        <MenuItem icon={<X size={13} />} onSelect={() => moveTo(r, null)}>
                          {t("repos.noFolder")}
                        </MenuItem>
                      )}
                      <Menu.Separator className="my-1 h-px bg-[var(--border)]" />
                      <MenuItem icon={<FolderPlus size={13} />} onSelect={() => void newFolder(r)}>
                        {t("repos.newFolderEllipsis")}
                      </MenuItem>
                    </Menu.SubContent>
                  </Menu.Portal>
                </Menu.Sub>
                <Menu.Separator className="my-1 h-px bg-[var(--border)]" />
                <MenuItem
                  icon={<Trash2 size={13} />}
                  danger
                  onSelect={() =>
                    run.mutate(async () =>
                      unwrap(await (await commands()).removeRecentRepo(r.path)),
                    )
                  }
                >
                  {t("repos.remove")}
                </MenuItem>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </span>
      </div>
    );
  };

  return (
    <RadixDialog.Root open={open} onOpenChange={setOpen}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-[var(--overlay)] backdrop-blur-[2px]" />
        <RadixDialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 flex h-[min(680px,calc(100%-48px))] w-[min(980px,calc(100%-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[10px] bg-bg-2 shadow-ui outline-none"
          data-testid="repo-manager"
        >
          <div className="flex items-center gap-2 px-5 pt-4 pb-3">
            <RadixDialog.Title className="flex-1 text-[1.154rem] font-semibold">
              {t("repos.title")}
            </RadixDialog.Title>
            <RadixDialog.Close
              className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
              aria-label={t("common.close")}
            >
              <X size={16} />
            </RadixDialog.Close>
          </div>
          <div className="flex items-center gap-2 px-5 pb-3">
            <label className="flex h-8 w-[min(320px,45%)] items-center gap-1.5 rounded-ui bg-bg-1 px-2.5 text-fg-2 focus-within:ring-1 focus-within:ring-focus">
              <Search size={14} />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) =>
                  e.key === "Escape" && query && (e.stopPropagation(), setQuery(""))
                }
                placeholder={t("repos.filter")}
                aria-label={t("repos.filter")}
                className="min-w-0 flex-1 bg-transparent text-fg-0 outline-none placeholder:text-fg-3"
              />
            </label>
            <span className="flex-1" />
            <Button size="sm" variant="ghost" onClick={() => void newFolder()}>
              <FolderPlus size={14} /> {t("repos.newFolder")}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void scan(null)}>
              <FolderSearch size={14} /> {t("repos.scan")}
            </Button>
          </div>
          <div role="table" className="flex min-h-0 flex-1 flex-col px-3 pb-3">
            <div
              role="row"
              className="grid h-8 shrink-0 items-center border-b border-border pl-3 text-[0.846rem] font-semibold text-fg-2"
              style={{ gridTemplateColumns: template }}
            >
              {COLUMNS.map((c) => (
                <span key={c} role="columnheader" className="relative flex h-full items-center">
                  <button
                    className="flex min-w-0 items-center gap-1 hover:text-fg-0"
                    onClick={() => sortBy(c)}
                    aria-sort={
                      layout.sort.column === c
                        ? layout.sort.desc
                          ? "descending"
                          : "ascending"
                        : undefined
                    }
                  >
                    <span className="truncate">{t(`repos.columns.${c}`)}</span>
                    {layout.sort.column === c &&
                      !query &&
                      (layout.sort.desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
                  </button>
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={t("repos.resize")}
                    onPointerDown={startResize(c)}
                    className="absolute top-1 right-1 bottom-1 w-1.5 cursor-col-resize touch-none rounded-full hover:bg-accent"
                  />
                </span>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto pt-1">
              {repos.data?.length === 0 && (
                <p className="px-3 py-8 text-center text-fg-2">{t("repos.empty")}</p>
              )}
              {groups.map(([folder, items]) => {
                const named = folder !== NO_FOLDER;
                const collapsed = named && !query && layout.collapsed.includes(folder);
                // Without any project folder, the list stays flat.
                if (!named && folders.length === 0) return items.map(row);
                return (
                  <div key={folder} role="rowgroup" className="mb-1">
                    <div className="group/folder flex h-8 items-center gap-1 rounded-ui px-1.5 hover:bg-bg-3">
                      <button
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-semibold text-fg-1"
                        onClick={() => named && toggleGroup(folder)}
                        aria-expanded={!collapsed}
                      >
                        {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                        <Folder size={14} className={named ? "text-accent" : "text-fg-3"} />
                        <span className="truncate">{named ? folder : t("repos.noFolder")}</span>
                        <span className="rounded-full bg-bg-4 px-1.5 text-[0.769rem] font-medium tabular-nums text-fg-2">
                          {items.length}
                        </span>
                      </button>
                      {named && (
                        <span className="flex opacity-0 group-hover/folder:opacity-100 group-focus-within/folder:opacity-100">
                          <button
                            className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-4 hover:text-fg-0"
                            onClick={() => {
                              setOpen(false);
                              useUi.getState().openWorkspace(folder);
                            }}
                            aria-label={t("repos.openWorkspace", { name: folder })}
                            title={t("repos.openWorkspace", { name: folder })}
                          >
                            <LayoutGrid size={13} />
                          </button>
                          <button
                            className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-4 hover:text-fg-0"
                            onClick={() => void scan(folder)}
                            aria-label={t("repos.scanInto", { name: folder })}
                            title={t("repos.scanInto", { name: folder })}
                          >
                            <FolderSearch size={13} />
                          </button>
                          <button
                            className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-4 hover:text-fg-0"
                            onClick={() => void renameFolder(folder)}
                            aria-label={t("repos.renameFolder", { name: folder })}
                            title={t("repos.renameFolder", { name: folder })}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-4 hover:text-danger"
                            onClick={() => deleteFolder(folder)}
                            aria-label={t("repos.deleteFolder", { name: folder })}
                            title={t("repos.deleteFolder", { name: folder })}
                          >
                            <Trash2 size={13} />
                          </button>
                        </span>
                      )}
                    </div>
                    {!collapsed &&
                      (items.length ? (
                        <div>{items.map(row)}</div>
                      ) : (
                        <p className="py-1.5 pl-9 text-[0.885rem] text-fg-3">
                          {t("repos.emptyFolder")}
                        </p>
                      ))}
                  </div>
                );
              })}
            </div>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
