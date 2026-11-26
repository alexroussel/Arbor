import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { KeyRound } from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog } from "../../components/Dialog";
import { openExternal } from "../../lib/openUrl";

export const useAuthHelp = create<{
  detail: string | null;
  show: (d: string) => void;
  hide: () => void;
}>((set) => ({
  detail: null,
  show: (detail) => set({ detail }),
  hide: () => set({ detail: null }),
}));

const COMMANDS = [
  { key: "https", cmd: "git config --global credential.helper manager" },
  { key: "ssh", cmd: "ssh-add -l" },
  { key: "test", cmd: "git ls-remote origin" },
];

/** Explains an authentication failure: Arbor relies on git's credential helper or SSH agent. */
export function AuthHelpDialog() {
  const { t } = useTranslation();
  const detail = useAuthHelp((s) => s.detail);
  const hide = useAuthHelp((s) => s.hide);
  return (
    <Dialog
      open={detail !== null}
      onOpenChange={(o) => !o && hide()}
      title={t("auth.title")}
      icon={<KeyRound size={18} className="text-warning" />}
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => openExternal("https://git-scm.com/doc/credential-helpers")}
          >
            {t("auth.docs")}
          </Button>
          <Button variant="primary" onClick={hide}>
            {t("auth.close")}
          </Button>
        </>
      }
    >
      <p className="text-fg-1">{t("auth.body")}</p>
      <ul className="mt-3 space-y-2.5">
        {COMMANDS.map((c) => (
          <li key={c.key}>
            <div className="mb-1 text-fg-1">{t(`auth.steps.${c.key}`)}</div>
            <code className="block rounded-ui bg-bg-1 px-2.5 py-1.5 font-mono text-[0.923rem] text-fg-0 select-all">
              {c.cmd}
            </code>
          </li>
        ))}
      </ul>
      {detail && (
        <details className="mt-3.5 text-fg-2">
          <summary className="cursor-default">{t("auth.details")}</summary>
          <pre className="mt-1.5 max-h-32 overflow-auto rounded-ui bg-bg-1 p-2 font-mono text-[0.846rem] whitespace-pre-wrap">
            {detail}
          </pre>
        </details>
      )}
    </Dialog>
  );
}
