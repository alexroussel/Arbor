import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Settings2 } from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog, Field, inputClass } from "../../components/Dialog";
import { toast } from "../../components/Toaster";
import { getBackend, unwrap, type Account, type IssueTracker } from "../../ipc";
import { fuzzyMatch } from "../../lib/fuzzy";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { issueRepoKey, issuesKey, useJiraProject } from "./useIssues";

/** Picks the Jira project whose issues the repository shows, or goes back to its own. */
export function JiraProjectDialog(props: {
  path: string;
  tracker: IssueTracker | null;
  accounts: Account[];
}) {
  const open = useJiraProject((s) => s.open);
  return open && props.accounts.length > 0 ? <JiraProjectForm {...props} /> : null;
}

function JiraProjectForm({
  path,
  tracker,
  accounts,
}: {
  path: string;
  tracker: IssueTracker | null;
  accounts: Account[];
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const hide = useJiraProject((s) => s.hide);
  const current = tracker?.kind === "jira" ? tracker : null;
  const [accountId, setAccountId] = useState(current?.accountId ?? accounts[0]?.id ?? 0);
  const [picked, setPicked] = useState<string | null>(current?.name ?? null);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const projects = useQuery({
    queryKey: ["jira-projects", accountId],
    queryFn: async () => unwrap(await (await getBackend()).commands.jiraProjects(accountId)),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const text = filter.trim();
  const shown = (projects.data ?? []).filter(
    (p) =>
      !text ||
      fuzzyMatch(text, p.name) !== null ||
      p.key.toLowerCase().startsWith(text.toLowerCase()),
  );

  const save = async (project: string | null) => {
    setBusy(true);
    try {
      unwrap(
        await (
          await getBackend()
        ).commands.setJiraProject(path, project ? accountId : null, project),
      );
      await qc.invalidateQueries({ queryKey: issueRepoKey(path) });
      await qc.invalidateQueries({ queryKey: issuesKey(path) });
      hide();
      toast.success(project ? t("issues.jiraChosen", { project }) : t("issues.jiraCleared"));
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && hide()}
      locked={busy}
      title={t("issues.jiraTitle")}
      icon={<Settings2 size={18} className="text-accent" />}
      footer={
        <>
          {current && (
            <Button variant="ghost" onClick={() => void save(null)} disabled={busy}>
              {t("issues.jiraClear")}
            </Button>
          )}
          <span className="flex-1" />
          <Button variant="ghost" onClick={hide} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => void save(picked)}
            disabled={
              busy || !picked || (picked === current?.name && accountId === current.accountId)
            }
          >
            {t("issues.jiraUse")}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-fg-2">{t("issues.jiraBody")}</p>
      {accounts.length > 1 && (
        <Field label={t("issues.jiraAccount")}>
          <select
            className={inputClass}
            value={accountId}
            onChange={(e) => {
              setAccountId(Number(e.target.value));
              setPicked(null);
            }}
            disabled={busy}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.login} · {a.host.replace(/^https:\/\//, "")}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label={t("issues.jiraProject")}>
        <input
          className={inputClass}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t("issues.jiraFilter")}
          spellCheck={false}
          disabled={busy}
        />
      </Field>
      <div
        role="listbox"
        aria-label={t("issues.jiraProject")}
        className="h-48 overflow-y-auto rounded-ui bg-bg-1 p-1"
      >
        {projects.isPending ? (
          [0, 1, 2].map((i) => (
            <div key={i} className="mb-1 h-6 animate-pulse rounded-[4px] bg-bg-3" />
          ))
        ) : projects.isError ? (
          <p className="px-2 py-1 text-danger">{errorMessage(projects.error)}</p>
        ) : shown.length === 0 ? (
          <p className="px-2 py-1 text-fg-3">{t("issues.jiraNone")}</p>
        ) : (
          shown.map((p) => (
            <button
              key={p.key}
              role="option"
              aria-selected={picked === p.key}
              onClick={() => setPicked(p.key)}
              onDoubleClick={() => void save(p.key)}
              className={`flex h-7 w-full items-center gap-2 rounded-[4px] px-2 text-left ${
                picked === p.key ? "bg-accent/20 text-fg-0" : "text-fg-1 hover:bg-bg-3"
              }`}
            >
              <span className="w-14 shrink-0 font-mono text-fg-2">{p.key}</span>
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              {picked === p.key && <Check size={13} className="text-accent" />}
            </button>
          ))
        )}
      </div>
    </Dialog>
  );
}
