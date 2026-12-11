import { useTranslation } from "react-i18next";
import type { Issue } from "../../ipc";
import { openExternal } from "../../lib/openUrl";

/** Small "#N" pill after a local branch started for an issue; opens the issue. */
export function IssuePill({
  number,
  issue,
  url,
}: {
  number: number;
  issue: Issue | null;
  url: string;
}) {
  const { t } = useTranslation();
  return (
    <span
      role="button"
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        void openExternal(issue?.url ?? url);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      title={
        issue
          ? t("issues.pill", { number, title: issue.title })
          : t("issues.pillUnknown", { number })
      }
      className="shrink-0 rounded-full bg-success/15 px-1.5 text-[0.769rem] leading-4 font-medium text-success ring-1 ring-success/40 ring-inset"
    >
      #{number}
    </span>
  );
}
