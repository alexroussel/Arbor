import { describe, expect, it } from "vitest";
import { formatKeys } from "./keys";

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
