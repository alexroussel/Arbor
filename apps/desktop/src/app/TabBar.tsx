import { useTranslation } from "react-i18next";
import { ChevronDown, FolderGit2, House, Plus, Settings, UserRound, X } from "lucide-react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { laneColor } from "@arbor/ui";
import { useUi, type Tab } from "./store";
import { Tip } from "../components/Tip";
import { formatKeys } from "../lib/keys";

function tabLabel(tab: Tab, t: (k: string) => string) {
  return tab.kind === "repo" ? tab.repo.name : t("tabs.newTab");
}

export function hashIndex(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function TabBar() {
  const { t } = useTranslation();
  const tabs = useUi((s) => s.tabs);
  const activeTabId = useUi((s) => s.activeTabId);
  const theme = useUi((s) => s.theme);
  const { activateTab, closeTab, newTab } = useUi.getState();
  const laneTheme = theme === "light" ? "light" : "dark";

  return (
    <header className="flex h-10 shrink-0 items-stretch gap-1 bg-bg-0 pr-2 pl-1.5" role="tablist">
      <Menu.Root>
        <Menu.Trigger asChild>
          <button
            className="my-1.5 flex items-center rounded-ui px-1.5 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            aria-label="All tabs"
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
                {tab.kind === "repo" ? <FolderGit2 size={14} /> : <House size={14} />}
                <span className="truncate">{tabLabel(tab, t)}</span>
              </Menu.Item>
            ))}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      <div className="flex min-w-0 items-end gap-0.5 overflow-x-auto">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const color =
            tab.kind === "repo" ? laneColor(hashIndex(tab.repo.name), laneTheme) : undefined;
          const button = (
            <div
              role="tab"
              aria-selected={active}
              tabIndex={0}
              onClick={() => activateTab(tab.id)}
              onAuxClick={(e) => e.button === 1 && closeTab(tab.id)}
              onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && activateTab(tab.id)}
              className={`group relative flex h-[34px] max-w-[220px] min-w-[120px] cursor-default items-center gap-2 rounded-t-[8px] pr-1.5 pl-3 transition-colors duration-150 ${
                active ? "bg-bg-1 text-fg-0" : "text-fg-2 hover:bg-bg-2 hover:text-fg-1"
              }`}
            >
              {active && (
                <span
                  className="absolute inset-x-3 top-0 h-[2px] rounded-b"
                  style={{ background: color ?? "var(--accent)" }}
                />
              )}
              {tab.kind === "repo" ? (
                <FolderGit2 size={14} style={{ color }} className="shrink-0" />
              ) : (
                <House size={14} className="shrink-0" />
              )}
              <span className="flex-1 truncate">{tabLabel(tab, t)}</span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tab.id);
                }}
                aria-label={t("tabs.close")}
                className={`rounded-[4px] p-0.5 text-fg-2 hover:bg-bg-4 hover:text-fg-0 ${active ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}
              >
                <X size={13} />
              </button>
            </div>
          );
          return tab.kind === "repo" ? (
            <Tip key={tab.id} label={<span className="font-mono">{tab.repo.path}</span>}>
              {button}
            </Tip>
          ) : (
            <span key={tab.id}>{button}</span>
          );
        })}
        <Tip label={`${t("tabs.add")}  ${formatKeys("$mod+KeyT")}`}>
          <button
            onClick={newTab}
            aria-label={t("tabs.add")}
            className="mb-1.5 ml-1 flex h-7 w-7 items-center justify-center rounded-ui text-fg-2 hover:bg-bg-3 hover:text-fg-0"
          >
            <Plus size={15} />
          </button>
        </Tip>
      </div>

      <div className="ml-auto flex items-center gap-1">
        <Tip label={`${t("tabs.profile")} · ${t("tabs.comingSoon")}`}>
          <button
            className="flex h-7 w-7 items-center justify-center rounded-full bg-bg-3 text-fg-1 hover:bg-bg-4"
            aria-label={t("tabs.profile")}
          >
            <UserRound size={14} />
          </button>
        </Tip>
        <Tip label={`${t("tabs.preferences")} · ${t("tabs.comingSoon")}`}>
          <button
            className="flex h-7 w-7 items-center justify-center rounded-ui text-fg-2 hover:bg-bg-3 hover:text-fg-0"
            aria-label={t("tabs.preferences")}
          >
            <Settings size={15} />
          </button>
        </Tip>
      </div>
    </header>
  );
}
