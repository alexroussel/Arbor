import * as Tooltip from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";

export function Tip({
  label,
  children,
  side = "bottom",
  wide = false,
}: {
  label: ReactNode;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  /** Room for long content such as file paths. */
  wide?: boolean;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          // Long unbroken text (paths, URLs) wraps anywhere instead of spilling out of the box.
          className={`z-50 ${wide ? "max-w-lg" : "max-w-xs"} rounded-ui bg-bg-4 px-2 py-1 text-[0.923rem] [overflow-wrap:anywhere] text-fg-0 shadow-ui`}
        >
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
