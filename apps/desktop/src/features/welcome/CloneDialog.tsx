import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog, Field, inputClass } from "../../components/Dialog";
import { getBackend, unwrap } from "../../ipc";
import { useUi } from "../../app/store";
import { toast } from "../../components/Toaster";
import { joinPath, repoNameFromUrl, fixFor, useErrorMessage } from "./useRepoActions";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RECENT_KEY } from "./useRepoActions";
import { RemoteRepoPicker } from "../integrations/RemoteRepoPicker";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Fills the URL, e.g. from an `arbor://clone` link. */
  initialUrl?: string;
}

export function CloneDialog({ open, onOpenChange, initialUrl = "" }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const [url, setUrl] = useState(initialUrl);
  const [parent, setParent] = useState("");
  const [customName, setCustomName] = useState<string | null>(null);
  const [shallow, setShallow] = useState(false);
  const [depth, setDepth] = useState(1);
  const [running, setRunning] = useState<string | null>(null);
  const op = useUi((s) => s.op);
  const urlRef = useRef<HTMLInputElement>(null);

  // The folder name follows the URL until the user edits it.
  const name = customName ?? repoNameFromUrl(url);

  const destination = parent && name ? joinPath(parent, name) : "";
  // Checked as the user types, so a folder in use is flagged before Clone is clicked.
  const free = useQuery({
    queryKey: ["clone-destination-free", destination],
    queryFn: async () =>
      unwrap(await (await getBackend()).commands.cloneDestinationFree(destination)),
    enabled: !!destination && !running,
  });
  const taken = free.data === false;
  const canSubmit = !!url.trim() && !!destination && !running && !taken;
  const progress = running && op?.opId === running ? op : null;

  const browse = async () => {
    const folder = await (await getBackend()).commands.pickFolder(t("clone.parent"));
    if (folder) setParent(folder);
  };

  const submit = async () => {
    if (!canSubmit) return;
    const opId = `clone-${Date.now().toString(36)}`;
    setRunning(opId);
    try {
      const repo = unwrap(
        await (
          await getBackend()
        ).commands.cloneRepository({
          opId,
          url: url.trim(),
          destination,
          depth: shallow ? depth : null,
        }),
      );
      useUi.getState().openRepoInTab(repo);
      void qc.invalidateQueries({ queryKey: RECENT_KEY });
      onOpenChange(false);
      setUrl("");
      setCustomName(null);
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    } finally {
      setRunning(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      locked={!!running}
      title={t("clone.title")}
      icon={<Download size={18} className="text-accent" />}
      footer={
        running ? (
          <Button
            variant="ghost"
            onClick={() => void getBackend().then((b) => b.commands.cancelOperation(running))}
          >
            {t("clone.cancel")}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              {t("clone.cancel")}
            </Button>
            <Button variant="primary" disabled={!canSubmit} onClick={() => void submit()}>
              {t("clone.submit")}
            </Button>
          </>
        )
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <RemoteRepoPicker
          disabled={!!running}
          onPick={(picked) => {
            setUrl(picked);
            setCustomName(null);
          }}
        />
        <Field label={t("clone.url")}>
          <input
            ref={urlRef}
            autoFocus
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={t("clone.urlPlaceholder")}
            className={`${inputClass} font-mono`}
            spellCheck={false}
            disabled={!!running}
          />
        </Field>
        <Field label={t("clone.parent")}>
          <div className="flex gap-2">
            <input
              value={parent}
              onChange={(e) => setParent(e.target.value)}
              className={`${inputClass} font-mono`}
              disabled={!!running}
              spellCheck={false}
            />
            <Button onClick={() => void browse()} disabled={!!running}>
              {t("clone.browse")}
            </Button>
          </div>
        </Field>
        <Field
          label={t("clone.folderName")}
          wrapHint={taken}
          hint={
            taken ? (
              <span className="text-warning">{t("clone.folderTaken", { path: destination })}</span>
            ) : destination ? (
              t("clone.willCreate", { path: destination })
            ) : undefined
          }
        >
          <input
            value={name}
            onChange={(e) => setCustomName(e.target.value)}
            className={`${inputClass} font-mono`}
            disabled={!!running}
            spellCheck={false}
          />
        </Field>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-fg-1">
            <input
              type="checkbox"
              checked={shallow}
              onChange={(e) => setShallow(e.target.checked)}
              disabled={!!running}
              className="accent-[var(--accent)]"
            />
            {t("clone.shallow")}
          </label>
          {shallow && (
            <label className="flex items-center gap-2 text-fg-2">
              {t("clone.depth")}
              <input
                type="number"
                min={1}
                value={depth}
                onChange={(e) => setDepth(Math.max(1, Number(e.target.value) || 1))}
                className={`${inputClass} w-20`}
                disabled={!!running}
              />
            </label>
          )}
        </div>
        {running && (
          <div className="mt-4 rounded-ui bg-bg-1 p-3" aria-live="polite">
            <div className="mb-2 flex justify-between text-[0.923rem]">
              <span className="text-fg-1">{progress?.phase ?? t("clone.inProgress")}</span>
              <span className="font-mono text-fg-2">
                {progress?.percent != null ? `${progress.percent}%` : ""}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-bg-3">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-200"
                style={{ width: `${progress?.percent ?? 5}%` }}
              />
            </div>
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
