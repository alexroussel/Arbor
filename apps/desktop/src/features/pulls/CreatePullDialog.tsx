import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { GitPullRequestCreateArrow } from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog, Field, inputClass } from "../../components/Dialog";
import { toast } from "../../components/Toaster";
import { getBackend, unwrap, type HostedRepo } from "../../ipc";
import { openExternal } from "../../lib/openUrl";
import { TrackingContext } from "../graph/TrackingBadge";
import { useErrorMessage } from "../welcome/useRepoActions";
import { pullsKey, titleFromBranch, useCreatePull } from "./usePulls";

let seq = 0;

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
  const [title, setTitle] = useState(() => titleFromBranch(initialHead));
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [step, setStep] = useState<"idle" | "pushing" | "creating">("idle");
  const busy = step !== "idle";
  const bases = [...new Set([...remoteBranches.filter((b) => b !== "HEAD"), base])].sort();
  const canSubmit = !!title.trim() && !!head && !!base && head !== base && !busy;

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
      toast.error(errorMessage(e));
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
        <Field label={t("pulls.title")}>
          <input
            className={inputClass}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={busy}
          />
        </Field>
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
              onChange={(e) => setBase(e.target.value)}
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
        {head === base && <p className="mt-2 text-danger">{t("pulls.sameBranch")}</p>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
