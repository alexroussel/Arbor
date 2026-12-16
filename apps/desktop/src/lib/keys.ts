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

/** Picks the bindings that follow the platform's conventions. */
export function perOs(mac: string[], other: string[], onMac = isMac()): string[] {
  return onMac ? mac : other;
}

const ACCELERATOR_MODIFIERS: Record<string, string> = {
  $mod: "CmdOrCtrl",
  Control: "Ctrl",
  Alt: "Alt",
  Shift: "Shift",
  Meta: "Super",
};

/**
 * A binding as a native menu accelerator (`$mod+Shift+KeyZ` → `CmdOrCtrl+Shift+Z`), or
 * undefined when the key has no accelerator name.
 */
export function toAccelerator(binding: string): string | undefined {
  const parts = binding.split("+");
  const key = parts.pop() ?? "";
  const mods = parts.map((p) => ACCELERATOR_MODIFIERS[p]);
  if (mods.some((m) => m === undefined)) return undefined;
  let name: string;
  if (/^Key[A-Z]$/.test(key)) name = key.slice(3);
  else if (/^Digit\d$/.test(key)) name = key.slice(5);
  else if (/^F\d{1,2}$/.test(key)) name = key;
  else if (["Equal", "Minus", "Comma", "Slash", "Enter", "Escape", "Tab"].includes(key)) name = key;
  else return undefined;
  return [...mods, name].join("+");
}
