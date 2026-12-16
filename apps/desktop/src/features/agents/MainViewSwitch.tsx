import { useTranslation } from "react-i18next";
import { Bot, List } from "lucide-react";
import { useAgentsUi, type RepoMainView } from "./store";
import { useAgentSessions } from "./useAgents";

/** `List | Agents`: what the main area of the repository shows. */
export function MainViewSwitch({ path }: { path: string }) {
  const { t } = useTranslation();
  const view = useAgentsUi((s) => s.view[path] ?? "list");
  const setView = useAgentsUi((s) => s.setView);
  const sessions = useAgentSessions(path, false);
  const count = sessions.data?.length ?? 0;
  const tab = (v: RepoMainView, icon: React.ReactNode, label: string, badge?: number) => (
    <button
      role="tab"
      aria-selected={view === v}
      data-testid={`view-${v}`}
      className={`flex h-6 items-center gap-1.5 rounded-[4px] px-2 ${
        view === v ? "bg-bg-4 text-fg-0" : "text-fg-2 hover:text-fg-0"
      }`}
      onClick={() => setView(path, v)}
    >
      {icon}
      {label}
      {!!badge && (
        <span className="rounded-full bg-bg-3 px-1.5 text-[0.769rem] text-fg-1 tabular-nums">
          {badge}
        </span>
      )}
    </button>
  );
  return (
    <div
      role="tablist"
      data-tour="views"
      aria-label={t("agents.viewHint")}
      title={t("agents.viewHint")}
      className="mx-2 flex shrink-0 rounded-ui bg-bg-2 p-0.5"
    >
      {tab("list", <List size={13} />, t("agents.viewList"))}
      {tab("agents", <Bot size={13} />, t("agents.viewAgents"), count)}
    </div>
  );
}
