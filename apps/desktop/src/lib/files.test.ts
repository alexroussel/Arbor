import { describe, expect, it } from "vitest";
import { formatBytes, isImagePath } from "./files";

describe("isImagePath", () => {
  it("matches image extensions case-insensitively", () => {
    expect(isImagePath("assets/logo.PNG")).toBe(true);
    expect(isImagePath("icon.svg")).toBe(true);
    expect(isImagePath("photo.jpeg")).toBe(true);
  });

  it("ignores other files and dots in folder names", () => {
    expect(isImagePath("src/main.ts")).toBe(false);
    expect(isImagePath("img.png/README")).toBe(false);
    expect(isImagePath("Makefile")).toBe(false);
  });
});

describe("formatBytes", () => {
  it("picks a readable unit", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KiB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MiB");
  });
});
