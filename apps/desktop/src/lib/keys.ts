/** Helpers for tinykeys-style key bindings (`$mod+Alt+KeyF`). */

export function isMac(): boolean {
  const p =
    (globalThis.navigator as (Navigator & { userAgentData?: { platform?: string } }) | undefined)
      ?.userAgentData?.platform ??
    globalThis.navigator?.platform ??
    "";
  return /mac|iphone|ipad/i.test(p);
}

const KEY_LABELS: Record<string, string> = {
  Equal: "=",
  Minus: "−",
  Digit0: "0",
  Slash: "/",
  Comma: ",",
  Enter: "Enter",
  Escape: "Esc",
  ArrowUp: "↑",
  ArrowDown: "↓",
};

/** Formats a binding for display, per platform: `Ctrl+Alt+F` or `⌘⌥F`. */
export function formatKeys(binding: string, mac = isMac()): string {
  const parts = binding.split("+").map((part) => {
    switch (part) {
      case "$mod":
        return mac ? "⌘" : "Ctrl";
      case "Control":
        return mac ? "⌃" : "Ctrl";
      case "Alt":
        return mac ? "⌥" : "Alt";
      case "Shift":
        return mac ? "⇧" : "Shift";
      case "Meta":
        return mac ? "⌘" : "Win";
      default:
        if (KEY_LABELS[part]) return KEY_LABELS[part];
        if (/^Key[A-Z]$/.test(part)) return part.slice(3);
        if (/^Digit\d$/.test(part)) return part.slice(5);
        return part;
    }
  });
  return mac ? parts.join("") : parts.join("+");
}
