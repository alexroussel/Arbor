import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Scale } from "lucide-react";
import { create } from "zustand";
import { Dialog } from "../../components/Dialog";

const HEADER = "Third-party software in Arbor";

export const useLicenses = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

/** Reads the list written at build time by `scripts/licenses.mjs`; null when it is missing. */
async function loadLicenses(): Promise<string | null> {
  try {
    const response = await fetch("/third-party-licenses.txt");
    const text = response.ok ? await response.text() : "";
    // A dev server answers a missing file with the app's page.
    return text.startsWith(HEADER) ? text : null;
  } catch {
    return null;
  }
}

/** Help > Third-party licenses: the software Arbor ships and the license of each. */
export function LicensesDialog() {
  const { t } = useTranslation();
  const open = useLicenses((s) => s.open);
  const setOpen = useLicenses((s) => s.setOpen);
  const [text, setText] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (!open || text !== undefined) return;
    let cancelled = false;
    void loadLicenses().then((loaded) => {
      if (!cancelled) setText(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [open, text]);

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      icon={<Scale size={18} className="text-accent" />}
      title={t("licenses.title")}
    >
      {text === undefined ? (
        <div className="h-40 animate-pulse rounded-md bg-bg-3" aria-busy="true" />
      ) : text === null ? (
        <p className="text-fg-1">{t("licenses.missing")}</p>
      ) : (
        <pre
          tabIndex={0}
          aria-label={t("licenses.title")}
          className="max-h-[28rem] overflow-auto rounded-md bg-bg-1 p-3 font-mono text-[0.846rem] whitespace-pre-wrap text-fg-1 [overflow-wrap:anywhere]"
        >
          {text}
        </pre>
      )}
    </Dialog>
  );
}
