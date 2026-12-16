import { useState } from "react";
import { useTranslation } from "react-i18next";
import { GitBranchPlus } from "lucide-react";
import { Button } from "@arbor/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog, Field, inputClass } from "../../components/Dialog";
import { getBackend, unwrap } from "../../ipc";
import { useUi } from "../../app/store";
import { toast } from "../../components/Toaster";
import { joinPath, RECENT_KEY, fixFor, useErrorMessage } from "./useRepoActions";
import { GITIGNORE_TEMPLATES, LICENSES, mitLicense } from "./templates";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function InitDialog({ open, onOpenChange }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const [parent, setParent] = useState("");
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("main");
  const [gitignore, setGitignore] = useState("");
  const [license, setLicense] = useState("");
  const [busy, setBusy] = useState(false);

  const path = parent && name.trim() ? joinPath(parent, name.trim()) : "";
  const canSubmit = !!path && !!branch.trim() && !busy;

  const browse = async () => {
    const folder = await (await getBackend()).commands.pickFolder(t("init.parent"));
    if (folder) setParent(folder);
  };

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    try {
      const repo = unwrap(
        await (
          await getBackend()
        ).commands.initRepository({
          path,
          initialBranch: branch.trim(),
          gitignore: gitignore ? (GITIGNORE_TEMPLATES[gitignore] ?? null) : null,
          license: license === "MIT" ? mitLicense(new Date().getFullYear(), name.trim()) : null,
        }),
      );
      useUi.getState().openRepoInTab(repo);
      void qc.invalidateQueries({ queryKey: RECENT_KEY });
      onOpenChange(false);
      setName("");
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    } finally {
      setBusy(false);
    }
  };

  const selectClass = `${inputClass} appearance-none`;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      locked={busy}
      title={t("init.title")}
      icon={<GitBranchPlus size={18} className="text-accent" />}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("init.cancel")}
          </Button>
          <Button variant="primary" disabled={!canSubmit} onClick={() => void submit()}>
            {t("init.submit")}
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
        <Field label={t("init.parent")}>
          <div className="flex gap-2">
            <input
              value={parent}
              onChange={(e) => setParent(e.target.value)}
              className={`${inputClass} font-mono`}
              spellCheck={false}
            />
            <Button onClick={() => void browse()}>{t("clone.browse")}</Button>
          </div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("init.name")} hint={path || undefined}>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={`${inputClass} font-mono`}
              spellCheck={false}
            />
          </Field>
          <Field label={t("init.branch")}>
            <input
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              className={`${inputClass} font-mono`}
              spellCheck={false}
            />
          </Field>
          <Field label={t("init.gitignore")}>
            <select
              value={gitignore}
              onChange={(e) => setGitignore(e.target.value)}
              className={selectClass}
            >
              <option value="">{t("init.none")}</option>
              {Object.keys(GITIGNORE_TEMPLATES).map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("init.license")}>
            <select
              value={license}
              onChange={(e) => setLicense(e.target.value)}
              className={selectClass}
            >
              <option value="">{t("init.none")}</option>
              {LICENSES.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
