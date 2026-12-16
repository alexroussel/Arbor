import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { CircleDot } from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog, Field, inputClass } from "../../components/Dialog";
import { toast } from "../../components/Toaster";
import { getBackend, unwrap, type Issue, type IssueTracker } from "../../ipc";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { issueRef, issuesKey, useCreateIssue } from "./useIssues";

/** Opens an issue on the repository's GitHub or GitLab project. */
export function CreateIssueDialog(props: {
  path: string;
  tracker: IssueTracker | null;
  onBranch: (issue: Issue) => void;
}) {
  const open = useCreateIssue((s) => s.open);
  return open && props.tracker ? <CreateIssueForm {...props} tracker={props.tracker} /> : null;
}

function CreateIssueForm({
  path,
  tracker,
  onBranch,
}: {
  path: string;
  tracker: IssueTracker;
  onBranch: (issue: Issue) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const hide = useCreateIssue((s) => s.hide);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const canSubmit = !!title.trim() && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    try {
      const issue = unwrap(
        await (await getBackend()).commands.createIssue(path, title.trim(), body),
      );
      await qc.invalidateQueries({ queryKey: issuesKey(path) });
      hide();
      toast.success(t("issues.created", { ref: issueRef(issue.key) }), {
        label: t("issues.branchShort"),
        run: () => onBranch(issue),
      });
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
      title={t("issues.createTitle", { repo: tracker.name })}
      icon={<CircleDot size={18} className="text-success" />}
      footer={
        <>
          <Button variant="ghost" onClick={hide} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!canSubmit}>
            {busy ? t("issues.creating") : t("issues.create")}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t("issues.title")}>
          <input
            className={inputClass}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            autoFocus
            disabled={busy}
          />
        </Field>
        <Field label={t("issues.description")}>
          <textarea
            className={`${inputClass} h-28 resize-y py-1.5`}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t("issues.descriptionHint")}
            disabled={busy}
          />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
