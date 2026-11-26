import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { useTranslation } from "react-i18next";
import { ArrowDown, Check, ChevronDown } from "lucide-react";
import type { PullMode } from "../../ipc";
import { useUi } from "../../app/store";
import { Tip } from "../../components/Tip";
import type { RepoOps } from "./useRepoOps";

const MODES: PullMode[] = ["fetchAll", "fastForward", "fastForwardOnly", "rebase"];

/** Pull split button: runs the default mode; the menu picks another one and makes it the default. */
export function PullButton({ ops }: { ops: RepoOps }) {
  const { t } = useTranslation();
  const mode = useUi((s) => s.pullMode);
  return (
    <div className="flex h-11 items-stretch rounded-ui hover:bg-bg-3">
      <Tip label={t(`pull.modes.${mode}`)}>
        <button
          className="flex min-w-12 flex-col items-center justify-center gap-0.5 rounded-l-ui pl-2 text-[0.846rem] text-fg-1 hover:text-fg-0"
          onClick={() => void ops.pull()}
          aria-label={t("toolbar.pull")}
        >
          <ArrowDown size={16} />
          <span>{t("toolbar.pull")}</span>
        </button>
      </Tip>
      <Dropdown.Root>
        <Dropdown.Trigger
          className="flex items-center rounded-r-ui px-1 text-fg-2 hover:text-fg-0"
          aria-label={t("pull.options")}
        >
          <ChevronDown size={12} />
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <Dropdown.Content
            sideOffset={4}
            className="z-50 min-w-64 rounded-ui bg-bg-2 p-1 text-[0.923rem] shadow-ui ring-1 ring-[var(--border-strong)]"
          >
            {MODES.map((m) => (
              <Dropdown.Item
                key={m}
                className="flex h-7 cursor-default items-center gap-2 rounded-[4px] px-2 outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-fg"
                onSelect={() => void ops.pull(m)}
              >
                <span className="flex w-4 justify-center">{m === mode && <Check size={13} />}</span>
                {t(`pull.modes.${m}`)}
              </Dropdown.Item>
            ))}
            <div className="px-2 pt-1.5 pb-1 text-[0.846rem] text-fg-2">
              {t("pull.defaultHint")}
            </div>
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>
    </div>
  );
}
