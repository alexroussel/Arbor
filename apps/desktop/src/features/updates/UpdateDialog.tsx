import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { Button } from "@arbor/ui";
import { Dialog } from "../../components/Dialog";
import { renderMarkdown } from "../../lib/markdown";
import { useUi } from "../../app/store";
import { checkForUpdates, installUpdate, useUpdates } from "./useUpdates";

/** Offers a newer version found by a check; runs the opt-in check at startup. */
export function UpdateDialog() {
  const { t } = useTranslation();
  const offer = useUpdates((s) => s.offer);
  const installing = useUpdates((s) => s.installing);
  const dismiss = useUpdates((s) => s.dismiss);

  useEffect(() => {
    if (useUi.getState().checkUpdates) void checkForUpdates(true);
  }, []);

  return (
    <Dialog
      open={offer !== null}
      onOpenChange={(open) => !open && dismiss()}
      locked={installing}
      icon={<Download size={18} className="text-accent" />}
      title={t("updates.title", { version: offer?.version ?? "" })}
      footer={
        <>
          <Button variant="ghost" onClick={dismiss} disabled={installing}>
            {t("updates.later")}
          </Button>
          <Button variant="primary" onClick={() => void installUpdate()} disabled={installing}>
            {installing ? t("updates.installing") : t("updates.install")}
          </Button>
        </>
      }
    >
      <p className="text-fg-1">{t("updates.body")}</p>
      {offer?.notes && (
        <div className="mt-3 max-h-64 overflow-auto rounded-ui bg-bg-1 p-3 text-fg-1">
          {renderMarkdown(offer.notes)}
        </div>
      )}
    </Dialog>
  );
}
