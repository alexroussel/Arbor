import { Fragment, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import { FolderOpen, GitBranchPlus, Download } from "lucide-react";
import { ArborLogo, Kbd, laneColor } from "@arbor/ui";
import { RecentRepos } from "./RecentRepos";
import { CloneDialog } from "./CloneDialog";
import { InitDialog } from "./InitDialog";
import { usePickAndOpen } from "./useRepoActions";
import { HeroGraph } from "./HeroGraph";
import { useUi } from "../../app/store";
import { useShortcut } from "../../app/useShortcut";

interface ActionCardProps {
  icon: ReactNode;
  color: string;
  title: string;
  hint: string;
  onClick: () => void;
  index: number;
}

function ActionCard({ icon, color, title, hint, onClick, index }: ActionCardProps) {
  return (
    <motion.button
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, delay: 0.04 * index }}
      onClick={onClick}
      className="group flex items-start gap-3.5 rounded-[10px] bg-bg-2 p-4 text-left transition-colors duration-150 hover:bg-bg-3"
    >
      <span
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] transition-transform duration-150 group-hover:scale-105"
        style={{ background: `${color}22`, color }}
      >
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block font-semibold text-fg-0">{title}</span>
        <span className="mt-0.5 block text-[0.923rem] text-fg-2">{hint}</span>
      </span>
    </motion.button>
  );
}

export function WelcomeScreen({ gitVersion }: { gitVersion: string | null }) {
  const { t } = useTranslation();
  const keys = {
    newTab: useShortcut("tab.new"),
    search: useShortcut("welcome.focusSearch"),
    zoomIn: useShortcut("view.zoomIn"),
  };
  const [cloneOpen, setCloneOpen] = useState(false);
  const [initOpen, setInitOpen] = useState(false);
  const pickAndOpen = usePickAndOpen();
  const theme = useUi((s) => s.theme) === "light" ? "light" : "dark";

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1080px] flex-col gap-8 px-8 pt-10 pb-12">
        <section className="@container flex items-center gap-5 overflow-hidden rounded-[12px] bg-bg-2 py-7 pr-4 pl-7">
          <span className="shrink-0">
            <ArborLogo size={56} />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-[1.846rem] leading-tight font-semibold tracking-[-0.01em]">
              {t("welcome.title")}
            </h1>
            <p className="mt-1.5 max-w-[46ch] text-fg-1">{t("welcome.subtitle")}</p>
            {gitVersion && (
              <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-bg-3 px-2.5 py-0.5 font-mono text-[0.846rem] text-fg-2">
                <span className="h-1.5 w-1.5 rounded-full bg-success" />
                {t("welcome.gitVersion", { version: gitVersion })}
              </span>
            )}
          </div>
          <HeroGraph className="pointer-events-none -my-2 hidden h-[9.5rem] w-auto shrink-0 @[60rem]:block" />
        </section>

        <section className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <ActionCard
            index={0}
            color={laneColor(0, theme)}
            icon={<FolderOpen size={20} />}
            title={t("welcome.open")}
            hint={t("welcome.openHint")}
            onClick={() => void pickAndOpen()}
          />
          <ActionCard
            index={1}
            color={laneColor(2, theme)}
            icon={<Download size={20} />}
            title={t("welcome.clone")}
            hint={t("welcome.cloneHint")}
            onClick={() => setCloneOpen(true)}
          />
          <ActionCard
            index={2}
            color={laneColor(1, theme)}
            icon={<GitBranchPlus size={20} />}
            title={t("welcome.init")}
            hint={t("welcome.initHint")}
            onClick={() => setInitOpen(true)}
          />
        </section>

        <RecentRepos />

        <p className="flex items-center justify-center gap-2 text-[0.885rem] text-fg-3">
          {(
            [
              [keys.newTab, t("tabs.newTab")],
              [keys.search, t("welcome.search")],
              [keys.zoomIn, t("commands.zoomIn")],
            ] as const
          )
            .filter(([k]) => k)
            .map(([k, label], i) => (
              <Fragment key={label}>
                {i > 0 && <span className="px-1">·</span>}
                <Kbd>{k}</Kbd> {label}
              </Fragment>
            ))}
        </p>
      </div>

      <CloneDialog open={cloneOpen} onOpenChange={setCloneOpen} />
      <InitDialog open={initOpen} onOpenChange={setInitOpen} />
    </div>
  );
}
