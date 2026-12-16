import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot } from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog, Field, inputClass } from "../../components/Dialog";
import { toast } from "../../components/Toaster";
import { getBackend, unwrap, type AgentCli, type Issue } from "../../ipc";
import { isValidRefName } from "../../lib/refName";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { branchNameForIssue, issueLinksKey, issueRef } from "../issues/useIssues";
import { worktreesKey } from "../repo/useRepoData";
import { branchForTitle, issuePrompt } from "./launch";
import { AgentLaunchError, startAgent } from "./start";
import { useAgentsUi } from "./store";
import { agentSessionsKey, useAgentClis } from "./useAgents";

const setupKey = (repo: string) => `agents.setup:${repo}`;

/** "New agent session": a worktree on a new branch, then the agent in a terminal tab. */
export function NewAgentDialog({
  path,
  currentBranch,
}: {
  path: string;
  currentBranch: string | null;
}) {
  const dialog = useAgentsUi((s) => s.dialog[path]);
  const clis = useAgentClis(!!dialog);
  const setup = useQuery({
    queryKey: ["setting", setupKey(path)],
    queryFn: async () => unwrap(await (await getBackend()).commands.getSetting(setupKey(path))),
    enabled: !!dialog,
    staleTime: Infinity,
  });
  if (!dialog || !clis.data || setup.isPending) return null;
  return (
    <NewAgentForm
      key={dialog.issue?.key ?? ""}
      path={path}
      issue={dialog.issue}
      base={currentBranch ?? "HEAD"}
      clis={clis.data}
      setup={setup.data ?? ""}
    />
  );
}

function NewAgentForm({
  path,
  issue,
  base: initialBase,
  clis,
  setup: initialSetup,
}: {
  path: string;
  issue: Issue | null;
  base: string;
  clis: AgentCli[];
  setup: string;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const close = () => useAgentsUi.getState().closeDialog(path);
  const [title, setTitle] = useState(issue?.title ?? "");
  const [branch, setBranch] = useState<string | null>(null);
  const [base, setBase] = useState(initialBase);
  const [agent, setAgent] = useState(clis[0]?.id ?? "");
  const [prompt, setPrompt] = useState(issue ? issuePrompt(issue) : "");
  const [setup, setSetup] = useState(initialSetup);
  const [hooks, setHooks] = useState(false);
  const [busy, setBusy] = useState(false);
  const cli = clis.find((c) => c.id === agent);
  // The branch follows the title until the user types one.
  const autoBranch = issue
    ? branchNameForIssue(issue.key, issue.title, "agent/")
    : branchForTitle(title);
  const name = branch ?? autoBranch;
  const branchError = name && !isValidRefName(name) ? t("refs.invalidName") : null;
  const canSubmit = !!title.trim() && !!name && !branchError && !!cli && !!base.trim() && !busy;

  const submit = async () => {
    if (!canSubmit || !cli) return;
    setBusy(true);
    const { commands } = await getBackend();
    try {
      const session = unwrap(
        await commands.createAgentSession(path, {
          title: title.trim(),
          branch: name,
          base: base.trim(),
          agent: cli.id,
          statusHooks: hooks && cli.statusHooks,
          issue: issue?.key ?? null,
        }),
      );
      if (issue) {
        await commands.linkIssue(path, name, issue.key);
        void qc.invalidateQueries({ queryKey: issueLinksKey(path) });
      }
      if (setup !== initialSetup) await commands.setSetting(setupKey(path), setup);
      qc.setQueryData(["setting", setupKey(path)], setup);
      void qc.invalidateQueries({ queryKey: agentSessionsKey(path) });
      void qc.invalidateQueries({ queryKey: worktreesKey(path) });
      void qc.invalidateQueries({ queryKey: ["graph", path] });
      close();
      try {
        await startAgent(path, session, { setup, prompt, resume: false });
        toast.success(t("agents.started", { title: session.title }));
      } catch (e) {
        toast.error(
          e instanceof AgentLaunchError
            ? t("agents.cannotType", { program: e.message })
            : errorMessage(e),
        );
      }
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      locked={busy}
      title={issue ? t("agents.newFromIssue", { ref: issueRef(issue.key) }) : t("agents.newTitle")}
      icon={<Bot size={18} className="text-accent" />}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!canSubmit}>
            {busy ? t("agents.creating") : t("agents.create")}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        data-testid="new-agent-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t("agents.title")}>
          <input
            className={inputClass}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("agents.titleHint")}
            autoFocus
            disabled={busy}
          />
        </Field>
        <div className="flex gap-2">
          <div className="min-w-0 flex-[3]">
            <Field label={t("agents.branch")}>
              <input
                className={inputClass}
                value={name}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="agent/my-change"
                spellCheck={false}
                disabled={busy}
              />
            </Field>
          </div>
          <div className="min-w-0 flex-[2]">
            <Field label={t("agents.base")}>
              <input
                className={inputClass}
                value={base}
                onChange={(e) => setBase(e.target.value)}
                spellCheck={false}
                disabled={busy}
              />
            </Field>
          </div>
        </div>
        {branchError && <p className="-mt-2 text-danger">{branchError}</p>}
        <Field label={t("agents.agent")}>
          {clis.length === 0 ? (
            <p className="text-fg-2">{t("agents.noCli")}</p>
          ) : (
            <select
              className={inputClass}
              value={agent}
              onChange={(e) => setAgent(e.target.value)}
              disabled={busy}
            >
              {clis.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t("agents.prompt")}>
          <textarea
            className={`${inputClass} h-16 resize-y py-1.5`}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={t("agents.promptHint")}
            disabled={busy}
          />
        </Field>
        <Field label={t("agents.setup")}>
          <textarea
            className={`${inputClass} h-16 resize-y py-1.5 font-mono`}
            value={setup}
            onChange={(e) => setSetup(e.target.value)}
            placeholder={t("agents.setupHint")}
            spellCheck={false}
            disabled={busy}
          />
        </Field>
        {cli?.statusHooks && (
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={hooks}
              onChange={(e) => setHooks(e.target.checked)}
              disabled={busy}
            />
            <span>
              {t("agents.hooks", { agent: cli.name })}
              <span className="block text-fg-2">{t("agents.hooksHint")}</span>
            </span>
          </label>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
