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

const MODIFIER_ORDER = ["$mod", "Control", "Meta", "Alt", "Shift"];

/** Canonical form of a binding, so `Shift+$mod+KeyZ` and `$mod+Shift+KeyZ` compare equal. */
export function normalizeBinding(binding: string, mac = isMac()): string {
  const parts = binding.split("+");
  const key = parts.pop() ?? "";
  const mods = new Set(
    parts.map((p) => {
      // `$mod` is Meta on macOS and Control elsewhere.
      if (p === (mac ? "Meta" : "Control")) return "$mod";
      return p;
    }),
  );
  return [...MODIFIER_ORDER.filter((m) => mods.has(m)), key].join("+");
}

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "ShiftLeft",
  "ShiftRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
]);

/**
 * The binding typed in a key event, or null for a lone modifier or a key that needs one
 * (letters, digits and most keys must come with Ctrl/Cmd or Alt to stay out of text input).
 */
export function bindingFromEvent(
  e: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  mac = isMac(),
): string | null {
  if (!e.code || MODIFIER_CODES.has(e.code)) return null;
  const mods: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) mods.push("$mod");
  if (mac && e.ctrlKey) mods.push("Control");
  if (!mac && e.metaKey) mods.push("Meta");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  const standalone = /^F\d{1,2}$/.test(e.code);
  if (!standalone && !mods.some((m) => m !== "Shift")) return null;
  return [...mods, e.code].join("+");
}
