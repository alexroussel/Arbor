import { describe, expect, it } from "vitest";
import { isValidRefName } from "./refName";

describe("isValidRefName", () => {
  it("accepts usual branch names", () => {
    for (const n of ["main", "feature/login", "fix-12", "v1.2.3"])
      expect(isValidRefName(n)).toBe(true);
  });

  it("rejects names git refuses", () => {
    for (const n of ["", "-x", "a..b", "a b", "a:b", "a/", "x.lock", "a@{1}", "/a", "a\\b"])
      expect(isValidRefName(n)).toBe(false);
  });
});
