import { useTranslation } from "react-i18next";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, Settings2, UserRound } from "lucide-react";
import { useUi } from "../../app/store";
import { Tip } from "../../components/Tip";
import { initialsOf, useProfiles } from "./useProfiles";

const itemClass =
  "flex cursor-default items-center gap-2 rounded-[4px] px-2 py-1.5 outline-none data-[highlighted]:bg-bg-4";

/** The avatar at the end of the tab bar: switch profile, or manage them. */
export function ProfileMenu() {
  const { t } = useTranslation();
  const { profiles, active, switchTo } = useProfiles();
  const label = active
    ? t("profiles.current", { name: active.name, email: active.gitEmail })
    : t("profiles.default");
  return (
    <Menu.Root>
      <Tip label={label}>
        <Menu.Trigger asChild>
          <button
            className="flex h-7 w-7 items-center justify-center rounded-full bg-bg-3 text-[0.769rem] font-semibold text-fg-1 hover:bg-bg-4"
            aria-label={t("tabs.profile")}
            data-testid="profile-menu"
          >
            {active ? initialsOf(active.name) : <UserRound size={14} />}
          </button>
        </Menu.Trigger>
      </Tip>
      <Menu.Portal>
        <Menu.Content
          sideOffset={4}
          align="end"
          className="z-50 min-w-[260px] rounded-ui bg-bg-3 p-1 shadow-ui"
        >
          <Menu.Label className="px-2 pt-1 pb-1.5 text-[0.846rem] font-semibold uppercase tracking-wide text-fg-2">
            {t("profiles.title")}
          </Menu.Label>
          <Menu.Item className={itemClass} onSelect={() => void switchTo(null)}>
            <Check size={13} className={active ? "invisible" : "text-accent"} />
            <span className="min-w-0 flex-1">
              <span className="block">{t("profiles.default")}</span>
              <span className="block text-[0.846rem] text-fg-2">{t("profiles.defaultHint")}</span>
            </span>
          </Menu.Item>
          {profiles.map((p) => (
            <Menu.Item key={p.id} className={itemClass} onSelect={() => void switchTo(p.id)}>
              <Check size={13} className={active?.id === p.id ? "text-accent" : "invisible"} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{p.name}</span>
                <span className="block truncate text-[0.846rem] text-fg-2">
                  {p.gitName} &lt;{p.gitEmail}&gt;
                </span>
              </span>
            </Menu.Item>
          ))}
          <Menu.Separator className="my-1 h-px bg-[var(--border)]" />
          <Menu.Item className={itemClass} onSelect={() => useUi.getState().openPrefs("profiles")}>
            <Settings2 size={13} /> {t("profiles.manage")}
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
