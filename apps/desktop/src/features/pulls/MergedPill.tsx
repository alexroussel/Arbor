import { useTranslation } from "react-i18next";
import type { PullRequest } from "../../ipc";

/** Small "merged" pill after a local branch whose pull request is merged. */
export function MergedPill({ pull, onClick }: { pull: PullRequest; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    // A pointer shortcut inside the branch's own button, so not a control of its own: the
    // keyboard reaches the same action from the branch menu.
    <span
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      title={t("pulls.mergedPill", { number: pull.number })}
      className="shrink-0 rounded-full bg-[#a371f7]/20 px-1.5 text-[0.769rem] leading-4 font-medium text-[#c8a6ff] ring-1 ring-[#a371f7]/50 ring-inset"
    >
      {t("pulls.merged")}
    </span>
  );
}
