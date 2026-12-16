import { useState } from "react";
import { useTranslation } from "react-i18next";
import { GitBranchPlus } from "lucide-react";
import { isValidRefName } from "../../lib/refName";

/**
 * The faint "+ Branch" pill shown in the Branch/Tag column of a hovered row, and the inline
 * field it turns into. Enter creates the branch at that commit; Escape or leaving cancels.
 */
export function GhostBranch({
  editing,
  onEdit,
  onCancel,
  onCreate,
  rowHeight,
}: {
  editing: boolean;
  onEdit: () => void;
  onCancel: () => void;
  /** Resolves `true` once the branch exists. */
  onCreate: (name: string) => Promise<boolean>;
  rowHeight: number;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const height = Math.min(20, rowHeight - 6);

  if (!editing)
    return (
      <button
        className="flex shrink-0 items-center gap-1 rounded-[4px] border border-dashed border-[var(--border-strong)] px-1.5 text-[0.846rem] text-fg-2 hover:border-accent hover:text-accent"
        style={{ height }}
        onClick={(e) => {
          e.stopPropagation();
          onEdit();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        // A pointer shortcut inside a list option; the keyboard creates branches from the
        // commit menu (Shift+F10) or the toolbar.
        tabIndex={-1}
        aria-label={t("graph.ghostBranch")}
        title={t("graph.ghostBranch")}
      >
        <GitBranchPlus size={12} />
        {t("graph.ghostLabel")}
      </button>
    );

  const trimmed = name.trim();
  const invalid = trimmed !== "" && !isValidRefName(trimmed);
  const submit = async () => {
    if (!trimmed || invalid || busy) return;
    setBusy(true);
    const ok = await onCreate(trimmed);
    setBusy(false);
    if (ok) onCancel();
  };
  return (
    <input
      autoFocus
      value={name}
      disabled={busy}
      onChange={(e) => setName(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // The graph handles arrows and Home/End itself: keep typing keys here.
        e.stopPropagation();
        if (e.key === "Enter") void submit();
        if (e.key === "Escape") onCancel();
      }}
      onBlur={() => !busy && onCancel()}
      placeholder={t("graph.ghostPlaceholder")}
      aria-label={t("refs.branchName")}
      aria-invalid={invalid || undefined}
      title={invalid ? t("refs.invalidName") : t("graph.ghostHint")}
      className={`min-w-0 flex-1 rounded-[4px] bg-bg-2 px-1.5 text-[0.846rem] text-fg-0 outline-none ring-1 placeholder:text-fg-3 ${
        invalid ? "ring-danger" : "ring-accent"
      }`}
      style={{ height }}
    />
  );
}
