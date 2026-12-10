import { useTranslation } from "react-i18next";
import { Download, HardDriveDownload } from "lucide-react";
import { Button } from "@arbor/ui";

/** Shown while some files stored in Git LFS are only pointers in the working tree. */
export function LfsBanner({ missing, onPull }: { missing: number; onPull: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="lfs-banner"
      className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] bg-bg-2 px-3 py-1.5"
    >
      <HardDriveDownload size={15} className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 truncate text-fg-1">
        {t("lfs.missing", { count: missing })}
      </span>
      <Button variant="secondary" onClick={onPull}>
        <Download size={13} /> {t("lfs.pull")}
      </Button>
    </div>
  );
}
