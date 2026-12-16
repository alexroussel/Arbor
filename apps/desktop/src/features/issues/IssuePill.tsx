import { useTranslation } from "react-i18next";
import type { Issue } from "../../ipc";
import { openExternal } from "../../lib/openUrl";
import { issueRef } from "./useIssues";

/** Small "#N" (or Jira key) pill after a local branch started for an issue; opens the issue. */
export function IssuePill({
  issueKey,
  issue,
  url,
}: {
  issueKey: string;
  issue: Issue | null;
  url: string;
}) {
  const { t } = useTranslation();
  return (
    // A pointer shortcut inside the branch's own button, so not a control of its own: the
    // keyboard reaches the same action from the branch menu.
    <span
      onClick={(e) => {
        e.stopPropagation();
        void openExternal(issue?.url ?? url);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      title={
        issue
          ? t("issues.pill", { ref: issueRef(issueKey), title: issue.title })
          : t("issues.pillUnknown", { ref: issueRef(issueKey) })
      }
      className="shrink-0 rounded-full bg-success/15 px-1.5 text-[0.769rem] leading-4 font-medium text-success ring-1 ring-success/40 ring-inset"
    >
      {issueRef(issueKey)}
    </span>
  );
}
