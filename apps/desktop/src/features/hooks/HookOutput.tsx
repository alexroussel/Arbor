import { useTranslation } from "react-i18next";
import { Copy, TerminalSquare, X } from "lucide-react";
import { toast } from "../../components/Toaster";
import { useHookOutput } from "./store";

/** The output of the last hooks run in `repo`, as a dismissible panel. */
export function HookOutput({ repo }: { repo: string }) {
  const { t } = useTranslation();
  const report = useHookOutput((s) => s.reports[repo]);
  const clear = useHookOutput((s) => s.clear);
  if (!report) return null;
  return (
    <section
      aria-label={t("hooks.title")}
      data-testid="hook-output"
      className={`mx-2 mb-2 overflow-hidden rounded-ui ring-1 ${
        report.failed
          ? "bg-[color-mix(in_oklab,var(--danger)_10%,var(--bg-2))] ring-[color-mix(in_oklab,var(--danger)_45%,transparent)]"
          : "bg-bg-2 ring-line"
      }`}
    >
      <header className="flex h-7 items-center gap-1.5 pr-1 pl-2 text-[0.923rem]">
        <TerminalSquare size={13} className={report.failed ? "text-danger" : "text-fg-2"} />
        <span className="min-w-0 flex-1 truncate font-medium">
          {t(report.failed ? `hooks.failed.${report.op}` : `hooks.ran.${report.op}`)}
        </span>
        <button
          className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
          aria-label={t("hooks.copy")}
          onClick={() =>
            void navigator.clipboard
              ?.writeText(report.output)
              .then(() => toast.success(t("commit.copied")))
          }
        >
          <Copy size={12} />
        </button>
        <button
          className="rounded-[4px] p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0"
          aria-label={t("hooks.dismiss")}
          onClick={() => clear(repo)}
        >
          <X size={12} />
        </button>
      </header>
      <pre className="max-h-40 overflow-auto px-2 pb-2 font-mono text-[0.846rem] whitespace-pre-wrap text-fg-1 select-text">
        {report.output}
      </pre>
    </section>
  );
}
