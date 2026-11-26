import { useTranslation } from "react-i18next";
import { ArrowLeft, FolderGit2, GitBranch } from "lucide-react";
import { Button, laneColor } from "@arbor/ui";
import type { RepoInfo } from "../../ipc";
import { useUi } from "../../app/store";
import { hashIndex } from "../../app/TabBar";

/** Temporary repository view until the commit graph lands in phase 1. */
export function RepoPlaceholder({ repo }: { repo: RepoInfo }) {
  const { t } = useTranslation();
  const theme = useUi((s) => s.theme) === "light" ? "light" : "dark";
  const color = laneColor(hashIndex(repo.name), theme);
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="w-[min(560px,100%)] rounded-[12px] bg-bg-2 p-7">
        <span
          className="mb-4 flex h-11 w-11 items-center justify-center rounded-[9px]"
          style={{ background: `${color}26`, color }}
        >
          <FolderGit2 size={22} />
        </span>
        <h1 className="text-[1.385rem] font-semibold">
          {t("repo.placeholderTitle", { name: repo.name })}
        </h1>
        <p className="mt-1.5 text-fg-1">{t("repo.placeholderBody")}</p>
        <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 rounded-ui bg-bg-1 p-4">
          <dt className="text-fg-2">{t("repo.path")}</dt>
          <dd className="truncate font-mono text-fg-0">{repo.path}</dd>
          <dt className="text-fg-2">{t("repo.branch")}</dt>
          <dd className="flex items-center gap-1.5 font-mono" style={{ color }}>
            <GitBranch size={13} /> {repo.headBranch ?? t("repo.detached")}
          </dd>
          {repo.isBare && <dd className="col-span-2 text-warning">{t("repo.bare")}</dd>}
        </dl>
        <Button
          className="mt-5"
          variant="ghost"
          onClick={() => useUi.getState().showWelcomeInActiveTab()}
        >
          <ArrowLeft size={14} /> {t("repo.back")}
        </Button>
      </div>
    </div>
  );
}
