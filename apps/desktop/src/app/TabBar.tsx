import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { trafficLights, WindowControls } from "./WindowControls";
import { inTauri, popupAppMenu } from "./nativeMenu";
import { isMac } from "../lib/keys";
import {
  Inbox,
  Menu as MenuIcon,
  LayoutGrid,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code,
  Copy,
  FolderGit2,
  GitFork,
  FolderOpen,
  House,
  Pencil,
  Plus,
  Settings,
  SquareTerminal,
  X,
} from "lucide-react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { laneColor } from "@arbor/ui";
import { tabGroup, tabTitle, useUi, type Tab } from "./store";
import { Tip } from "../components/Tip";
import { promptDialog } from "../components/Prompt";
import { toast } from "../components/Toaster";
import { revealInFileManager } from "../lib/openUrl";
import { useShortcut } from "./useShortcut";
import { PathText } from "../components/PathText";
import { ProfileMenu } from "../features/profiles/ProfileMenu";
import { openInTool, useDefaultTool } from "../features/tools/useExternalTools";

export function tabLabel(tab: Tab, t: (k: string) => string) {
  return tabTitle(tab) ?? t(tab.kind === "inbox" ? "inbox.title" : "tabs.newTab");
}

export function hashIndex(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

const itemClass =
  "flex h-7 cursor-default items-center gap-2 rounded-[4px] px-2 outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-fg data-[disabled]:opacity-40";

function TabMenu({ tab, children }: { tab: Tab; children: React.ReactNode }) {
  const { t } = useTranslation();
  const ui = useUi.getState();
  const repoPath = tab.kind === "repo" ? tab.repo.path : null;
  const editor = useDefaultTool("editor");
  const terminal = useDefaultTool("terminal");
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="z-50 min-w-52 rounded-ui bg-bg-2 p-1 text-[0.923rem] shadow-ui ring-1 ring-[var(--border-strong)]">
          {tab.kind === "repo" && (
            <>
              <ContextMenu.Item
                className={itemClass}
                onSelect={async () => {
                  const r = await promptDialog({
                    title: t("tabs.renameTitle"),
                    label: t("tabs.alias"),
                    initial: tab.alias ?? tab.repo.name,
                    placeholder: tab.repo.name,
                    confirm: t("tabs.rename"),
                  });
                  if (r) ui.renameTab(tab.id, r.value === tab.repo.name ? "" : r.value);
                }}
              >
                <Pencil size={13} /> {t("tabs.rename")}
              </ContextMenu.Item>
              {editor && (
                <ContextMenu.Item
                  className={itemClass}
                  onSelect={() => repoPath && void openInTool(repoPath, editor)}
                >
                  <Code size={13} /> {t("tools.openIn", { name: editor.name })}
                </ContextMenu.Item>
              )}
              {terminal && (
                <ContextMenu.Item
                  className={itemClass}
                  onSelect={() => repoPath && void openInTool(repoPath, terminal)}
                >
                  <SquareTerminal size={13} /> {t("tools.openTerminalIn", { name: terminal.name })}
                </ContextMenu.Item>
              )}
              <ContextMenu.Item
                className={itemClass}
                onSelect={() => repoPath && void revealInFileManager(repoPath)}
              >
                <FolderOpen size={13} /> {t("tabs.reveal")}
              </ContextMenu.Item>
              <ContextMenu.Item
                className={itemClass}
                onSelect={() =>
                  repoPath &&
                  void navigator.clipboard
                    ?.writeText(repoPath)
                    .then(() => toast.success(t("commit.copied")))
                }
              >
                <Copy size={13} /> {t("tabs.copyPath")}
              </ContextMenu.Item>
              <ContextMenu.Separator className="my-1 h-px bg-[var(--border)]" />
            </>
          )}
          <ContextMenu.Item className={itemClass} onSelect={() => ui.closeTab(tab.id)}>
            <X size={13} /> {t("tabs.close")}
          </ContextMenu.Item>
          <ContextMenu.Item
            className={itemClass}
            disabled={useUi.getState().tabs.length < 2}
            onSelect={() => ui.closeOtherTabs(tab.id)}
          >
            <span className="w-[13px]" /> {t("tabs.closeOthers")}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

function baseName(path: string | null | undefined): string | null {
  return path ? (path.split(/[\\/]/).filter(Boolean).at(-1) ?? path) : null;
}

export function TabBar() {
  const { t } = useTranslation();
  const tabs = useUi((s) => s.tabs);
  const activeTabId = useUi((s) => s.activeTabId);
  const theme = useUi((s) => s.theme);
  const { activateTab, closeTab, newTab, moveTab } = useUi.getState();
  const laneTheme = theme === "light" ? "light" : "dark";
  const [dragging, setDragging] = useState<string | null>(null);
  const keysNewTab = useShortcut("tab.new");
  const keysPrefs = useShortcut("prefs.open");
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  // Reordering uses pointer events, not HTML5 drag and drop: on Windows, Tauri's native
  // file drop handler (needed to open dropped folders) swallows HTML5 drag events.
  const drag = useRef<{ id: string; startX: number; moved: boolean; drop: number | null } | null>(
    null,
  );
  const justDragged = useRef(false);
  const stripRef = useRef<HTMLDivElement>(null);
  const dropAt = (clientX: number): number => {
    const els = [...(stripRef.current?.querySelectorAll<HTMLElement>("[data-tab-index]") ?? [])];
    const i = els.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return clientX < r.left + r.width / 2;
    });
    return i < 0 ? els.length : i;
  };
  // Keep the active tab in view when it changes or a tab is added.
  useEffect(() => {
    const strip = stripRef.current;
    const i = tabs.findIndex((x) => x.id === activeTabId);
    strip
      ?.querySelector<HTMLElement>(`[data-tab-index="${i}"]`)
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeTabId, tabs]);
  // Which ends of the strip have tabs out of view: drives the edge fades and scroll arrows.
  const [edges, setEdges] = useState({ left: false, right: false, hiddenLeft: 0, hiddenRight: 0 });
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const update = () => {
      const box = strip.getBoundingClientRect();
      let hiddenLeft = 0;
      let hiddenRight = 0;
      for (const el of strip.querySelectorAll<HTMLElement>("[data-tab-index]")) {
        const r = el.getBoundingClientRect();
        if (r.left < box.left - 1) hiddenLeft++;
        else if (r.right > box.right + 1) hiddenRight++;
      }
      const next = {
        left: strip.scrollLeft > 1,
        right: strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1,
        hiddenLeft,
        hiddenRight,
      };
      setEdges((e) =>
        e.left === next.left &&
        e.right === next.right &&
        e.hiddenLeft === hiddenLeft &&
        e.hiddenRight === hiddenRight
          ? e
          : next,
      );
    };
    update();
    strip.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(strip);
    return () => {
      strip.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [tabs]);
  const overflowing = edges.left || edges.right;
  const scrollStrip = (direction: 1 | -1) => {
    const strip = stripRef.current;
    if (!strip) return;
    const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    strip.scrollBy({
      left: direction * Math.max(120, strip.clientWidth * 0.75),
      behavior: reduced ? "auto" : "smooth",
    });
  };
  const fade = (side: boolean, from: string, to: string) =>
    side ? `transparent ${from}, #000 ${to}` : `#000 ${from}`;
  const mask = overflowing
    ? `linear-gradient(to right, ${fade(edges.left, "0", "40px")}, ${
        edges.right ? "#000 calc(100% - 40px), transparent 100%" : "#000 100%"
      })`
    : undefined;
  const arrowClass =
    "mb-1.5 flex h-7 w-6 shrink-0 items-center justify-center self-end rounded-ui text-fg-2 hover:bg-bg-3 hover:text-fg-0 disabled:pointer-events-none disabled:opacity-30";
  const endDrag = () => {
    drag.current = null;
    setDragging(null);
    setDropIndex(null);
  };

  return (
    // The empty parts of the bar move the window. On Windows through WebView2 non-client regions
    // (`app-region`: Windows itself drags, maximizes on double-click, snaps and shows the system
    // menu); elsewhere through Tauri's `data-tauri-drag-region`. Tabs and buttons stay clickable.
    <header
      data-tauri-drag-region
      className={`flex h-[40px] shrink-0 items-stretch gap-1 bg-bg-0 pr-2 select-none [app-region:drag] [&_[role=tab]]:[app-region:no-drag] [&_button]:[app-region:no-drag] ${trafficLights ? "pl-[78px]" : "pl-1.5"}`}
    >
      {/* Windows and Linux: the application menu, opened as a native pop-up (no menu bar row
          above the tabs). macOS shows the same menu in its menu bar. */}
      {inTauri && !isMac() && (
        <Tip label={t("appMenu.button")}>
          <button
            className="my-1.5 flex items-center rounded-ui px-1.5 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            aria-label={t("appMenu.button")}
            aria-haspopup="menu"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              void popupAppMenu(r.left, r.bottom + 2);
            }}
          >
            <MenuIcon size={15} />
          </button>
        </Tip>
      )}
      <Menu.Root>
        <Menu.Trigger asChild>
          <button
            className="my-1.5 flex items-center rounded-ui px-1.5 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            aria-label={t("tabs.all")}
          >
            <ChevronDown size={15} />
          </button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            sideOffset={4}
            align="start"
            className="z-50 min-w-[240px] rounded-ui bg-bg-3 p-1 shadow-ui"
          >
            {tabs.map((tab) => (
              <Menu.Item
                key={tab.id}
                onSelect={() => activateTab(tab.id)}
                className="flex cursor-default items-center gap-2 rounded-[4px] px-2 py-1.5 outline-none data-[highlighted]:bg-bg-4"
              >
                {tab.kind === "repo" ? (
                  <FolderGit2 size={14} />
                ) : tab.kind === "inbox" ? (
                  <Inbox size={14} />
                ) : tab.kind === "workspace" ? (
                  <LayoutGrid size={14} />
                ) : (
                  <House size={14} />
                )}
                <span className="truncate">{tabLabel(tab, t)}</span>
                {tab.kind === "repo" && (
                  <span className="ml-auto truncate pl-3 font-mono text-[0.846rem] text-fg-3">
                    {tab.repo.path}
                  </span>
                )}
              </Menu.Item>
            ))}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      {overflowing && (
        <Tip label={t("tabs.scrollLeft", { count: edges.hiddenLeft })}>
          <button
            onClick={() => scrollStrip(-1)}
            disabled={!edges.left}
            aria-label={t("tabs.scrollLeft", { count: edges.hiddenLeft })}
            className={arrowClass}
          >
            <ChevronLeft size={15} />
          </button>
        </Tip>
      )}
      {/* No visible scrollbar: it would take the strip's height and push the tabs up. The
          mouse wheel or the arrows scroll the strip sideways, faded edges show that tabs are
          out of view, and the active tab is kept in view. */}
      <div
        ref={stripRef}
        role="tablist"
        aria-label={t("tabs.label")}
        data-tauri-drag-region
        onWheel={(e) => {
          if (e.deltaX === 0 && e.deltaY !== 0) e.currentTarget.scrollLeft += e.deltaY;
        }}
        style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
        className="flex min-w-0 items-end gap-0.5 overflow-x-auto overflow-y-hidden [scroll-padding-inline:40px] [scrollbar-width:none]!"
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeTabId;
          // Worktree tabs take their repository's colour and are underlined together.
          const group = tabGroup(tab);
          const color =
            tab.kind === "repo"
              ? laneColor(hashIndex(baseName(tab.repo.worktreeOf) ?? tab.repo.name), laneTheme)
              : undefined;
          const grouped = group !== null && tabs.filter((x) => tabGroup(x) === group).length > 1;
          const groupedWithNext =
            grouped && tabGroup(tabs[index + 1] ?? tab) === group && index + 1 < tabs.length;
          const isWorktree = tab.kind === "repo" && Boolean(tab.repo.worktreeOf);
          const button = (
            <div
              role="tab"
              aria-selected={active}
              // One tab stop for the strip; the arrows move between tabs.
              tabIndex={active ? 0 : -1}
              data-tab-index={index}
              onPointerDown={(e) => {
                if (e.button !== 0 || (e.target as HTMLElement).closest("button, [data-close-tab]"))
                  return;
                drag.current = { id: tab.id, startX: e.clientX, moved: false, drop: null };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (!d || (!d.moved && Math.abs(e.clientX - d.startX) < 5)) return;
                d.moved = true;
                d.drop = dropAt(e.clientX);
                setDragging(d.id);
                setDropIndex(d.drop);
              }}
              onPointerUp={() => {
                const d = drag.current;
                if (d?.moved && d.drop !== null) {
                  const from = tabs.findIndex((x) => x.id === d.id);
                  moveTab(d.id, from < d.drop ? d.drop - 1 : d.drop);
                  justDragged.current = true;
                }
                endDrag();
              }}
              onPointerCancel={endDrag}
              onClick={() => {
                // The click that ends a drag must not also activate the tab.
                if (justDragged.current) {
                  justDragged.current = false;
                  return;
                }
                activateTab(tab.id);
              }}
              // A middle press would start the browser's autoscroll on the strip and swallow
              // the click; prevent it so the middle click closes the tab, as in a browser.
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onAuxClick={(e) => {
                if (e.button !== 1) return;
                e.preventDefault();
                closeTab(tab.id);
              }}
              onKeyDown={(e) => {
                const to =
                  e.key === "ArrowRight"
                    ? (index + 1) % tabs.length
                    : e.key === "ArrowLeft"
                      ? (index - 1 + tabs.length) % tabs.length
                      : e.key === "Home"
                        ? 0
                        : e.key === "End"
                          ? tabs.length - 1
                          : null;
                if (to !== null) {
                  e.preventDefault();
                  const next = tabs[to];
                  if (next) activateTab(next.id);
                  stripRef.current?.querySelector<HTMLElement>(`[data-tab-index="${to}"]`)?.focus();
                } else if (e.key === "Delete") {
                  e.preventDefault();
                  closeTab(tab.id);
                } else if (e.key === "Enter" || e.key === " ") {
                  activateTab(tab.id);
                }
              }}
              className={`group relative flex h-[34px] max-w-[220px] min-w-[120px] cursor-default items-center gap-2 rounded-t-[8px] pr-1.5 pl-3 transition-colors duration-150 ${
                active ? "bg-bg-1 text-fg-0" : "text-fg-2 hover:bg-bg-2 hover:text-fg-1"
              } ${dragging === tab.id ? "opacity-50" : ""}`}
            >
              {dragging && dropIndex === index && (
                <span className="absolute top-1 bottom-1 -left-[2px] w-[2px] rounded bg-accent" />
              )}
              {dragging && dropIndex === index + 1 && index === tabs.length - 1 && (
                <span className="absolute top-1 -right-[2px] bottom-1 w-[2px] rounded bg-accent" />
              )}
              {active && (
                <span
                  className="absolute inset-x-3 top-0 h-[2px] rounded-b"
                  style={{ background: color ?? "var(--accent)" }}
                />
              )}
              {grouped && (
                <span
                  data-testid="tab-group"
                  className={`absolute bottom-0 left-1 h-[2px] opacity-70 ${groupedWithNext ? "-right-[3px]" : "right-1"}`}
                  style={{ background: color }}
                />
              )}
              {isWorktree ? (
                <GitFork size={14} style={{ color }} className="shrink-0" />
              ) : tab.kind === "repo" ? (
                <FolderGit2 size={14} style={{ color }} className="shrink-0" />
              ) : tab.kind === "inbox" ? (
                <Inbox size={14} className="shrink-0" />
              ) : tab.kind === "workspace" ? (
                <LayoutGrid size={14} className="shrink-0 text-accent" />
              ) : (
                <House size={14} className="shrink-0" />
              )}
              <span className="flex-1 truncate">{tabLabel(tab, t)}</span>
              {/* A pointer target only: inside a tab, a button would be a second control in
                  one; the keyboard closes the focused tab with Delete (or the close command). */}
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tab.id);
                }}
                aria-hidden
                data-close-tab
                title={t("tabs.close")}
                className={`rounded-[4px] p-0.5 text-fg-2 [app-region:no-drag] hover:bg-bg-4 hover:text-fg-0 ${active ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}
              >
                <X size={13} />
              </span>
            </div>
          );
          return (
            <TabMenu key={tab.id} tab={tab}>
              {tab.kind === "repo" ? (
                <span className="flex">
                  <Tip
                    wide
                    label={
                      <span>
                        <PathText path={tab.repo.path} />
                        {tab.repo.worktreeOf && (
                          <span className="block text-fg-2">
                            {t("tabs.worktreeOf", { name: baseName(tab.repo.worktreeOf) })}
                          </span>
                        )}
                      </span>
                    }
                  >
                    {button}
                  </Tip>
                </span>
              ) : (
                <span className="flex">{button}</span>
              )}
            </TabMenu>
          );
        })}
      </div>
      {overflowing && (
        <Tip label={t("tabs.scrollRight", { count: edges.hiddenRight })}>
          <button
            onClick={() => scrollStrip(1)}
            disabled={!edges.right}
            aria-label={t("tabs.scrollRight", { count: edges.hiddenRight })}
            className={arrowClass}
          >
            <ChevronRight size={15} />
          </button>
        </Tip>
      )}
      {/* Outside the strip so it never scrolls out of view. */}
      <Tip label={`${t("tabs.add")}  ${keysNewTab}`}>
        <button
          onClick={newTab}
          aria-label={t("tabs.add")}
          className="mb-1.5 ml-0.5 flex h-7 w-7 shrink-0 items-center justify-center self-end rounded-ui text-fg-2 hover:bg-bg-3 hover:text-fg-0"
        >
          <Plus size={15} />
        </button>
      </Tip>

      <div data-tauri-drag-region className="min-w-[48px] flex-1" />
      <div className="flex items-center gap-1">
        <ProfileMenu />
        <Tip label={`${t("tabs.preferences")}  ${keysPrefs}`}>
          <button
            onClick={() => useUi.getState().openPrefs()}
            className="flex h-7 w-7 items-center justify-center rounded-ui text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            aria-label={t("tabs.preferences")}
          >
            <Settings size={15} />
          </button>
        </Tip>
        <WindowControls />
      </div>
    </header>
  );
}
