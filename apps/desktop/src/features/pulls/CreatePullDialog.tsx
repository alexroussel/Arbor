import { useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { GitPullRequestCreateArrow } from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog, Field, inputClass } from "../../components/Dialog";
import { toast } from "../../components/Toaster";
import { getBackend, unwrap, type HostedRepo, type PullRequest } from "../../ipc";
import { openExternal } from "../../lib/openUrl";
import { TrackingContext } from "../graph/TrackingBadge";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { pullsKey, titleFromBranch, useCreatePull, usePullState } from "./usePulls";
import { issueKeyOfBranch, issueRef, useIssues } from "../issues/useIssues";
import { AiWriteButton } from "../ai/AiWriteButton";
import { readCommitMessage } from "../ai/commitMessage";
import { useAiWriter } from "../ai/useAiWriter";

let seq = 0;
const NO_PULLS: PullRequest[] = [];

/** Opens a pull request on GitHub, pushing the branch first when the remote lacks it. */
export function CreatePullDialog(props: {
  path: string;
  hosted: HostedRepo | null;
  localBranches: string[];
  /** Branch names on the hosted remote, without the remote prefix. */
  remoteBranches: string[];
}) {
  const open = useCreatePull((s) => s.open);
  return open && props.hosted ? <CreatePullForm {...props} hosted={props.hosted} /> : null;
}

function defaultBase(remoteBranches: string[], head: string) {
  return (
    ["main", "master", "develop", "trunk"].find((b) => b !== head && remoteBranches.includes(b)) ??
    remoteBranches.find((b) => b !== head && b !== "HEAD") ??
    "main"
  );
}

function CreatePullForm({
  path,
  hosted,
  localBranches,
  remoteBranches,
}: {
  path: string;
  hosted: HostedRepo;
  localBranches: string[];
  remoteBranches: string[];
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const tracking = useContext(TrackingContext);
  const { head: initialHead, base: initialBase, hide } = useCreatePull();
  const [head, setHead] = useState(initialHead);
  const [base, setBase] = useState(initialBase ?? defaultBase(remoteBranches, initialHead));
  // The user picked a base (or the drop target did): stop proposing one.
  const [baseChosen, setBaseChosen] = useState(initialBase != null);
  const allPulls = usePullState((s) => s.byPath[path]?.pulls ?? NO_PULLS);
  const openPulls = allPulls.filter((p) => p.state === "open" && !p.headFork);
  const stackedOn = openPulls.find((p) => p.headBranch === base && p.headBranch !== head) ?? null;

  // A branch built on another pull request's branch targets it: the new one is stacked.
  const pullHeads = openPulls.map((p) => p.headBranch).join("\n");
  const remoteList = remoteBranches.join("\n");
  useEffect(() => {
    if (baseChosen || !head) return;
    let live = true;
    const remotes = remoteList.split("\n");
    const fallback = defaultBase(remotes, head);
    const names = [fallback, ...pullHeads.split("\n")].filter(
      (b, i, all) => b && b !== head && remotes.includes(b) && all.indexOf(b) === i,
    );
    const prefix = `refs/remotes/${hosted.remote}/`;
    void (async () => {
      const r = await (
        await getBackend()
      ).commands.nearestPullBase(
        path,
        head,
        names.map((b) => prefix + b),
      );
      if (!live) return;
      setBase(r.status === "ok" && r.data ? r.data.slice(prefix.length) : fallback);
    })();
    return () => {
      live = false;
    };
  }, [head, baseChosen, pullHeads, remoteList, hosted.remote, path]);
  const [title, setTitle] = useState(() => titleFromBranch(initialHead));
  // Until edited, the description closes the issue the branch was started for.
  const [typed, setTyped] = useState<string | null>(null);
  const iss = useIssues(path);
  // Only the repository's own issues close with the pull request (not a Jira project).
  const own = iss.tracker?.kind === "github" && iss.tracker.accountId === hosted.accountId;
  const issueKey = own ? issueKeyOfBranch(head, iss.links) : null;
  const closes =
    issueKey !== null &&
    (iss.links.some(([b]) => b === head) || iss.issues.some((i) => i.key === issueKey));
  const body = typed ?? (closes && issueKey ? `Closes ${issueRef(issueKey)}` : "");
  const setBody = (v: string) => setTyped(v);
  const writer = useAiWriter("pullRequest");
  const writeWithAi = async () => {
    const before = { title, body };
    const closing = closes && issueKey ? `Closes ${issueRef(issueKey)}` : "";
    const withClosing = (text: string) =>
      closing && !text.includes(closing) ? `${text}\n\n${closing}` : text;
    const answer = await writer.run(
      path,
      { kind: "pullRequest", base: `${hosted.remote}/${base}`, head },
      (text) => {
        const m = readCommitMessage(text);
        if (!m.summary) return;
        setTitle(m.summary);
        setBody(m.description);
      },
    );
    setTitle(answer?.title || before.title);
    setBody(answer ? withClosing(answer.text) : before.body);
  };
  const [draft, setDraft] = useState(false);
  const [step, setStep] = useState<"idle" | "pushing" | "creating">("idle");
  const busy = step !== "idle";
  const bases = [...new Set([...remoteBranches.filter((b) => b !== "HEAD"), base])].sort();
  const canSubmit = !!title.trim() && !!head && !!base && head !== base && !busy && !writer.running;

  const submit = async () => {
    if (!canSubmit) return;
    const c = (await getBackend()).commands;
    const tr = tracking.get(head);
    const prefix = `${hosted.remote}/`;
    const onRemote = tr && !tr.gone && tr.upstream.startsWith(prefix);
    try {
      // GitHub opens pull requests between branches it has: push what it lacks first.
      if (!onRemote || (tr?.ahead ?? 0) > 0) {
        setStep("pushing");
        unwrap(
          await c.push(`push-pr-${Date.now().toString(36)}-${seq++}`, path, {
            branch: head,
            remote: hosted.remote,
            setUpstream: !tr || tr.gone,
            force: false,
          }),
        );
        void qc.invalidateQueries({ queryKey: ["graph", path] });
      }
      setStep("creating");
      const remoteHead = onRemote && tr ? tr.upstream.slice(prefix.length) : head;
      const created = unwrap(
        await c.createPullRequest(path, { head: remoteHead, base, title, body, draft }),
      );
      void qc.invalidateQueries({ queryKey: pullsKey(path) });
      hide();
      toast.success(t("pulls.created", { number: created.number }), {
        label: t("pulls.openOnSite"),
        run: () => void openExternal(created.url),
      });
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
      setStep("idle");
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && hide()}
      locked={busy}
      title={t("pulls.createTitle", { repo: `${hosted.owner}/${hosted.name}` })}
      icon={<GitPullRequestCreateArrow size={18} className="text-accent" />}
      footer={
        <>
          <Button variant="ghost" onClick={hide} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={!canSubmit} onClick={() => void submit()}>
            {step === "pushing"
              ? t("pulls.pushing")
              : step === "creating"
                ? t("pulls.creating")
                : draft
                  ? t("pulls.createDraft")
                  : t("pulls.create")}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="relative">
          {writer.available && (
            <AiWriteButton
              running={writer.running}
              onRun={() => void writeWithAi()}
              onStop={writer.stop}
              disabled={busy || !head || !base || head === base}
              hint={t("ai.writeHint", { model: writer.model })}
              className="absolute right-0 top-0 text-[0.923rem]"
              testId="ai-write-pull"
            />
          )}
          <Field label={t("pulls.title")}>
            <input
              className={inputClass}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={busy}
              readOnly={writer.running}
            />
          </Field>
        </div>
        <div className="mb-3 grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block text-[0.923rem] text-fg-1">{t("pulls.from")}</span>
            <select
              className={`${inputClass} font-mono`}
              value={head}
              onChange={(e) => setHead(e.target.value)}
              disabled={busy}
            >
              {[...new Set([head, ...localBranches])].map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-[0.923rem] text-fg-1">
              {t("pulls.into", { remote: hosted.remote })}
            </span>
            <select
              className={`${inputClass} font-mono`}
              value={base}
              onChange={(e) => {
                setBaseChosen(true);
                setBase(e.target.value);
              }}
              disabled={busy}
            >
              {bases.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </label>
        </div>
        <Field label={t("pulls.description")}>
          <textarea
            className={`${inputClass} h-28 resize-y py-1.5`}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            readOnly={writer.running}
            placeholder={t("pulls.descriptionHint")}
            disabled={busy}
          />
        </Field>
        <label className="flex items-center gap-2 text-fg-1">
          <input
            type="checkbox"
            checked={draft}
            onChange={(e) => setDraft(e.target.checked)}
            disabled={busy}
            className="accent-[var(--accent)]"
          />
          {t("pulls.draft")}
        </label>
        {stackedOn && (
          <p className="text-fg-2">
            {t("pulls.stackedOnHint", { number: stackedOn.number, title: stackedOn.title })}
          </p>
        )}
        {head === base && <p className="mt-2 text-danger">{t("pulls.sameBranch")}</p>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
