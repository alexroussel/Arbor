import { useTranslation } from "react-i18next";
import { ExternalLink, RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@arbor/ui";
import type { GitInfo } from "../../ipc";
import { openExternal } from "../../lib/openUrl";

const INSTALL_URL = "https://git-scm.com/downloads";

function Cmd({ children }: { children: string }) {
  return (
    <code className="rounded-[4px] bg-bg-1 px-1.5 py-0.5 font-mono text-[0.923rem] text-fg-0 select-text">
      {children}
    </code>
  );
}

export function GitMissingScreen({ info, onRetry }: { info: GitInfo; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="w-[min(600px,100%)] rounded-[12px] bg-bg-2 p-7" role="alert">
        <span className="mb-4 flex h-11 w-11 items-center justify-center rounded-[9px] bg-[color-mix(in_srgb,var(--warning)_15%,transparent)] text-warning">
          <TriangleAlert size={22} />
        </span>
        <h1 className="text-[1.385rem] font-semibold">{t("gitMissing.title")}</h1>
        <p className="mt-1.5 text-fg-1">
          {info.version
            ? t("gitMissing.bodyOld", { minimum: info.minimum, version: info.version })
            : t("gitMissing.bodyMissing")}
        </p>
        <ul className="mt-5 flex flex-col gap-3 rounded-ui bg-bg-1 p-4 text-fg-1">
          <li>
            {t("gitMissing.windows")} <Cmd>winget install Git.Git</Cmd>
          </li>
          <li>
            {t("gitMissing.macos")} <Cmd>xcode-select --install</Cmd>
          </li>
          <li>
            {t("gitMissing.linux")} <Cmd>sudo apt install git</Cmd>
          </li>
        </ul>
        <div className="mt-5 flex gap-2">
          <Button variant="primary" onClick={() => void openExternal(INSTALL_URL)}>
            <ExternalLink size={14} /> {t("gitMissing.install")}
          </Button>
          <Button onClick={onRetry}>
            <RefreshCw size={14} /> {t("gitMissing.retry")}
          </Button>
        </div>
      </div>
    </div>
  );
}
