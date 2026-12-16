import { useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Upload } from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog, Field, inputClass } from "../../components/Dialog";
import { toast } from "../../components/Toaster";
import { getBackend, unwrap, type GeneratedKey } from "../../ipc";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { signingKeysKey } from "./useSigning";
import { defaultKeyTitle, useAddSshKey } from "../integrations/AddSshKeyPanel";
import { PROVIDER_NAMES, useAccounts } from "../integrations/useAccounts";

export const useSshKeyDialog = create<{
  open: boolean;
  /** Called with the public key file once generated. */
  onDone: ((path: string) => void) | null;
  show: (onDone?: (path: string) => void) => void;
  hide: () => void;
}>((set) => ({
  open: false,
  onDone: null,
  show: (onDone) => set({ open: true, onDone: onDone ?? null }),
  hide: () => set({ open: false, onDone: null }),
}));

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** Generates an Ed25519 SSH key in `~/.ssh` and shows the public key to copy. */
export function SshKeyDialog() {
  const open = useSshKeyDialog((s) => s.open);
  return open ? <SshKeyForm /> : null;
}

function SshKeyForm() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorMessage = useErrorMessage();
  const { onDone, hide } = useSshKeyDialog();
  const [name, setName] = useState("id_ed25519");
  const [comment, setComment] = useState("");
  const [pass, setPass] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<GeneratedKey | null>(null);
  const error = !NAME.test(name)
    ? t("sshKey.badName")
    : pass !== confirm
      ? t("sshKey.mismatch")
      : null;

  const generate = async () => {
    if (error || busy) return;
    setBusy(true);
    try {
      const key = unwrap(
        await (await getBackend()).commands.generateSshKey(name, comment.trim(), pass),
      );
      setDone(key);
      await qc.invalidateQueries({ queryKey: signingKeysKey });
      onDone?.(key.path);
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
    }
    setBusy(false);
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && hide()}
      locked={busy}
      title={t("sshKey.title")}
      icon={<KeyRound size={18} className="text-fg-2" />}
      footer={
        done ? (
          <Button variant="primary" onClick={hide}>
            {t("sshKey.close")}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={hide} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" disabled={!!error || busy} onClick={() => void generate()}>
              {t("sshKey.generate")}
            </Button>
          </>
        )
      }
    >
      {done ? (
        <div>
          <p className="mb-2 text-fg-1">{t("sshKey.done", { path: done.path })}</p>
          <div className="flex items-start gap-2 rounded-ui bg-bg-1 p-2.5">
            <code className="min-w-0 flex-1 font-mono text-[0.846rem] break-all text-fg-0 select-all">
              {done.publicKey}
            </code>
            <button
              className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
              aria-label={t("sshKey.copy")}
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(done.publicKey)
                  .then(() => toast.success(t("commit.copied")))
              }
            >
              <Copy size={14} />
            </button>
          </div>
          <p className="mt-2 text-[0.923rem] text-fg-2">{t("sshKey.next")}</p>
          <SendToAccounts keyPath={done.path} />
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void generate();
          }}
        >
          <Field label={t("sshKey.name")} hint={`~/.ssh/${name}`}>
            <input
              className={`${inputClass} font-mono`}
              value={name}
              spellCheck={false}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label={t("sshKey.comment")}>
            <input
              className={inputClass}
              value={comment}
              placeholder="you@example.com"
              onChange={(e) => setComment(e.target.value)}
            />
          </Field>
          <Field label={t("sshKey.passphrase")} hint={t("sshKey.passphraseHint")}>
            <input
              type="password"
              autoComplete="new-password"
              className={inputClass}
              value={pass}
              onChange={(e) => setPass(e.target.value)}
            />
          </Field>
          <Field label={t("sshKey.confirm")} hint={error ?? undefined}>
            <input
              type="password"
              autoComplete="new-password"
              className={inputClass}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </Field>
          <button type="submit" hidden />
        </form>
      )}
    </Dialog>
  );
}

/** One-click upload of a new key to the connected accounts that accept SSH keys. */
function SendToAccounts({ keyPath }: { keyPath: string }) {
  const { t } = useTranslation();
  const { accounts } = useAccounts();
  const add = useAddSshKey();
  const [sent, setSent] = useState<number[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const usable = accounts.filter((a) => a.kind !== "azureDevops" && a.kind !== "jira");
  if (usable.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {usable.map((a) => (
        <Button
          key={a.id}
          disabled={busy !== null || sent.includes(a.id)}
          onClick={async () => {
            setBusy(a.id);
            if (await add(a, keyPath, defaultKeyTitle(keyPath))) setSent((s) => [...s, a.id]);
            setBusy(null);
          }}
        >
          {sent.includes(a.id) ? <Check size={13} /> : <Upload size={13} />}
          {t("sshKey.addTo", { login: a.login, provider: PROVIDER_NAMES[a.kind] })}
        </Button>
      ))}
    </div>
  );
}
