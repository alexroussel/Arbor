import type { ReactNode } from "react";
import type { AiProviderKind } from "../../ipc";

export const aiStatusKey = (kind: AiProviderKind, url: string) => ["ai-status", kind, url] as const;

export const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/** Memory as computers advertise it: binary gigabytes, rounded ("16 GB"). */
export const memoryGb = (bytes: number) => `${Math.round(bytes / 1024 ** 3)} GB`;

export const selectClass =
  "h-7 min-w-40 max-w-72 rounded-ui bg-bg-1 px-2 text-fg-0 ring-1 ring-line outline-none focus:ring-accent";

/** One preference line: label and hint on the left, the control on the right. */
export function Row({
  label,
  hint,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-12 items-center gap-4 border-b border-[var(--border)] py-2">
      <div className="min-w-0 flex-1">
        <div className="text-fg-0">{label}</div>
        {hint && <div className="text-[0.885rem] text-fg-2">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="pt-5 pb-1 text-[0.885rem] font-semibold text-fg-1">{children}</h3>;
}
