import { useTranslation } from "react-i18next";
import { Loader2, Sparkles } from "lucide-react";
import { Tip } from "../../components/Tip";

/** Small "Write with AI" button that turns into "Stop" while the model writes. */
export function AiWriteButton({
  running,
  onRun,
  onStop,
  hint,
  label,
  disabled = false,
  className = "",
  testId,
}: {
  running: boolean;
  onRun: () => void;
  onStop: () => void;
  hint: string;
  label?: string;
  disabled?: boolean;
  className?: string;
  testId?: string;
}) {
  const { t } = useTranslation();
  const base = `flex items-center gap-1 rounded-ui px-1.5 font-normal normal-case tracking-normal hover:bg-bg-3 ${className}`;
  if (running)
    return (
      <button type="button" onClick={onStop} className={`${base} text-accent`}>
        <Loader2 size={12} className="animate-spin" />
        {t("ai.commitStop")}
      </button>
    );
  return (
    <Tip label={hint} side="top">
      <button
        type="button"
        onClick={onRun}
        disabled={disabled}
        data-testid={testId}
        className={`${base} text-fg-1 hover:text-fg-0 disabled:pointer-events-none disabled:opacity-40`}
      >
        <Sparkles size={12} />
        {label ?? t("ai.commitWrite")}
      </button>
    </Tip>
  );
}
