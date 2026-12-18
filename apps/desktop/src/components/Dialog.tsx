import * as RadixDialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  icon?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Prevents closing by Escape / outside click (e.g. while an operation runs). */
  locked?: boolean;
}

export function Dialog({ open, onOpenChange, title, icon, children, footer, locked }: DialogProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={(o) => (!locked || o) && onOpenChange(o)}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-[var(--overlay)] backdrop-blur-[2px]" />
        <RadixDialog.Content
          aria-describedby={undefined}
          // Focus the first field rather than the close button, so typing and Enter work.
          onOpenAutoFocus={(e) => {
            const field = (e.currentTarget as HTMLElement).querySelector<HTMLElement>(
              "input:not([type=checkbox]):not([type=radio]), textarea, select",
            );
            if (field) {
              e.preventDefault();
              field.focus();
            }
          }}
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[85%] w-[min(560px,calc(100%-32px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[10px] bg-bg-2 shadow-ui outline-none"
        >
          <div className="flex items-center gap-2.5 px-5 pt-4 pb-3">
            {icon}
            <RadixDialog.Title className="flex-1 text-[1.154rem] font-semibold">
              {title}
            </RadixDialog.Title>
            <RadixDialog.Close
              disabled={locked}
              className="rounded-ui p-1 text-fg-2 hover:bg-bg-3 hover:text-fg-0 disabled:opacity-40"
              aria-label="Close"
            >
              <X size={16} />
            </RadixDialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-auto px-5 pb-4">{children}</div>
          {footer && (
            <div className="flex justify-end gap-2 rounded-b-[10px] bg-bg-1 px-5 py-3">
              {footer}
            </div>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export function Field({
  label,
  children,
  hint,
  wrapHint = false,
}: {
  label: ReactNode;
  children: ReactNode;
  hint?: ReactNode;
  /** Let the hint run over several lines (a warning to read) instead of cutting it. */
  wrapHint?: boolean;
}) {
  return (
    <label className="mb-3.5 block">
      <span className="mb-1.5 block text-[0.923rem] font-medium text-fg-1">{label}</span>
      {children}
      {hint && (
        <span
          className={`mt-1 block text-[0.846rem] text-fg-2 ${wrapHint ? "[overflow-wrap:anywhere]" : "truncate"}`}
        >
          {hint}
        </span>
      )}
    </label>
  );
}

export const inputClass =
  "h-8 w-full rounded-ui bg-bg-1 px-2.5 text-fg-0 placeholder:text-fg-3 outline-none ring-1 ring-line focus:ring-accent transition-shadow";
