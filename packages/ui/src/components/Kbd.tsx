import type { ReactNode } from "react";

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-[1.4rem] min-w-[1.4rem] items-center justify-center rounded-[4px] bg-bg-3 px-1.5 font-mono text-[0.846rem] text-fg-1">
      {children}
    </kbd>
  );
}
