import { useTranslation } from "react-i18next";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  Check,
  ChevronUp,
  CloudDownload,
  FlaskConical,
  GitBranch,
  Moon,
  Sun,
  Contrast,
  X,
} from "lucide-react";
import { THEMES, ZOOM_STEPS, selectActiveTab, useUi, type Theme } from "./store";
import { useLastFetch } from "../features/repo/useAutoFetch";
import { relativeTime, useNow } from "../lib/time";
import { getBackend } from "../ipc";
import { useEffect, useState } from "react";
import { Tip } from "../components/Tip";
import { useShortcut } from "./useShortcut";
import { InboxSummary } from "../features/inbox/InboxSummary";

const themeIcon: Record<Theme, typeof Sun> = { dark: Moon, light: Sun, "high-contrast": Contrast };

export function StatusBar({ gitVersion }: { gitVersion: string | null }) {
  const { t } = useTranslation();
  const zoom = useUi((s) => s.zoom);
  const theme = useUi((s) => s.theme);
  const op = useUi((s) => s.op);
  const { setZoom, setTheme } = useUi.getState();
  const [isMock, setIsMock] = useState(false);
  useEffect(() => {
    void getBackend().then((b) => setIsMock(b.isMock));
  }, []);
  const ThemeIcon = themeIcon[theme];
  const zoomKeys = {
    in: useShortcut("view.zoomIn"),
    out: useShortcut("view.zoomOut"),
    reset: useShortcut("view.zoomReset"),
  };
  const activeTab = useUi(selectActiveTab);
  const repoPath = activeTab?.kind === "repo" ? activeTab.repo.path : null;
  const lastFetch = useLastFetch(repoPath);
  const autoFetch = useUi((s) => s.autoFetchMinutes);
  const now = useNow(30_000);

  const itemClass =
    "flex cursor-default items-center gap-2 rounded-[4px] px-2 py-1 outline-none data-[highlighted]:bg-bg-4";

  return (
    <footer className="flex h-7 shrink-0 items-center gap-3 bg-bg-0 px-3 text-[0.885rem] text-fg-2">
      {gitVersion && (
        <span className="flex items-center gap-1.5">
          <GitBranch size={12} /> {t("welcome.gitVersion", { version: gitVersion })}
        </span>
      )}
      {isMock && (
        <span className="flex items-center gap-1.5 rounded-[4px] bg-accent-soft px-1.5 text-accent">
          <FlaskConical size={12} /> {t("status.mock")}
        </span>
      )}

      <InboxSummary />

      {repoPath && lastFetch.isSuccess && (
        <Tip
          side="top"
          label={
            autoFetch ? t("status.autoFetchOn", { count: autoFetch }) : t("status.autoFetchOff")
          }
        >
          <button
            onClick={() => useUi.getState().openPrefs("general")}
            className="flex items-center gap-1.5 rounded-[4px] px-1.5 py-0.5 hover:bg-bg-3 hover:text-fg-0"
          >
            <CloudDownload size={12} />
            {lastFetch.data === null
              ? t("status.neverFetched")
              : t("status.lastFetch", { when: relativeTime(t, lastFetch.data, now) })}
          </button>
        </Tip>
      )}

      <div className="flex min-w-0 flex-1 justify-center">
        {op && (
          <div className="flex min-w-0 items-center gap-2" aria-live="polite">
            <span className="truncate text-fg-1">{op.phase ?? op.label}</span>
            <div className="h-1.5 w-40 overflow-hidden rounded-full bg-bg-3">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-200"
                style={{ width: `${op.percent ?? 8}%` }}
              />
            </div>
            <span className="w-9 font-mono text-fg-1">
              {op.percent != null ? `${op.percent}%` : ""}
            </span>
            <button
              aria-label={t("status.cancel")}
              className="rounded-[4px] p-0.5 hover:bg-bg-3 hover:text-fg-0"
              onClick={() => void getBackend().then((b) => b.commands.cancelOperation(op.opId))}
            >
              <X size={12} />
            </button>
          </div>
        )}
      </div>

      <Menu.Root>
        <Menu.Trigger asChild>
          <button
            className="flex items-center gap-1.5 rounded-[4px] px-1.5 py-0.5 hover:bg-bg-3 hover:text-fg-0"
            aria-label={t("status.theme")}
          >
            <ThemeIcon size={12} /> {t(`status.themes.${theme}`)}
          </button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            side="top"
            align="end"
            sideOffset={6}
            className="z-50 min-w-[170px] rounded-ui bg-bg-3 p-1 text-fg-0 shadow-ui"
          >
            {THEMES.map((th) => {
              const Icon = themeIcon[th];
              return (
                <Menu.Item key={th} className={itemClass} onSelect={() => setTheme(th)}>
                  <Icon size={13} />
                  <span className="flex-1">{t(`status.themes.${th}`)}</span>
                  {th === theme && <Check size={13} className="text-accent" />}
                </Menu.Item>
              );
            })}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      <Menu.Root>
        <Tip
          side="top"
          label={[zoomKeys.in, zoomKeys.out, zoomKeys.reset].filter(Boolean).join(" / ")}
        >
          <Menu.Trigger asChild>
            <button
              className="flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 hover:bg-bg-3 hover:text-fg-0"
              aria-label={t("status.zoom")}
            >
              {t("status.zoom")} {Math.round(zoom * 100)} % <ChevronUp size={12} />
            </button>
          </Menu.Trigger>
        </Tip>
        <Menu.Portal>
          <Menu.Content
            side="top"
            align="end"
            sideOffset={6}
            className="z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-[120px] overflow-auto rounded-ui bg-bg-3 p-1 text-fg-0 shadow-ui"
          >
            {ZOOM_STEPS.map((z) => (
              <Menu.Item key={z} className={itemClass} onSelect={() => setZoom(z)}>
                <span className="flex-1 font-mono">{Math.round(z * 100)} %</span>
                {z === zoom && <Check size={13} className="text-accent" />}
              </Menu.Item>
            ))}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </footer>
  );
}
