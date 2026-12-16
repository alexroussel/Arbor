import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, KeyRound, Plus } from "lucide-react";
import { Button } from "@arbor/ui";
import { Field, inputClass } from "../../components/Dialog";
import { toast } from "../../components/Toaster";
import { APP_NAME } from "../../app/brand";
import { getBackend, unwrap, type Account } from "../../ipc";
import { signingKeysKey } from "../signing/useSigning";
import { useSshKeyDialog } from "../signing/SshKeyDialog";
import { fixFor, useErrorMessage } from "../welcome/useRepoActions";
import { PROVIDER_NAMES } from "./useAccounts";

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Sends one of the user's SSH public keys to an account; true when it was added. */
export function useAddSshKey() {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  return async (account: Account, keyPath: string, title: string) => {
    try {
      unwrap(await (await getBackend()).commands.hostingAddSshKey(account.id, keyPath, title));
      toast.success(
        t("integrations.keyAdded", {
          key: fileName(keyPath),
          provider: PROVIDER_NAMES[account.kind],
        }),
      );
      return true;
    } catch (e) {
      toast.error(errorMessage(e), fixFor(e));
      return false;
    }
  };
}

export const defaultKeyTitle = (keyPath: string) =>
  `${APP_NAME} · ${fileName(keyPath).replace(/\.pub$/, "")}`;

/** Preferences > Integrations > Add an SSH key to an account. */
export function AddSshKeyPanel({ account, onBack }: { account: Account; onBack: () => void }) {
  const { t } = useTranslation();
  const add = useAddSshKey();
  const keys = useQuery({
    queryKey: signingKeysKey,
    queryFn: async () => unwrap(await (await getBackend()).commands.signingKeys()),
  });
  const ssh = (keys.data ?? []).filter((k) => k.format === "ssh");
  const [chosen, setChosen] = useState<string | null>(null);
  const keyPath = chosen ?? ssh[0]?.id ?? null;
  const [title, setTitle] = useState<string | null>(null);
  const shownTitle = title ?? (keyPath ? defaultKeyTitle(keyPath) : "");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!keyPath || !shownTitle.trim() || busy) return;
    setBusy(true);
    if (await add(account, keyPath, shownTitle)) onBack();
    setBusy(false);
  };

  return (
    <form
      className="pt-1"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <button
        type="button"
        onClick={onBack}
        className="mb-3 flex items-center gap-1.5 text-fg-2 hover:text-fg-0"
      >
        <ArrowLeft size={13} /> {t("integrations.back")}
      </button>
      <h3 className="mb-1 font-medium text-fg-0">
        {t("integrations.addKeyTo", {
          login: account.login,
          provider: PROVIDER_NAMES[account.kind],
        })}
      </h3>
      <p className="mb-3 text-fg-2">{t("integrations.addKeyHint")}</p>
      {keys.isPending ? (
        <div className="mb-3 h-16 animate-pulse rounded-ui bg-bg-1" />
      ) : ssh.length === 0 ? (
        <p className="mb-3 text-fg-2">{t("integrations.noKeys")}</p>
      ) : (
        <div className="mb-3 space-y-1" role="radiogroup" aria-label={t("integrations.keys")}>
          {ssh.map((k) => (
            <label
              key={k.id}
              className="flex h-9 items-center gap-2.5 rounded-ui bg-bg-1 px-3 hover:bg-bg-3"
            >
              <input
                type="radio"
                name="ssh-key"
                checked={keyPath === k.id}
                onChange={() => {
                  setChosen(k.id);
                  setTitle(null);
                }}
                className="accent-[var(--accent)]"
              />
              <KeyRound size={13} className="text-fg-3" />
              <span className="min-w-0 flex-1 truncate font-mono text-[0.885rem]">{k.label}</span>
            </label>
          ))}
        </div>
      )}
      <Button
        type="button"
        variant="ghost"
        className="mb-3"
        onClick={() => useSshKeyDialog.getState().show((path) => setChosen(path))}
      >
        <Plus size={13} /> {t("sshKey.generate")}
      </Button>
      {keyPath && (
        <Field label={t("integrations.keyTitle")}>
          <input
            className={inputClass}
            value={shownTitle}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
      )}
      <Button variant="primary" type="submit" disabled={!keyPath || !shownTitle.trim() || busy}>
        {t("integrations.addKey")}
      </Button>
    </form>
  );
}
