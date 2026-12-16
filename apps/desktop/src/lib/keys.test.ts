import { describe, expect, it } from "vitest";
import { bindingFromEvent, formatKeys, normalizeBinding, perOs, toAccelerator } from "./keys";

describe("formatKeys", () => {
  it("formats for Windows/Linux", () => {
    expect(formatKeys("$mod+Alt+KeyF", false)).toBe("Ctrl+Alt+F");
    expect(formatKeys("$mod+Equal", false)).toBe("Ctrl+=");
    expect(formatKeys("$mod+Shift+KeyS", false)).toBe("Ctrl+Shift+S");
  });

  it("formats for macOS", () => {
    expect(formatKeys("$mod+Alt+KeyF", true)).toBe("⌘⌥F");
    expect(formatKeys("$mod+Digit0", true)).toBe("⌘0");
  });
});

describe("bindings from events", () => {
  const ev = (
    code: string,
    mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>> = {},
  ) => ({
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  });

  it("uses $mod for Ctrl on Windows/Linux and Cmd on macOS", () => {
    expect(bindingFromEvent(ev("KeyK", { ctrlKey: true }), false)).toBe("$mod+KeyK");
    expect(bindingFromEvent(ev("KeyK", { metaKey: true }), true)).toBe("$mod+KeyK");
    expect(
      bindingFromEvent(ev("KeyK", { ctrlKey: true, shiftKey: true, altKey: true }), false),
    ).toBe("$mod+Alt+Shift+KeyK");
  });

  it("ignores lone modifiers and unmodified keys, but accepts function keys", () => {
    expect(bindingFromEvent(ev("ControlLeft", { ctrlKey: true }), false)).toBeNull();
    expect(bindingFromEvent(ev("KeyK"), false)).toBeNull();
    expect(bindingFromEvent(ev("KeyK", { shiftKey: true }), false)).toBeNull();
    expect(bindingFromEvent(ev("F5"), false)).toBe("F5");
  });

  it("normalizes modifier order and platform names", () => {
    expect(normalizeBinding("Shift+$mod+KeyZ", false)).toBe("$mod+Shift+KeyZ");
    expect(normalizeBinding("Control+KeyZ", false)).toBe("$mod+KeyZ");
    expect(normalizeBinding("Meta+KeyZ", true)).toBe("$mod+KeyZ");
    expect(normalizeBinding("Control+KeyZ", true)).toBe("Control+KeyZ");
  });
});

describe("toAccelerator", () => {
  it("names keys the way native menus do", () => {
    expect(toAccelerator("$mod+Shift+KeyZ")).toBe("CmdOrCtrl+Shift+Z");
    expect(toAccelerator("$mod+Digit0")).toBe("CmdOrCtrl+0");
    expect(toAccelerator("$mod+Comma")).toBe("CmdOrCtrl+Comma");
    expect(toAccelerator("Alt+KeyT")).toBe("Alt+T");
    expect(toAccelerator("F5")).toBe("F5");
    expect(toAccelerator("Control+F4")).toBe("Ctrl+F4");
  });

  it("leaves out keys a menu cannot show", () => {
    expect(toAccelerator("$mod+NumpadAdd")).toBeUndefined();
  });
});

describe("perOs", () => {
  it("follows each platform's conventions", () => {
    expect(perOs(["$mod+KeyR"], ["F5"], true)).toEqual(["$mod+KeyR"]);
    expect(perOs(["$mod+KeyR"], ["F5"], false)).toEqual(["F5"]);
  });
});
